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
import { writeWorkflowArtifact } from "../src/main/workflows/artifact-store";
import { claimNextWorkflowStage, completeWorkflowStage, createWorkflowRun, getWorkflowEvents } from "../src/main/workflows/workflow-service";
import { artifactCacheKey, buildDefinition, seedProject, seedRun } from "./helpers/workflow-fixture";

let workdir = "";

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-service-"));
  state.userData = workdir;
});

afterEach(async () => {
  closeDatabase();
  await fs.rm(workdir, { recursive: true, force: true });
});

function stageRow(runId: string, stageId: string) {
  return getDatabase().prepare("SELECT status,attempt,error FROM workflow_stages WHERE run_id=? AND stage_id=?").get(runId, stageId) as { status: string; attempt: number; error: string | null };
}

function runRow(runId: string) {
  return getDatabase().prepare("SELECT status,current_stage_id FROM workflow_runs WHERE id=?").get(runId) as { status: string; current_stage_id: string | null };
}

describe("workflow stage claiming", () => {
  it("claims the first stage, starts it and records the event", () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, stages: [{ id: "inventory" }, { id: "story", dependsOn: ["inventory"] }] });

    const claimed = claimNextWorkflowStage({ runId });

    expect(claimed?.id).toBe("inventory");
    expect(stageRow(runId, "inventory")).toEqual({ status: "running", attempt: 1, error: null });
    expect(runRow(runId)).toEqual({ status: "running", current_stage_id: "inventory" });
    const events = getWorkflowEvents(runId) as Array<{ type: string; stageId: string; payload: string }>;
    expect(events.map(event => event.type)).toEqual(["stage.started"]);
    expect(events[0].stageId).toBe("inventory");
  });

  it("never hands the same stage to a second dispatcher", () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, stages: [{ id: "inventory" }, { id: "unrelated" }] });

    const first = claimNextWorkflowStage({ runId });
    const second = claimNextWorkflowStage({ runId });

    expect(first?.id).toBe("inventory");
    expect(second?.id).toBe("unrelated");
    expect(stageRow(runId, "inventory").attempt).toBe(1);
    expect(stageRow(runId, "unrelated").attempt).toBe(1);
    expect(claimNextWorkflowStage({ runId })).toBeNull();
    expect(stageRow(runId, "inventory").attempt).toBe(1);
  });

  it("does not claim a stage whose dependencies are unfinished", () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, stages: [{ id: "inventory" }, { id: "story", dependsOn: ["inventory"] }] });

    expect(claimNextWorkflowStage({ runId })?.id).toBe("inventory");
    expect(claimNextWorkflowStage({ runId })).toBeNull();

    getDatabase().prepare("UPDATE workflow_stages SET status='completed' WHERE run_id=? AND stage_id='inventory'").run(runId);
    expect(claimNextWorkflowStage({ runId })?.id).toBe("story");
  });

  it("rejects unknown and terminal runs", () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, status: "completed", stages: [{ id: "inventory" }] });
    expect(() => claimNextWorkflowStage({ runId: "missing-run" })).toThrow(/工作流不存在/);
    expect(() => claimNextWorkflowStage({ runId })).toThrow(/工作流已结束/);
  });

  it("blocks a high-risk stage until the user approves it", () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, stages: [{ id: "draft", risk: "media_write", requiresApproval: true }] });

    expect(() => claimNextWorkflowStage({ runId })).toThrow(/需要用户明确批准/);
    expect(stageRow(runId, "draft").status).toBe("blocked");
    expect(runRow(runId).status).toBe("paused");
    expect((getWorkflowEvents(runId) as Array<{ type: string }>).map(event => event.type)).toEqual(["stage.blocked"]);

    expect(claimNextWorkflowStage({ runId, approved: true })?.id).toBe("draft");
    expect(stageRow(runId, "draft").status).toBe("running");
  });
});

describe("workflow stage completion", () => {
  it("refuses to complete a stage whose artifact was never persisted", async () => {
    const projectId = seedProject();
    const definition = buildDefinition({ stages: [{ id: "extract", outputs: [{ key: "main", mediaType: "video/mp4" }] }] });
    const run = createWorkflowRun({ projectId, definition });
    claimNextWorkflowStage({ runId: run.id });

    await expect(completeWorkflowStage({
      runId: run.id,
      stageId: "extract",
      artifacts: [{ key: "main", mediaType: "video/mp4", uri: "muxi-artifact://sha256/" + "a".repeat(64), sha256: "a".repeat(64), sourceFingerprint: "b".repeat(64), stageConfigHash: "c".repeat(64), producerVersion: "1.0.0", sizeBytes: 1, producerStageId: "extract" }]
    })).rejects.toThrow(/尚未由本地 Artifact Store 持久化/);
  });

  it("completes a stage once the stored object matches and marks the run completed", async () => {
    const projectId = seedProject();
    const definition = buildDefinition({ stages: [{ id: "extract", outputs: [{ key: "main", mediaType: "video/mp4" }] }] });
    const run = createWorkflowRun({ projectId, definition });
    claimNextWorkflowStage({ runId: run.id });
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(run.id, "extract", "main"), mediaType: "video/mp4", data: Buffer.from("payload", "utf8") });

    const completed = await completeWorkflowStage({ runId: run.id, stageId: "extract", artifacts: [stored] });

    expect(completed.status).toBe("completed");
    expect(completed.stages[0].status).toBe("completed");
    expect(completed.stages[0].artifacts[0].sha256).toBe(stored.sha256);
    expect((getWorkflowEvents(run.id) as Array<{ type: string }>).map(event => event.type)).toEqual(["run.created", "stage.started", "stage.completed"]);
  });

  it("rejects a completion without a passing validation report when the stage requires one", async () => {
    const projectId = seedProject();
    const definition = buildDefinition({ stages: [{ id: "extract", requiresValidation: true, outputs: [{ key: "main", mediaType: "video/mp4" }] }] });
    const run = createWorkflowRun({ projectId, definition });
    claimNextWorkflowStage({ runId: run.id });
    const stored = await writeWorkflowArtifact({ ...artifactCacheKey(run.id, "extract", "main"), mediaType: "video/mp4", data: Buffer.from("payload", "utf8") });

    await expect(completeWorkflowStage({ runId: run.id, stageId: "extract", artifacts: [stored] })).rejects.toThrow(/独立验证器/);
    await expect(completeWorkflowStage({
      runId: run.id,
      stageId: "extract",
      artifacts: [stored],
      validation: { status: "FAIL", validator: "unit", version: "1", checkedAt: new Date().toISOString(), checks: [{ id: "c1", passed: false, message: "bad" }], summary: "bad" }
    })).rejects.toThrow(/独立验证器/);
  });
});
