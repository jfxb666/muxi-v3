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
    if (filePath.endsWith("broken.mp4")) throw new Error("ffprobe failed");
    return {
      durationMs: 5000,
      width: 320,
      height: 180,
      fps: 25,
      videoCodec: "h264",
      audioCodec: "aac",
      hasAudio: true,
      fileSizeBytes: fs.statSync(filePath).size,
    };
  }),
}));

vi.mock("../src/main/services/thumbnail-service", () => ({
  generateAssetThumbnail: vi.fn(async () => null),
}));

import {
  startProjectScan, getScanRun, latestScanRun, recoverInterruptedScans, cancelProjectScan,
} from "../src/main/services/scan-service";

const PROJECT_ID = "33333333-3333-4333-8333-333333333333";

let root = "";

async function waitForFinal(scanId: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const scan = getScanRun(scanId)!;
    if (!["queued", "running"].includes(scan.status)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("scan did not finish in time");
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-scan-test-"));
  fs.mkdirSync(path.join(root, "nested"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, "a.mp4"), "video-a");
  fs.writeFileSync(path.join(root, "nested", "b.mkv"), "video-b");
  fs.writeFileSync(path.join(root, "nested", "notes.txt"), "not a video");
  fs.writeFileSync(path.join(root, "node_modules", "ignored.mp4"), "ignored");
  fs.writeFileSync(path.join(root, ".git", "ignored.mp4"), "ignored");
  testState.db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES (?, '扫描项目', ?)"
  ).run(PROJECT_ID, root);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("project directory scan", () => {
  it("cancels a queued scan and only requests cancellation for a running scan", () => {
    const queuedId = "44444444-4444-4444-8444-444444444444";
    const runningId = "55555555-5555-4555-8555-555555555555";
    testState.db!.prepare(
      `INSERT INTO project_scan_runs (id, project_id, root_path, status, mode)
       VALUES (?, ?, ?, 'queued', 'incremental')`
    ).run(queuedId, PROJECT_ID, root);
    testState.db!.prepare(
      `INSERT INTO project_scan_runs (id, project_id, root_path, status, mode)
       VALUES (?, ?, ?, 'running', 'incremental')`
    ).run(runningId, PROJECT_ID, root);

    const cancelled = cancelProjectScan(queuedId);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancel_requested).toBe(1);

    const requesting = cancelProjectScan(runningId);
    expect(requesting.status).toBe("running");
    expect(requesting.cancel_requested).toBe(1);
  });

  it("recursively ingests videos, skips unsupported and ignored directories", async () => {
    const scan = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(scan.id);
    const finished = getScanRun(scan.id)!;

    expect(finished.status).toBe("completed");
    expect(finished.discovered_count).toBe(2);
    expect(finished.imported_count).toBe(2);
    expect(finished.failed_count).toBe(0);
    const rows = testState.db!.prepare("SELECT source_path FROM assets ORDER BY source_path").all() as Array<{ source_path: string }>;
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.source_path.endsWith("notes.txt"))).toBe(false);
    expect(rows.some((row) => row.source_path.includes("node_modules"))).toBe(false);
    expect(rows.some((row) => row.source_path.includes(".git"))).toBe(false);
  });

  it("skips unchanged files on an incremental rescan", async () => {
    const first = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(first.id);
    const second = startProjectScan({ projectId: PROJECT_ID, mode: "incremental" });
    await waitForFinal(second.id);
    const finished = getScanRun(second.id)!;
    expect(finished.imported_count).toBe(0);
    expect(finished.skipped_count).toBe(2);
    expect(latestScanRun(PROJECT_ID)?.id).toBe(second.id);
  });

  it("counts probe failures and finishes with errors", async () => {
    fs.writeFileSync(path.join(root, "broken.mp4"), "not a real video");
    const scan = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(scan.id);
    const finished = getScanRun(scan.id)!;

    expect(finished.status).toBe("completed_with_errors");
    expect(finished.failed_count).toBe(1);
    const broken = testState.db!.prepare(
      "SELECT availability_status, probe_error FROM assets WHERE source_path LIKE '%broken.mp4'"
    ).get() as { availability_status: string; probe_error: string };
    expect(broken.availability_status).toBe("probe_failed");
    expect(broken.probe_error).toContain("ffprobe failed");
  });

  it("marks registered assets as missing when their source file disappears", async () => {
    const first = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(first.id);
    const target = path.join(root, "a.mp4");
    fs.rmSync(target);

    const second = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(second.id);
    const finished = getScanRun(second.id)!;
    expect(finished.status).toBe("completed_with_errors");
    expect(finished.failed_count).toBe(1);
    const row = testState.db!.prepare(
      "SELECT availability_status, probe_error FROM assets WHERE source_path = ?"
    ).get(target) as { availability_status: string; probe_error: string };
    expect(row.availability_status).toBe("missing");
    expect(row.probe_error).toContain("未找到源文件");
  });

  it("does not mark assets outside the project root as missing", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-outside-"));
    const outsideFile = path.join(outside, "external.mp4");
    fs.writeFileSync(outsideFile, "external-video");
    testState.db!.prepare(
      "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES ('outside-1', ?, ?, 'available')"
    ).run(PROJECT_ID, outsideFile);

    const scan = startProjectScan({ projectId: PROJECT_ID });
    await waitForFinal(scan.id);
    const row = testState.db!.prepare(
      "SELECT availability_status FROM assets WHERE id = 'outside-1'"
    ).get() as { availability_status: string };
    expect(row.availability_status).toBe("available");
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("marks interrupted scans as recoverable failures", () => {
    const scanId = "44444444-4444-4444-8444-444444444444";
    testState.db!.prepare(
      "INSERT INTO project_scan_runs (id, project_id, root_path, status) VALUES (?, ?, ?, 'running')"
    ).run(scanId, PROJECT_ID, root);
    const recovered = recoverInterruptedScans();
    expect(recovered).toBe(1);
    const row = getScanRun(scanId)!;
    expect(row.status).toBe("failed");
    expect(row.error_message).toContain("重新扫描");
  });
});
