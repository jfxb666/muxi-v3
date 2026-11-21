import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  userData: "",
}));

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.1.0",
    getPath: () => testState.userData,
  },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

vi.mock("../src/main/media/ffmpeg", () => ({
  resolveFfmpegPath: () => "missing-ffmpeg",
  resolveFfprobePath: () => "missing-ffprobe",
}));

vi.mock("../src/main/media/whisper", () => ({
  getWhisperStatus: () => ({ ready: false, error: "未安装本地 ASR" }),
}));

import { exportDiagnostics, getDiagnosticsInfo } from "../src/main/services/diagnostics-service";

describe("diagnostics failure handling", () => {
  let db: DatabaseSync;
  let tempRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-diagnostics-test-"));
    testState.userData = path.join(tempRoot, "user-data");
    fs.mkdirSync(testState.userData);
  });

  afterEach(() => {
    testState.db = null;
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("reports a missing diagnostics target without leaking its absolute path", async () => {
    const missing = path.join(tempRoot, "missing-output");
    let message = "";
    try {
      await exportDiagnostics(missing);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("诊断输出目录不存在");
    expect(message).not.toContain(missing);
  });

  it("reports a diagnostics target that is a file without leaking its absolute path", async () => {
    const blocked = path.join(tempRoot, "output-file");
    fs.writeFileSync(blocked, "not a directory", "utf8");

    let message = "";
    try {
      await exportDiagnostics(blocked);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain("诊断输出路径不是文件夹");
    expect(message).not.toContain(blocked);
  });

  it("degrades to a warning when the logs path is a file", async () => {
    fs.writeFileSync(path.join(testState.userData, "logs"), "not a directory", "utf8");

    const info = await getDiagnosticsInfo();

    expect(info.logFiles).toEqual([]);
    expect(info.warnings.join("；")).toContain("日志目录不可用");
  });

  it("exports a diagnostics package with the log warning included", async () => {
    fs.writeFileSync(path.join(testState.userData, "logs"), "not a directory", "utf8");
    const outputDir = path.join(tempRoot, "diagnostics-output");
    fs.mkdirSync(outputDir);

    const result = await exportDiagnostics(outputDir);
    const report = JSON.parse(fs.readFileSync(path.join(result.folderPath, "diagnostics.json"), "utf8")) as {
      warnings: string[];
    };

    expect(result.files).toContain("diagnostics.json");
    expect(report.warnings.join("；")).toContain("日志目录不可用");
  });
});
