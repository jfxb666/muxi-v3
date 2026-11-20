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
  ffprobeMedia: vi.fn(async (filePath: string) => {
    if (filePath.endsWith("bad.mp4")) throw new Error("invalid media");
    return {
      durationMs: 6500,
      width: 1280,
      height: 720,
      fps: 30,
      videoCodec: "h264",
      audioCodec: "aac",
      hasAudio: true,
      fileSizeBytes: fs.statSync(filePath).size,
    };
  }),
}));

import { getAssetById, recheckAssetAvailability } from "../src/main/services/asset-service";

const PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const ASSET_ID = "asset-recheck";

let root = "";

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-recheck-"));
  testState.db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES (?, '重检项目', ?)"
  ).run(PROJECT_ID, root);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  fs.rmSync(root, { recursive: true, force: true });
});

function register(sourcePath: string): void {
  testState.db!.prepare(
    "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES (?, ?, ?, 'available')"
  ).run(ASSET_ID, PROJECT_ID, sourcePath);
}

describe("asset availability recheck", () => {
  it("marks a deleted source as missing", async () => {
    const sourcePath = path.join(root, "gone.mp4");
    register(sourcePath);
    const asset = await recheckAssetAvailability(ASSET_ID);
    expect(asset?.availability_status).toBe("missing");
    expect(asset?.probe_error).toContain("不可访问或不存在");
  });

  it("does not treat a directory as an available asset", async () => {
    const sourcePath = path.join(root, "folder.mp4");
    fs.mkdirSync(sourcePath);
    register(sourcePath);
    const asset = await recheckAssetAvailability(ASSET_ID);
    expect(asset?.availability_status).toBe("probe_failed");
    expect(asset?.probe_error).toContain("不是文件");
  });

  it("re-probes a valid file and refreshes metadata", async () => {
    const sourcePath = path.join(root, "good.mp4");
    fs.writeFileSync(sourcePath, "video-bytes");
    register(sourcePath);
    const asset = await recheckAssetAvailability(ASSET_ID);
    expect(asset?.availability_status).toBe("available");
    expect(asset?.probe_error).toBeNull();
    expect(asset?.duration_ms).toBe(6500);
    expect(asset?.width).toBe(1280);
    expect(asset?.has_audio).toBe(1);
    expect(asset?.file_size_bytes).toBe(fs.statSync(sourcePath).size);
  });

  it("records a probe failure instead of pretending the file is usable", async () => {
    const sourcePath = path.join(root, "bad.mp4");
    fs.writeFileSync(sourcePath, "corrupt");
    register(sourcePath);
    const asset = await recheckAssetAvailability(ASSET_ID);
    expect(asset?.availability_status).toBe("probe_failed");
    expect(asset?.probe_error).toContain("invalid media");
    expect(getAssetById(ASSET_ID)?.availability_status).toBe("probe_failed");
  });
});
