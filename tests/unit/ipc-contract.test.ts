import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchExportCompletedSessions } from "../../src/main/duanju/batch-session-exporter";
import * as draftVerifier from "../../src/main/duanju/jianying-draft-verifier";
import { registerSettingsIpcHandlers } from "../../src/main/ipc/register-settings-ipc";
import { IPC_CHANNELS, ipcRequestSchemas, parseIpcRequest } from "../../src/shared/duanju-ipc";

type SettingsHandler = (event: unknown, input: unknown) => Promise<unknown>;
const mocks = vi.hoisted(() => ({
  handleTrusted: vi.fn<(key: string, handler: SettingsHandler) => void>(),
  openPath: vi.fn().mockResolvedValue(""),
  showItemInFolder: vi.fn(),
  importEncryptedBackup: vi.fn(),
  setLimits: vi.fn(),
  applyProxy: vi.fn(),
  exportMashup: vi.fn(async ({ outputDir }: { outputDir: string }) => ({ outputDir, exportedFiles: [] })),
}));
vi.mock("electron", () => ({ shell: { openPath: mocks.openPath, showItemInFolder: mocks.showItemInFolder } }));
vi.mock("../../src/main/ipc/ipc-helpers", () => ({ handleTrusted: mocks.handleTrusted }));
vi.mock("../../src/main/duanju/job-manager", () => ({ sharedJobManager: { setLimits: mocks.setLimits } }));
vi.mock("../../src/main/net/system-fetch", () => ({ applyCustomProxyToElectronSession: mocks.applyProxy }));
vi.mock("../../src/main/storage/config-backup", () => ({ importEncryptedBackup: mocks.importEncryptedBackup }));
vi.mock("../../src/main/storage/app-store", () => ({
  getAppSettings: () => ({ maxConcurrentAiJobs: 3, maxConcurrentMediaJobs: 2, httpProxyUrl: "http://localhost:8080" }),
  loadMashupSession: (sessionId: string) => ({ sessionId, draftName: "..", dramaTitle: "Mix", clips: [], validation: {} }),
}));
vi.mock("../../src/main/duanju/cut-series", () => ({}));
vi.mock("../../src/main/duanju/mashup-series", () => ({ exportMashupSessionToMp4: mocks.exportMashup }));

function invokeSettings(key: "openPath" | "importEncryptedBackup", input: unknown) {
  const entry = mocks.handleTrusted.mock.calls.find(([name]) => name === key);
  if (!entry) throw new Error("Missing handler for " + key);
  return entry[1]({}, input);
}

describe("shared IPC contract", () => {
  it("rejects empty session IDs and output paths for direct and queued exports", () => {
    for (const key of ["exportMp4Clips", "exportMashupMp4", "enqueueExportMp4Job", "enqueueMashupMp4Job"] as const) {
      expect(() => parseIpcRequest(key, { sessionId: "  ", outputDir: "out" })).toThrow();
      expect(() => parseIpcRequest(key, { sessionId: "abc", outputDir: "  " })).toThrow();
    }
  });

  it("covers each invoke channel exactly once and keeps event names distinct", () => {
    const names = Object.values(IPC_CHANNELS);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(ipcRequestSchemas).sort()).toEqual(
      Object.keys(IPC_CHANNELS).filter((key) => !key.endsWith("Event")).sort(),
    );
  });
});

describe("settings IPC and batch export safeguards", () => {
  let dir: string;
  beforeEach(() => {
    vi.clearAllMocks();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-ipc-"));
    registerSettingsIpcHandlers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("opens directories and supported output files and reports missing paths", async () => {
    expect(await invokeSettings("openPath", dir)).toEqual({ ok: true });
    expect(mocks.openPath).toHaveBeenCalledWith(dir);
    const extensions = ["MP4", "mov", "mkv", "wav", "mp3", "md", "csv", "tsv", "json", "txt", "zip", "jpg", "jpeg", "png", "webp"];
    for (const ext of extensions) {
      const file = path.join(dir, "export." + ext);
      fs.writeFileSync(file, "");
      expect(await invokeSettings("openPath", file)).toEqual({ ok: true });
      expect(mocks.openPath).toHaveBeenCalledWith(file);
    }
    expect(await invokeSettings("openPath", path.join(dir, "missing.mp4"))).toMatchObject({ ok: false });
    expect(mocks.openPath).toHaveBeenCalledTimes(extensions.length + 1);
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it("propagates shell errors for supported paths", async () => {
    mocks.openPath.mockResolvedValueOnce("open failed");
    expect(await invokeSettings("openPath", dir)).toEqual({ ok: false, error: "open failed" });
  });

  it("reveals executable, script, shortcut and unknown files without launching them", async () => {
    for (const suffix of ["mp4.exe", "bat", "PS1", "lnk", "msi", "cmd", "unknown"]) {
      const file = path.join(dir, "output." + suffix);
      fs.writeFileSync(file, "");
      await invokeSettings("openPath", file);
      expect(mocks.showItemInFolder).toHaveBeenCalledWith(file);
    }
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it("applies restored job limits and proxy only after a successful import", async () => {
    const input = { filePath: path.join(dir, "test.muxi-backup"), passphrase: "test-value-alpha" };
    mocks.importEncryptedBackup.mockRejectedValueOnce(new Error("invalid backup"));
    await expect(invokeSettings("importEncryptedBackup", input)).rejects.toThrow("invalid backup");
    mocks.importEncryptedBackup.mockResolvedValueOnce({ ok: false });
    expect(await invokeSettings("importEncryptedBackup", input)).toEqual({ ok: false });
    expect(mocks.setLimits).not.toHaveBeenCalled();
    expect(mocks.applyProxy).not.toHaveBeenCalled();
    mocks.importEncryptedBackup.mockResolvedValueOnce({ ok: true });
    expect(await invokeSettings("importEncryptedBackup", input)).toEqual({ ok: true });
    expect(mocks.setLimits).toHaveBeenCalledWith(3, 2);
    expect(mocks.applyProxy).toHaveBeenCalledWith("http://localhost:8080");
  });

  function exportMix() {
    return batchExportCompletedSessions({
      target: "mp4",
      outputDir: dir,
      items: [{ workflowKind: "mashup", sessionId: "mix-session" }],
    });
  }

  it("uses the draft name sanitizer for mashup MP4 output folders", async () => {
    const safeName = draftVerifier.sanitizeJianyingDraftName("..", "mix-session");
    const result = await exportMix();
    expect(result.successCount).toBe(1);
    expect(mocks.exportMashup).toHaveBeenCalledWith(expect.objectContaining({ outputDir: path.join(dir, safeName) }));
  });

  it("rejects an out-of-root mashup directory even if the sanitizer returns it", async () => {
    vi.spyOn(draftVerifier, "sanitizeJianyingDraftName").mockReturnValueOnce(dir + "-sibling");
    const result = await exportMix();
    expect(result.results[0]).toMatchObject({ ok: false, error: expect.stringContaining("越界") });
    expect(mocks.exportMashup).not.toHaveBeenCalled();
  });
});
