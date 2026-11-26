import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "userData") throw new Error("unexpected electron path request: " + name);
      return state.userData;
    }
  }
}));

import { closeDatabase, getDatabase } from "../src/main/database/connection";
import { findReusableWorkflowArtifact, writeWorkflowArtifact } from "../src/main/workflows/artifact-store";
import {
  collectInvalidatedStageIds,
  executeWorkflowArtifactGc,
  getWorkflowMaintenanceSummary,
  invalidateWorkflowStageAndDependents as invalidateWorkflowStageAndDependentsWithGrant,
  previewWorkflowArtifactGc,
  previewWorkflowStageInvalidation
} from "../src/main/workflows/maintenance";
import { artifactCacheKey, artifactObjectsRoot, seedArtifact, seedProject, seedRun } from "./helpers/workflow-fixture";

const DAY_MS = 24 * 60 * 60 * 1000;
let workdir = "";

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-maint-"));
  state.userData = workdir;
});

afterEach(async () => {
  closeDatabase();
  await fs.rm(workdir, { recursive: true, force: true });
});

describe("workflow maintenance dependency invalidation", () => {
  const stages = [
    { id: "inventory", dependsOn: [] },
    { id: "ocr", dependsOn: ["inventory"] },
    { id: "audio", dependsOn: ["inventory"] },
    { id: "story", dependsOn: ["ocr", "audio"] },
    { id: "duration", dependsOn: ["story"] },
    { id: "draft", dependsOn: ["duration"] },
    { id: "unrelated", dependsOn: [] },
  ];

  it("invalidates only the changed stage and its transitive dependants", () => {
    expect(collectInvalidatedStageIds(stages, "ocr")).toEqual(["ocr", "story", "duration", "draft"]);
    expect(collectInvalidatedStageIds(stages, "audio")).toEqual(["audio", "story", "duration", "draft"]);
    expect(collectInvalidatedStageIds(stages, "inventory")).toEqual(["inventory", "ocr", "audio", "story", "duration", "draft"]);
  });

  it("rejects unknown stage ids", () => {
    expect(() => collectInvalidatedStageIds(stages, "missing")).toThrow(/阶段不存在/);
  });
});

const chain = [
  { id: "inventory", dependsOn: [] as string[] },
  { id: "story", dependsOn: ["inventory"] },
  { id: "draft", dependsOn: ["story"] },
  { id: "unrelated", dependsOn: [] as string[] }
];

function seedCompletedRun(options: { status?: string; stageStatus?: Record<string, string>; attempt?: number } = {}) {
  const projectId = seedProject();
  const { runId } = seedRun({
    projectId,
    status: options.status ?? "completed",
    stages: chain.map(stage => ({
      id: stage.id,
      dependsOn: stage.dependsOn,
      status: options.stageStatus?.[stage.id] ?? "completed",
      attempt: options.attempt ?? 1,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      validation: { status: "PASS", validator: "unit", version: "1", checkedAt: new Date().toISOString(), checks: [{ id: "c1", passed: true, message: "ok" }], summary: "ok" }
    }))
  });
  for (const stage of chain) seedArtifact({ runId, stageId: stage.id });
  return { projectId, runId };
}

function stageRows(runId: string) {
  return getDatabase().prepare("SELECT stage_id,status,attempt,started_at,finished_at,error,validation_json FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(runId) as Array<{ stage_id: string; status: string; attempt: number; started_at: string | null; finished_at: string | null; error: string | null; validation_json: string | null }>;
}

function invalidateWorkflowStageAndDependents(input: { runId: string; stageId: string; reason: string }): string[] {
  const preview = previewWorkflowStageInvalidation({ runId: input.runId, stageId: input.stageId });
  return invalidateWorkflowStageAndDependentsWithGrant({ ...input, previewToken: preview.token });
}

function artifactStageIds(runId: string): string[] {
  return (getDatabase().prepare("SELECT stage_id FROM workflow_artifacts WHERE run_id=? ORDER BY stage_id").all(runId) as Array<{ stage_id: string }>).map(row => row.stage_id);
}

function setStageStatus(runId: string, stageId: string, status: string) {
  getDatabase().prepare("UPDATE workflow_stages SET status=? WHERE run_id=? AND stage_id=?").run(status, runId, stageId);
}

describe("workflow stage invalidation (real sqlite)", () => {
  it("returns the authoritative downstream closure from persisted definitions", () => {
    const { runId } = seedCompletedRun();
    expect(previewWorkflowStageInvalidation({ runId, stageId: "story" }).affectedStageIds).toEqual(["story", "draft"]);
  });

  it("refuses to preview a run while any stage is running", () => {
    const { runId } = seedCompletedRun({ status: "paused" });
    setStageStatus(runId, "draft", "running");
    expect(() => previewWorkflowStageInvalidation({ runId, stageId: "story" })).toThrow(/仍有阶段在执行/);
  });

  it("rejects execution when persisted dependencies changed after preview and requires a new confirmation", () => {
    const { runId } = seedCompletedRun();
    const preview = previewWorkflowStageInvalidation({ runId, stageId: "story" });
    const definition = getDatabase().prepare("SELECT definition_json FROM workflow_stages WHERE run_id=? AND stage_id='draft'").get(runId) as { definition_json: string };
    const changed = { ...JSON.parse(definition.definition_json), dependsOn: ["inventory"] };
    getDatabase().prepare("UPDATE workflow_stages SET definition_json=? WHERE run_id=? AND stage_id='draft'").run(JSON.stringify(changed), runId);

    expect(() => invalidateWorkflowStageAndDependentsWithGrant({ runId, stageId: "story", reason: "配置变更", previewToken: preview.token })).toThrow(/定义已变化/);
    expect(stageRows(runId).every(row => row.status === "completed")).toBe(true);
    expect(artifactStageIds(runId)).toHaveLength(chain.length);
    const refreshed = previewWorkflowStageInvalidation({ runId, stageId: "story" });
    expect(refreshed.affectedStageIds).toEqual(["story"]);
  }, 15_000);

  it("burns invalidation preview grants after one execution attempt", () => {
    const { runId } = seedCompletedRun();
    const preview = previewWorkflowStageInvalidation({ runId, stageId: "story" });
    invalidateWorkflowStageAndDependentsWithGrant({ runId, stageId: "story", reason: "确认失效", previewToken: preview.token });
    expect(() => invalidateWorkflowStageAndDependentsWithGrant({ runId, stageId: "story", reason: "重放", previewToken: preview.token })).toThrow(/过期或无效/);
  }, 15_000);

  it("resets the stage and its transitive dependants, keeps attempts and clears artifacts and validation", () => {
    const { runId } = seedCompletedRun({ attempt: 3 });

    const affected = invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "上游素材已替换" });

    expect(affected).toEqual(["story", "draft"]);
    const rows = stageRows(runId);
    const story = rows.find(row => row.stage_id === "story")!;
    expect(story).toMatchObject({ status: "pending", attempt: 3, started_at: null, finished_at: null, error: null, validation_json: null });
    expect(rows.find(row => row.stage_id === "draft")!.status).toBe("pending");
    expect(rows.find(row => row.stage_id === "inventory")!.status).toBe("completed");
    expect(rows.find(row => row.stage_id === "unrelated")!.status).toBe("completed");
    expect(artifactStageIds(runId)).toEqual(["inventory", "unrelated"]);
    expect(getDatabase().prepare("SELECT status,current_stage_id FROM workflow_runs WHERE id=?").get(runId)).toEqual({ status: "queued", current_stage_id: null });

    const events = getDatabase().prepare("SELECT event_type,stage_id,payload_json FROM workflow_events WHERE run_id=? ORDER BY sequence").all(runId) as Array<{ event_type: string; stage_id: string; payload_json: string }>;
    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe("run.stages_invalidated");
    expect(JSON.parse(events[0].payload_json)).toMatchObject({ reason: "上游素材已替换", invalidatedStageIds: ["story", "draft"] });
  }, 15_000);

  it("invalidates the whole downstream closure from the root stage", () => {
    const { runId } = seedCompletedRun();
    const affected = invalidateWorkflowStageAndDependents({ runId, stageId: "inventory", reason: "素材库重新导入" });
    expect(affected).toEqual(["inventory", "story", "draft"]);
    expect(stageRows(runId).map(row => row.status)).toEqual(["pending", "pending", "pending", "completed"]);
    expect(artifactStageIds(runId)).toEqual(["unrelated"]);
  });

  it("rejects unknown stages without touching the run", () => {
    const { runId } = seedCompletedRun();
    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "missing", reason: "x" })).toThrow(/阶段不存在/);
    expect(stageRows(runId).every(row => row.status === "completed")).toBe(true);
    expect(artifactStageIds(runId)).toHaveLength(chain.length);
    expect(getDatabase().prepare("SELECT status FROM workflow_runs WHERE id=?").get(runId)).toEqual({ status: "completed" });
  });

  it("rejects an invalid reason before touching the database", () => {
    const { runId } = seedCompletedRun();
    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "   " })).toThrow(/失效原因/);
    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "x".repeat(1001) })).toThrow(/失效原因/);
    expect(stageRows(runId).every(row => row.status === "completed")).toBe(true);
  });

  it("refuses to invalidate while the run is executing", () => {
    const { runId } = seedCompletedRun({ status: "running", stageStatus: { story: "running" } });
    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "x" })).toThrow(/仍在执行/);
    expect(stageRows(runId).find(row => row.stage_id === "story")!.status).toBe("running");
  });

  it("refuses to invalidate while any stage of the run is running", () => {
    const { runId } = seedCompletedRun({ status: "paused" });
    setStageStatus(runId, "draft", "running");
    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "x" })).toThrow(/仍有阶段在执行/);
    expect(artifactStageIds(runId)).toHaveLength(chain.length);
  });

  it("rolls back every write when the audit event cannot be appended", () => {
    const { runId } = seedCompletedRun({ attempt: 2 });
    getDatabase().exec("CREATE TRIGGER fail_events BEFORE INSERT ON workflow_events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;");

    expect(() => invalidateWorkflowStageAndDependents({ runId, stageId: "story", reason: "x" })).toThrow();

    const snapshot = stageRows(runId).map(row => row.stage_id + ":" + row.status + ":" + row.attempt);
    expect(snapshot).toEqual(["inventory:completed:2", "story:completed:2", "draft:completed:2", "unrelated:completed:2"]);
    expect(artifactStageIds(runId)).toHaveLength(chain.length);
    expect(getDatabase().prepare("SELECT status FROM workflow_runs WHERE id=?").get(runId)).toEqual({ status: "completed" });
  });

  it("reports reuse as a reused-artifact count instead of a cache hit rate", () => {
    const { projectId, runId } = seedCompletedRun();
    seedArtifact({ runId, stageId: "story", key: "main-reused", metadata: { reusedFromRunId: "other-run" } });
    const summary = getWorkflowMaintenanceSummary(projectId);
    expect(summary.artifactCount).toBe(chain.length + 1);
    expect(summary.reusedArtifactCount).toBe(1);
    expect(summary).not.toHaveProperty("cacheReuseCount");
  });
});

async function writeObject(sha: string, content: string, ageMs = 25 * 60 * 60 * 1000): Promise<string> {
  const dir = path.join(artifactObjectsRoot(workdir), sha.slice(0, 2));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, sha + ".artifact");
  await fs.writeFile(file, content);
  const when = new Date(Date.now() - ageMs);
  await fs.utimes(file, when, when);
  return file;
}

const orphanA = "a1".padEnd(64, "0");
const orphanB = "b2".padEnd(64, "0");

describe("workflow artifact garbage collection (real fs + sqlite)", () => {
  it("never deletes during a preview", async () => {
    const file = await writeObject(orphanA, "orphan-a");
    const preview = await previewWorkflowArtifactGc();
    expect(preview).toMatchObject({ scanned: 1, orphaned: 1, removed: 0 });
    expect(preview.bytes).toBe("orphan-a".length);
    expect(preview.token).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(preview.expiresAt).getTime()).toBeGreaterThan(Date.now());
    await expect(fs.stat(file)).resolves.toBeTruthy();
  });

  it("deletes only the confirmed candidate set and reports reclaimed bytes", async () => {
    const file = await writeObject(orphanA, "orphan-a");
    const preview = await previewWorkflowArtifactGc();

    const result = await executeWorkflowArtifactGc({ token: preview.token });

    expect(result.status).toBe("deleted");
    expect(result.removed).toBe(1);
    expect(result.reclaimedBytes).toBe("orphan-a".length);
    expect(result.preview?.orphaned).toBe(0);
    await expect(fs.stat(file)).rejects.toBeTruthy();
  });

  it("burns the token so a replayed confirmation cannot delete again", async () => {
    await writeObject(orphanA, "orphan-a");
    const preview = await previewWorkflowArtifactGc();
    await executeWorkflowArtifactGc({ token: preview.token });
    const second = await writeObject(orphanB, "orphan-b");

    const replay = await executeWorkflowArtifactGc({ token: preview.token });

    expect(replay.status).toBe("expired-preview");
    expect(replay.removed).toBe(0);
    await expect(fs.stat(second)).resolves.toBeTruthy();
  });

  it("rejects an expired preview token without deleting any object", async () => {
    const file = await writeObject(orphanA, "expired-object");
    const preview = await previewWorkflowArtifactGc();
    const baseNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseNow + 120_001);
    try {
      const result = await executeWorkflowArtifactGc({ token: preview.token });
      expect(result.status).toBe("expired-preview");
      expect(result.removed).toBe(0);
      await expect(fs.stat(file)).resolves.toBeTruthy();
    } finally {
      clock.mockRestore();
    }
  });

  it("reports non-ENOENT unlink failures as a partial cleanup", async () => {
    const file = await writeObject(orphanA, "cannot-delete");
    const preview = await previewWorkflowArtifactGc();
    const unlink = vi.spyOn(fs, "unlink").mockRejectedValueOnce(Object.assign(new Error("access denied"), { code: "EACCES" }));
    try {
      const result = await executeWorkflowArtifactGc({ token: preview.token });
      expect(result.status).toBe("partial");
      expect(result.removed).toBe(0);
      expect(result.failed).toBe(1);
      await expect(fs.stat(file)).resolves.toBeTruthy();
    } finally {
      unlink.mockRestore();
    }
  });

  it("reports mixed GC success and failure with exact reclaimed bytes", async () => {
    const removedFile = await writeObject(orphanA, "remove-me");
    const retainedFile = await writeObject(orphanB, "permission-denied");
    const preview = await previewWorkflowArtifactGc();
    const originalUnlink = fs.unlink.bind(fs);
    const unlink = vi.spyOn(fs, "unlink").mockImplementation(async (filePath) => {
      if (String(filePath) === retainedFile) throw Object.assign(new Error("access denied"), { code: "EACCES" });
      return originalUnlink(filePath);
    });
    try {
      const result = await executeWorkflowArtifactGc({ token: preview.token });
      expect(result).toMatchObject({ status: "partial", removed: 1, failed: 1, reclaimedBytes: "remove-me".length });
      await expect(fs.stat(removedFile)).rejects.toBeTruthy();
      await expect(fs.stat(retainedFile)).resolves.toBeTruthy();
    } finally {
      unlink.mockRestore();
    }
  });

  it("serialises cache reuse against GC and keeps the referenced cache object readable", async () => {
    const projectId = seedProject();
    const source = await seedRun({ projectId, workflowId: "shared.pipeline", stages: [{ id: "extract" }] });
    const target = await seedRun({ projectId, workflowId: "shared.pipeline", stages: [{ id: "extract" }] });
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(source.runId, "extract"), mediaType: "video/mp4", data: Buffer.from("reusable-cache", "utf8") });
    const objectPath = path.join(artifactObjectsRoot(workdir), stored.sha256!.slice(0, 2), stored.sha256 + ".artifact");
    const orphanPath = await writeObject(orphanA, "unrelated-orphan");
    const preview = await previewWorkflowArtifactGc();

    const [gc, reused] = await Promise.all([
      executeWorkflowArtifactGc({ token: preview.token }),
      findReusableWorkflowArtifact(artifactCacheKey(target.runId, "extract"))
    ]);

    expect(gc.status).toBe("deleted");
    expect(reused?.sha256).toBe(stored.sha256);
    await expect(fs.stat(objectPath)).resolves.toBeTruthy();
    await expect(fs.stat(orphanPath)).rejects.toBeTruthy();
    expect(getDatabase().prepare("SELECT COUNT(*) AS n FROM workflow_artifacts WHERE run_id=? AND sha256=?").get(target.runId, stored.sha256!)).toEqual({ n: 1 });
  }, 15_000);

  it("aborts with a fresh preview when the candidate set changed after the preview", async () => {
    const first = await writeObject(orphanA, "orphan-a");
    const preview = await previewWorkflowArtifactGc();
    const second = await writeObject(orphanB, "orphan-b");

    const result = await executeWorkflowArtifactGc({ token: preview.token });

    expect(result.status).toBe("stale-preview");
    expect(result.removed).toBe(0);
    expect(result.preview?.orphaned).toBe(2);
    expect(result.preview?.token).not.toBe(preview.token);
    await expect(fs.stat(first)).resolves.toBeTruthy();
    await expect(fs.stat(second)).resolves.toBeTruthy();
  });

  it("keeps objects inside the 24 hour retention window", async () => {
    const fresh = await writeObject(orphanA, "fresh", 60 * 1000);
    const stale = await writeObject(orphanB, "stale", DAY_MS + 60 * 1000);

    const preview = await previewWorkflowArtifactGc();

    expect(preview.scanned).toBe(2);
    expect(preview.orphaned).toBe(1);
    expect(preview.bytes).toBe("stale".length);
    const result = await executeWorkflowArtifactGc({ token: preview.token });
    expect(result.removed).toBe(1);
    await expect(fs.stat(fresh)).resolves.toBeTruthy();
    await expect(fs.stat(stale)).rejects.toBeTruthy();
  });

  it("protects objects that a run still references", async () => {
    const { runId } = seedCompletedRun();
    const referenced = "e5".padEnd(64, "0");
    getDatabase().prepare("UPDATE workflow_artifacts SET sha256=? WHERE run_id=? AND stage_id='story'").run(referenced, runId);
    const file = await writeObject(referenced, "referenced-object");

    const preview = await previewWorkflowArtifactGc();

    expect(preview.orphaned).toBe(0);
    const result = await executeWorkflowArtifactGc({ token: preview.token });
    expect(result.removed).toBe(0);
    await expect(fs.stat(file)).resolves.toBeTruthy();
  });

  it("aborts when a new reference appears between preview and confirmation", async () => {
    const { runId } = seedCompletedRun();
    const shared = "f7".padEnd(64, "0");
    const file = await writeObject(shared, "shared-object");
    const preview = await previewWorkflowArtifactGc();
    expect(preview.orphaned).toBe(1);
    // A run starts referencing the object after the preview: the candidate set no longer matches the grant.
    getDatabase().prepare("UPDATE workflow_artifacts SET sha256=? WHERE run_id=? AND stage_id='draft'").run(shared, runId);

    const result = await executeWorkflowArtifactGc({ token: preview.token });

    expect(result.status).toBe("stale-preview");
    expect(result.removed).toBe(0);
    expect(result.preview?.orphaned).toBe(0);
    await expect(fs.stat(file)).resolves.toBeTruthy();
  });

  it("serialises GC against artifact writes so a live object is never reclaimed", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, stages: [{ id: "extract" }] });
    await writeObject(orphanA, "orphan-a");
    const preview = await previewWorkflowArtifactGc();

    const [, stored] = await Promise.all([
      executeWorkflowArtifactGc({ token: preview.token }),
      writeWorkflowArtifact({ ...artifactCacheKey(runId, "extract"), mediaType: "video/mp4", data: Buffer.from("live-object", "utf8") })
    ]);

    const objectPath = path.join(artifactObjectsRoot(workdir), stored.sha256!.slice(0, 2), stored.sha256 + ".artifact");
    await expect(fs.stat(objectPath)).resolves.toBeTruthy();
    expect(getDatabase().prepare("SELECT COUNT(*) AS n FROM workflow_artifacts WHERE sha256=?").get(stored.sha256!)).toEqual({ n: 1 });
  });
});
