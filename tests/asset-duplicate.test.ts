import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

vi.mock("../src/main/media/ffmpeg", () => ({
  ffprobeMedia: vi.fn(async () => ({
    durationMs: 4000, width: 320, height: 180, fps: 25,
    videoCodec: "h264", audioCodec: "aac", hasAudio: true, fileSizeBytes: 1024,
  })),
}));

import { importAsset } from "../src/main/services/asset-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  testState.db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '项目', ?)").run(PROJECT_ID, os.tmpdir());
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

describe("asset duplicate detection", () => {
  it("reports other assets with identical content hash", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-dup-"));
    const first = path.join(dir, "a.mp4");
    const second = path.join(dir, "b.mp4");
    fs.writeFileSync(first, "identical-video-bytes");
    fs.writeFileSync(second, "identical-video-bytes");

    const importedFirst = await importAsset({ projectId: PROJECT_ID, filePath: first });
    expect(importedFirst?.duplicate_candidates).toEqual([]);

    const importedSecond = await importAsset({ projectId: PROJECT_ID, filePath: second });
    expect(importedSecond?.duplicate_candidates).toHaveLength(1);
    expect(importedSecond?.duplicate_candidates[0].source_path).toBe(first);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});
