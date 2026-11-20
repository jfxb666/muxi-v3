import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  transcribe: vi.fn(),
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

vi.mock("../src/main/media/whisper", () => ({
  transcribeLocalAudio: testState.transcribe,
}));

import { ensureTranscriptEvidence } from "../src/main/services/transcription-service";
import { listEvidenceForAsset } from "../src/main/services/evidence-service";

describe("local transcript evidence", () => {
  beforeEach(() => {
    testState.db = new DatabaseSync(":memory:");
    runMigrations(testState.db);
    testState.db.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES ('p1', 'ASR 项目', 'C:/tmp/muxi')"
    ).run();
    testState.db.prepare(
      `INSERT INTO assets (id, project_id, source_path, has_audio, availability_status)
       VALUES ('a1', 'p1', 'C:/tmp/muxi/source.mp4', 1, 'available')`
    ).run();
    testState.transcribe.mockReset();
  });

  afterEach(() => {
    testState.db?.close();
    testState.db = null;
  });

  it("writes local ASR segments as transcript evidence and caches them", async () => {
    testState.transcribe.mockResolvedValue({
      language: "zh",
      model: "base",
      elapsedMs: 1200,
      segments: [
        { startMs: 0, endMs: 3000, text: "第一句对白" },
        { startMs: 3200, endMs: 6200, text: "第二句对白" },
      ],
    });

    const first = await ensureTranscriptEvidence("a1");
    expect(first.created).toBe(2);
    expect(first.cached).toBe(false);
    expect(listEvidenceForAsset("a1", "transcript")).toHaveLength(2);

    const second = await ensureTranscriptEvidence("a1");
    expect(second.cached).toBe(true);
    expect(second.created).toBe(2);
    expect(testState.transcribe).toHaveBeenCalledTimes(1);
  });

  it("replaces existing transcript evidence when force is requested", async () => {
    testState.transcribe
      .mockResolvedValueOnce({
        language: "zh",
        model: "base",
        elapsedMs: 1000,
        segments: [{ startMs: 0, endMs: 2000, text: "旧对白" }],
      })
      .mockResolvedValueOnce({
        language: "zh",
        model: "base",
        elapsedMs: 1100,
        segments: [{ startMs: 0, endMs: 2500, text: "新对白" }],
      });

    await ensureTranscriptEvidence("a1");
    const forced = await ensureTranscriptEvidence("a1", { force: true });
    const rows = listEvidenceForAsset("a1", "transcript");
    expect(forced.created).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe("新对白");
  });

  it("does not call whisper for assets without an audio track", async () => {
    testState.db!.prepare("UPDATE assets SET has_audio = 0 WHERE id = 'a1'").run();
    const result = await ensureTranscriptEvidence("a1");
    expect(result.created).toBe(0);
    expect(result.warning).toContain("没有音轨");
    expect(testState.transcribe).not.toHaveBeenCalled();
  });
});
