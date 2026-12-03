import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));
vi.mock("../src/main/media/whisper", () => ({ getWhisperStatus: () => ({ ready: false }) }));
vi.mock("../src/main/services/environment-check-service", () => ({
  getEnvironmentCheck: async () => ({
    generatedAt: "2026-12-02T00:00:00.000Z",
    platform: "win32",
    requiredReady: true,
    items: [
      { id: "ffmpeg", label: "FFmpeg", level: "required", available: true, detail: "6.0", guidance: null },
      { id: "jianying", label: "剪映草稿库", level: "optional", available: false, detail: null, guidance: "尚未找到剪映草稿库。" },
    ],
  }),
}));

import { runMigrations } from "../src/main/database/migrations";
import { executeAgentReadTool } from "../src/main/ai/agent-read-tools";

function db() {
  return state.db as DatabaseSync;
}

function seedProject(): string {
  const id = randomUUID();
  const root = mkdtempSync(path.join(os.tmpdir(), "muxi-agent-read-"));
  db().prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(id, "测试项目", root);
  return id;
}

function seedAsset(projectId: string): string {
  const id = randomUUID();
  db().prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, has_audio, availability_status) VALUES (?, ?, ?, ?, 0, 'available')"
  ).run(id, projectId, `D:/秘密目录/第01集-${id}.mp4`, 120000);
  return id;
}

function seedCandidate(projectId: string, assetId: string, reviewStatus = "pending"): string {
  const id = randomUUID();
  db().prepare(
    "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, confidence, source, review_status) VALUES (?, ?, ?, 0, 30000, ?, 'high', 'ai', ?)"
  ).run(id, assetId, projectId, "开场冲突很强，建议作为钩子", reviewStatus);
  return id;
}

describe("agent read tools", () => {
  beforeEach(() => {
    const database = new DatabaseSync(":memory:");
    state.db = database;
    runMigrations(database);
  });

  it("returns project statistics without machine paths", async () => {
    const projectId = seedProject();
    seedAsset(projectId);
    seedCandidate(projectId, seedAsset(projectId));
    const result = await executeAgentReadTool("get_project_status", {}, projectId);
    expect(result.ok).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("秘密目录");
    expect(serialized).not.toContain("第01集");
    expect((result as { data: { assetCount: number; pendingCandidateCount: number } }).data).toMatchObject({
      assetCount: 2, pendingCandidateCount: 1, localAsrReady: false,
    });
  });

  it("lists pending candidates with bounded output and no asset references", async () => {
    const projectId = seedProject();
    const assetId = seedAsset(projectId);
    seedCandidate(projectId, assetId);
    seedCandidate(projectId, assetId, "approved");
    const result = await executeAgentReadTool("list_pending_candidates", { limit: 5 }, projectId);
    expect(result.ok).toBe(true);
    const data = (result as { data: { pendingTotal: number; items: Array<Record<string, unknown>> } }).data;
    expect(data.pendingTotal).toBe(1);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({ durationSec: 30, confidence: "high", source: "ai" });
    expect(Object.keys(data.items[0])).not.toContain("assetId");
    expect(JSON.stringify(result)).not.toContain("秘密目录");
  });

  it("summarizes story threads with counts", async () => {
    const projectId = seedProject();
    const assetId = seedAsset(projectId);
    const threadId = randomUUID();
    db().prepare(
      "INSERT INTO story_threads (id, project_id, thread_type, title, description, confidence, review_status) VALUES (?, ?, 'conflict', '复仇主线', '主角寻找真相', 'high', 'human_confirmed')"
    ).run(threadId, projectId);
    const eventId = randomUUID();
    db().prepare(
      "INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title) VALUES (?, ?, ?, 1, 0, 30000, 0, '发现线索')"
    ).run(eventId, projectId, assetId);
    db().prepare("INSERT INTO story_thread_events (thread_id, event_id, order_index, event_role) VALUES (?, ?, 0, 'develops')").run(threadId, eventId);

    const result = await executeAgentReadTool("get_story_threads", { limit: 10 }, projectId);
    expect(result.ok).toBe(true);
    expect((result as { data: Record<string, unknown> }).data).toMatchObject({
      threads: 1, confirmedThreads: 1, events: 1,
    });
    expect((result as { data: { items: Array<Record<string, unknown>> } }).data.items[0]).toMatchObject({
      type: "conflict", title: "复仇主线", eventCount: 1,
    });
  });

  it("summarizes batches and generated variants", async () => {
    const projectId = seedProject();
    const batchId = randomUUID();
    db().prepare(
      "INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, strategy, status) VALUES (?, ?, '第一批', 3, 1, 5, 30, 60, 'medium', 0.65, 'auto', 'planned')"
    ).run(batchId, projectId);
    db().prepare(
      "INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'standard', '方案 A', 'draft', 'validated')"
    ).run(randomUUID(), batchId);

    const result = await executeAgentReadTool("get_batch_plan", {}, projectId);
    expect(result.ok).toBe(true);
    const item = (result as { data: { items: Array<Record<string, unknown>> } }).data.items[0];
    expect(item).toMatchObject({ name: "第一批", status: "planned", targetCount: 3 });
    expect(item.variants).toMatchObject({ total: 1, byPlanStatus: { validated: 1 } });
  });

  it("lists recent render tasks without output paths", async () => {
    const projectId = seedProject();
    const assetId = seedAsset(projectId);
    const clipId = randomUUID();
    db().prepare("INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '片段', 0, 30000)").run(clipId, assetId, projectId);
    db().prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent, error_code) VALUES (?, ?, ?, 'D:/输出/秘密成片.mp4', 'failed', 'rendering', 42, 'FFMPEG_FAILED')"
    ).run(randomUUID(), clipId, projectId);

    const result = await executeAgentReadTool("get_recent_tasks", { filter: "failed" }, projectId);
    expect(result.ok).toBe(true);
    const data = (result as { data: { items: Array<Record<string, unknown>> } }).data;
    expect(data.items[0]).toMatchObject({ status: "failed", errorCode: "FFMPEG_FAILED", progressPercent: 42 });
    expect(JSON.stringify(result)).not.toContain("秘密成片");
    expect(JSON.stringify(result)).not.toContain("D:/输出");
  });

  it("reports environment health without absolute paths", async () => {
    const result = await executeAgentReadTool("get_env_health", {}, randomUUID());
    expect(result.ok).toBe(true);
    expect((result as { data: Record<string, unknown> }).data).toMatchObject({ requiredReady: true, platform: "win32" });
  });

  it("returns a structured error instead of throwing when data is unavailable", async () => {
    const result = await executeAgentReadTool("get_project_status", {}, randomUUID());
    expect(result).toMatchObject({ ok: false, errorCode: "TOOL_UNAVAILABLE" });
  });
});
