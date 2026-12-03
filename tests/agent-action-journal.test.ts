import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import {
  UNDO_CONFIRMATION_TEXT,
  applyAgentUndo,
  getEvidenceWatermark,
  listAgentActions,
  planAgentUndo,
  recordRunAction,
} from "../src/main/ai/agent-action-journal";

function db() {
  return state.db as DatabaseSync;
}

function seedProject(): string {
  const id = randomUUID();
  db().prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(id, "p", "C:/tmp/p");
  return id;
}

function seedAsset(projectId: string, input: { scanId: string; createdAtSql?: string }): string {
  const id = randomUUID();
  const createdAt = input.createdAtSql ?? new Date().toISOString().slice(0, 19).replace("T", " ");
  db().prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, availability_status, scan_run_id, created_at) VALUES (?, ?, ?, 60000, 'available', ?, ?)"
  ).run(id, projectId, "D:/x/" + id + ".mp4", input.scanId, createdAt);
  return id;
}

function seedEvidence(projectId: string, assetId: string): string {
  const id = randomUUID();
  db().prepare(
    "INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text) VALUES (?, ?, ?, 'scene', 0, 3000, '')"
  ).run(id, projectId, assetId);
  return id;
}

describe("agent action journal and undo", () => {
  beforeEach(() => {
    const database = new DatabaseSync(":memory:");
    state.db = database;
    runMigrations(database);
  });

  it("records a scan only when it actually imported assets", () => {
    const projectId = seedProject();
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    // 更新型素材：同一 scan_run_id，但 created_at 早于本次任务开始，撤销不能误删。
    seedAsset(projectId, { scanId: "scan-1", createdAtSql: "2020-01-01 00:00:00" });
    seedAsset(projectId, { scanId: "scan-1" });
    seedAsset(projectId, { scanId: "scan-1" });

    recordRunAction({
      projectId, runId: randomUUID(), tool: "scan_project", startedAt,
      scanId: "scan-1", result: { discovered: 3, updated: 1 },
    });

    const actions = listAgentActions(projectId);
    expect(actions).toHaveLength(1);
    expect(actions[0].tool).toBe("scan_project");
    expect(actions[0].summary).toMatchObject({ assets: 2, updated: 1 });
    expect(planAgentUndo(actions[0].id)).toMatchObject({
      undoable: true, counts: { assets: 2, evidence: 0 },
    });
  });

  it("does not create a journal entry when nothing changed", () => {
    const projectId = seedProject();
    recordRunAction({
      projectId, runId: randomUUID(), tool: "scan_project",
      startedAt: new Date().toISOString(), scanId: "scan-empty",
    });
    expect(listAgentActions(projectId)).toHaveLength(0);
  });

  it("skips assets that later steps already reference", () => {
    const projectId = seedProject();
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const freeAsset = seedAsset(projectId, { scanId: "scan-2" });
    const usedAsset = seedAsset(projectId, { scanId: "scan-2" });
    db().prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason) VALUES (?, ?, ?, 0, 3000, '')"
    ).run(randomUUID(), usedAsset, projectId);
    recordRunAction({ projectId, runId: randomUUID(), tool: "scan_project", startedAt, scanId: "scan-2" });

    const [action] = listAgentActions(projectId);
    const plan = planAgentUndo(action.id);
    expect(plan).toMatchObject({
      undoable: true, counts: { assets: 1 }, skipped: { assets: 1 },
    });

    const result = applyAgentUndo(action.id, UNDO_CONFIRMATION_TEXT);
    expect(result).toMatchObject({ deletedAssets: 1, skippedAssets: 1 });
    const remaining = db().prepare("SELECT id FROM assets WHERE project_id = ?").all(projectId) as Array<{ id: string }>;
    expect(remaining.map((row) => row.id)).toEqual([usedAsset]);
    expect(freeAsset).not.toBe(usedAsset);
    expect(listAgentActions(projectId)[0].status).toBe("undone");
  });

  it("requires the explicit confirmation literal", () => {
    const projectId = seedProject();
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    seedAsset(projectId, { scanId: "scan-3" });
    recordRunAction({ projectId, runId: randomUUID(), tool: "scan_project", startedAt, scanId: "scan-3" });
    const [action] = listAgentActions(projectId);
    expect(() => applyAgentUndo(action.id, "确认")).toThrow(/显式确认/);
  });

  it("refuses to undo out of order", () => {
    const projectId = seedProject();
    const base = Date.now() - 120_000;
    seedAsset(projectId, { scanId: "scan-old", createdAtSql: new Date(base).toISOString().slice(0, 19).replace("T", " ") });
    recordRunAction({
      projectId, runId: randomUUID(), tool: "scan_project",
      startedAt: new Date(base - 60_000).toISOString(), scanId: "scan-old",
    });
    const older = listAgentActions(projectId)[0];
    // 让两次台账有明确先后，避免同一毫秒内写入导致排序不稳定。
    db().prepare("UPDATE agent_action_journal SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1_000).toISOString(), older.id);
    seedAsset(projectId, { scanId: "scan-new" });
    recordRunAction({
      projectId, runId: randomUUID(), tool: "scan_project",
      startedAt: new Date().toISOString(), scanId: "scan-new",
    });

    const plan = planAgentUndo(older.id);
    expect(plan.undoable).toBe(false);
    expect(plan.blockers.join()).toContain("请先撤销更新的那次");
  });

  it("undoes evidence rows created after the watermark but keeps referenced ones", () => {
    const projectId = seedProject();
    const assetId = seedAsset(projectId, { scanId: "scan-4" });
    const existing = seedEvidence(projectId, assetId);
    const watermark = getEvidenceWatermark(projectId);
    const freeEvidence = seedEvidence(projectId, assetId);
    const usedEvidence = seedEvidence(projectId, assetId);
    db().prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids) VALUES (?, ?, ?, 0, 3000, '', ?)"
    ).run(randomUUID(), assetId, projectId, JSON.stringify([usedEvidence]));

    recordRunAction({
      projectId, runId: randomUUID(), tool: "prepare_local_evidence",
      startedAt: new Date(Date.now() - 60_000).toISOString(), evidenceWatermark: watermark,
    });
    const [action] = listAgentActions(projectId);
    expect(action.summary).toMatchObject({ evidence: 2 });
    expect(planAgentUndo(action.id)).toMatchObject({
      undoable: true, counts: { evidence: 1 }, skipped: { evidence: 1 },
    });

    const result = applyAgentUndo(action.id, UNDO_CONFIRMATION_TEXT);
    expect(result).toMatchObject({ deletedEvidence: 1, skippedEvidence: 1 });
    const ids = (db().prepare("SELECT id FROM evidence WHERE project_id = ?").all(projectId) as Array<{ id: string }>)
      .map((row) => row.id);
    expect(ids.sort()).toEqual([existing, usedEvidence].sort());
    expect(ids).not.toContain(freeEvidence);
  });
});
