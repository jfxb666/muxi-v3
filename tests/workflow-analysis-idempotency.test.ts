import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userData: "",
  chatCompletion: vi.fn(),
  scenes: [] as Array<Record<string, unknown>>,
  transcripts: [] as Array<Record<string, unknown>>,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "userData") throw new Error("unexpected electron path request: " + name);
      return mocks.userData;
    },
  },
}));

vi.mock("../src/main/ai/provider-adapter", () => ({
  chatCompletion: mocks.chatCompletion,
}));

vi.mock("../src/main/services/evidence-service", () => ({
  ensureSceneEvidence: vi.fn(async () => ({ created: 0, sceneCount: mocks.scenes.length, frameCount: 0 })),
  listEvidenceForAsset: vi.fn((_assetId: string, kind?: string) => kind === "scene" ? mocks.scenes : mocks.transcripts),
}));

import { closeDatabase, getDatabase } from "../src/main/database/connection";
import { analyzeAsset } from "../src/main/ai/analysis-service";
import { seedProject, seedRun } from "./helpers/workflow-fixture";

let workdir = "";
const provider = {
  id: "provider-id",
  displayName: "Test Provider",
  baseUrl: "https://api.example.test/v1",
  defaultModel: "test-model",
  timeoutMs: 1000,
  maxRetries: 0,
};

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-analysis-reuse-"));
  mocks.userData = workdir;
  mocks.chatCompletion.mockReset();
  mocks.chatCompletion.mockResolvedValue({
    ok: true,
    content: JSON.stringify({
      summary: "测试剧情摘要",
      candidates: [{
        startMs: 1000,
        endMs: 9000,
        sceneIds: [1],
        reason: "冲突场景",
        confidence: "high",
        riskFlags: [],
      }],
    }),
    usage: { promptTokens: 20, completionTokens: 30 },
    httpStatus: 200,
  });
  mocks.scenes = [{
    id: "scene-1",
    project_id: "unused",
    asset_id: "unused",
    kind: "scene",
    start_ms: 0,
    end_ms: 10000,
    text: "场景 1",
    frame_path: null,
    confidence: "high",
    source: "local-scene-detect",
    payload_safe: "{}",
    created_at: new Date(0).toISOString(),
  }];
  mocks.transcripts = [];
});

afterEach(async () => {
  closeDatabase();
  await fs.rm(workdir, { recursive: true, force: true });
});

describe("workflow analysis idempotency", () => {
  it("reuses completed model analysis and candidate rows for the same workflow source/config", async () => {
    const projectId = seedProject();
    const assetId = "asset-analysis-reuse";
    getDatabase().prepare(
      "INSERT INTO assets (id,project_id,source_path,duration_ms,availability_status) VALUES (?,?,?,?, 'available')"
    ).run(assetId, projectId, path.join(workdir, "episode-01.mp4"), 10000);
    const { runId } = seedRun({ projectId, workflowId: "short-drama.batch-edit", stages: [{ id: "story-understanding" }] });
    const input = {
      projectId,
      assetId,
      provider,
      targetCount: 1,
      workflowRunId: runId,
      workflowSourceFingerprint: "a".repeat(64),
      workflowConfigHash: "b".repeat(64),
    };

    const first = await analyzeAsset(input);
    const afterFirst = getDatabase().prepare("SELECT COUNT(*) AS count FROM candidates WHERE project_id=?").get(projectId) as { count: number };
    const second = await analyzeAsset(input);
    const afterSecond = getDatabase().prepare("SELECT COUNT(*) AS count FROM candidates WHERE project_id=?").get(projectId) as { count: number };

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.analysisRunId).toBe(first.analysisRunId);
    expect(first.candidatesCreated).toBe(1);
    expect(second.candidatesCreated).toBe(1);
    expect(afterFirst.count).toBe(1);
    expect(afterSecond.count).toBe(1);
    expect(mocks.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it("does not reuse an analysis when the source fingerprint changes", async () => {
    const projectId = seedProject();
    const assetId = "asset-analysis-source-change";
    getDatabase().prepare(
      "INSERT INTO assets (id,project_id,source_path,duration_ms,availability_status) VALUES (?,?,?,?, 'available')"
    ).run(assetId, projectId, path.join(workdir, "episode-02.mp4"), 10000);
    const { runId } = seedRun({ projectId, workflowId: "short-drama.batch-edit", stages: [{ id: "story-understanding" }] });
    const input = {
      projectId, assetId, provider, targetCount: 1, workflowRunId: runId,
      workflowSourceFingerprint: "c".repeat(64), workflowConfigHash: "d".repeat(64),
    };

    const first = await analyzeAsset(input);
    const second = await analyzeAsset({ ...input, workflowSourceFingerprint: "e".repeat(64) });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.analysisRunId).not.toBe(first.analysisRunId);
    expect(mocks.chatCompletion).toHaveBeenCalledTimes(2);
    const counts = getDatabase().prepare(
      "SELECT COUNT(*) AS runs, COUNT(DISTINCT workflow_source_fingerprint) AS fingerprints FROM analysis_runs WHERE workflow_run_id=?"
    ).get(runId) as { runs: number; fingerprints: number };
    expect(counts).toEqual({ runs: 2, fingerprints: 2 });
  });
});
