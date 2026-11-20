import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  messages: [] as Array<{ role: string; content: string }>,
  chatCompletion: vi.fn(),
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

vi.mock("../src/main/ai/provider-adapter", () => ({
  chatCompletion: state.chatCompletion,
}));

import {
  analyzeAsset, buildRequestPreview, recoverInterruptedAnalysisRuns,
} from "../src/main/ai/analysis-service";
import { listAssets } from "../src/main/services/asset-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const PROVIDER_ID = "33333333-3333-4333-8333-333333333333";
const SCENE_ID = "44444444-4444-4444-8444-444444444444";
const TRANSCRIPT_ID = "55555555-5555-4555-8555-555555555555";

describe("analysis with local transcripts", () => {
  beforeEach(() => {
    state.db = new DatabaseSync(":memory:");
    state.messages = [];
    state.chatCompletion.mockReset();
    state.chatCompletion.mockImplementation(async (
      _provider: unknown,
      messages: Array<{ role: string; content: string }>,
    ) => {
      state.messages = messages;
      return {
        ok: true,
        httpStatus: 200,
        usage: { promptTokens: 1200, completionTokens: 600 },
        content: JSON.stringify({
          summary: "两人在咖啡馆讨论短剧方案。",
          candidates: [{
            startMs: 0,
            endMs: 4000,
            sceneIds: [1],
            reason: "对白交代了见面和计划，适合作为开场钩子。",
            confidence: "high",
            riskFlags: [],
          }],
        }),
      };
    });
    runMigrations(state.db);
    state.db.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES (?, '对白项目', 'C:/tmp/muxi')"
    ).run(PROJECT_ID);
    state.db.prepare(
      `INSERT INTO assets (id, project_id, source_path, duration_ms, has_audio, availability_status)
       VALUES (?, ?, 'C:/tmp/muxi/source.mp4', 10000, 1, 'available')`
    ).run(ASSET_ID, PROJECT_ID);
    state.db.prepare(
      `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, source)
       VALUES (?, ?, ?, 'scene', 0, 10000, '场景 1', 'local-scene-detect')`
    ).run(SCENE_ID, PROJECT_ID, ASSET_ID);
    state.db.prepare(
      `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, source)
       VALUES (?, ?, ?, 'transcript', 0, 4000, '这是一个本地语音识别测试。', 'whisper.cpp')`
    ).run(TRANSCRIPT_ID, PROJECT_ID, ASSET_ID);
    state.db.prepare(
      `INSERT INTO providers (id, display_name, base_url, default_model, input_price_per_million, output_price_per_million)
       VALUES (?, '测试 Provider', 'https://example.com/v1', 'test-model', 1, 2)`
    ).run(PROVIDER_ID);
  });

  afterEach(() => {
    state.db?.close();
    state.db = null;
  });

  it("sends timed transcript text to the cloud LLM and links it to candidate evidence", async () => {
    const result = await analyzeAsset({
      projectId: PROJECT_ID,
      assetId: ASSET_ID,
      targetCount: 3,
      provider: {
        id: PROVIDER_ID,
        displayName: "测试 Provider",
        baseUrl: "https://example.com/v1",
        defaultModel: "test-model",
        timeoutMs: 1000,
        maxRetries: 0,
      },
    });

    expect(result.ok).toBe(true);
    expect(result.transcriptCount).toBe(1);
    const userMessage = state.messages.find((message) => message.role === "user");
    expect(userMessage?.content).toContain("本地 ASR 对白");
    expect(userMessage?.content).toContain("这是一个本地语音识别测试。");

    const candidate = state.db!.prepare(
      "SELECT evidence_ids, evidence_status FROM candidates WHERE project_id = ?"
    ).get(PROJECT_ID) as { evidence_ids: string; evidence_status: string };
    expect(candidate.evidence_status).toBe("verified");
    expect(JSON.parse(candidate.evidence_ids)).toEqual(
      expect.arrayContaining([SCENE_ID, TRANSCRIPT_ID])
    );
  });

  it("previews transcript fields and token estimates", () => {
    const preview = buildRequestPreview({
      id: PROVIDER_ID,
      displayName: "测试 Provider",
      baseUrl: "https://example.com/v1",
      defaultModel: "test-model",
      timeoutMs: 1000,
      maxRetries: 0,
    }, "找冲突", 1, {
      targetCount: 5,
      transcriptCount: 1,
      transcriptChars: 120,
      inputPricePerMillion: 1,
      outputPricePerMillion: 2,
    });
    expect(preview.fields).toContainEqual(
      expect.objectContaining({ name: "本地 ASR 对白", included: true })
    );
    expect(preview.estimatedInputTokens).toBeGreaterThan(0);
  });

  it("persists an unexpected provider exception as a failed run", async () => {
    state.chatCompletion.mockRejectedValueOnce(new Error("network down"));
    const result = await analyzeAsset({
      projectId: PROJECT_ID,
      assetId: ASSET_ID,
      targetCount: 3,
      provider: {
        id: PROVIDER_ID,
        displayName: "测试 Provider",
        baseUrl: "https://example.com/v1",
        defaultModel: "test-model",
        timeoutMs: 1000,
        maxRetries: 0,
      },
    });

    expect(result.ok).toBe(false);
    expect(result.errorSummary).toContain("network down");
    const run = state.db!.prepare(
      "SELECT status, error_message FROM analysis_runs ORDER BY created_at DESC LIMIT 1"
    ).get() as { status: string; error_message: string };
    expect(run.status).toBe("failed");
    expect(run.error_message).toContain("network down");
    const asset = listAssets(PROJECT_ID)[0];
    expect(asset.analysis_status).toBe("failed");
    expect(asset.analysis_error).toContain("network down");
  });

  it("rolls back candidates when persistence fails mid-run", async () => {
    state.db!.exec(`
      CREATE TRIGGER reject_candidate BEFORE INSERT ON candidates
      BEGIN
        SELECT RAISE(ABORT, 'forced candidate failure');
      END;
    `);
    const result = await analyzeAsset({
      projectId: PROJECT_ID,
      assetId: ASSET_ID,
      targetCount: 3,
      provider: {
        id: PROVIDER_ID,
        displayName: "测试 Provider",
        baseUrl: "https://example.com/v1",
        defaultModel: "test-model",
        timeoutMs: 1000,
        maxRetries: 0,
      },
    });

    expect(result.ok).toBe(false);
    const count = state.db!.prepare(
      "SELECT COUNT(*) AS count FROM candidates WHERE project_id = ?"
    ).get(PROJECT_ID) as { count: number };
    expect(count.count).toBe(0);
    const run = state.db!.prepare(
      "SELECT status FROM analysis_runs ORDER BY created_at DESC LIMIT 1"
    ).get() as { status: string };
    expect(run.status).toBe("failed");
  });

  it("marks interrupted running analyses as failed on restart", () => {
    state.db!.prepare(
      `INSERT INTO analysis_runs
         (id, project_id, asset_id, provider_id, model, prompt_version, status)
       VALUES ('interrupted-run', ?, ?, ?, 'test-model', 'v1', 'running')`
    ).run(PROJECT_ID, ASSET_ID, PROVIDER_ID);

    expect(recoverInterruptedAnalysisRuns()).toBe(1);
    const run = state.db!.prepare(
      "SELECT status, error_message FROM analysis_runs WHERE id = 'interrupted-run'"
    ).get() as { status: string; error_message: string };
    expect(run.status).toBe("failed");
    expect(run.error_message).toContain("应用重启");
  });
});
