import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS, ipcRequestSchemas, type DuanjuBridge, type IpcRequestKey } from "../../src/shared/duanju-ipc";
import { registerIpcHandlers } from "../../src/main/ipc/register-ipc";
import { JobManager } from "../../src/main/duanju/job-manager";
import { closeAppStore, resolveDataDir, upsertJobHistory } from "../../src/main/storage/app-store";

// Only Electron is replaced. The exposed preload, sender checks, parsers and handlers are real.
const transport = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload: unknown) => unknown>(),
  expose: vi.fn<(name: string, value: DuanjuBridge) => void>(),
  invoke: vi.fn<(channel: string, payload?: unknown) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  app: { getAppPath: () => process.cwd(), isPackaged: true },
  ipcMain: {
    removeHandler: (channel: string) => transport.handlers.delete(channel),
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) => {
      transport.handlers.set(channel, handler);
    },
  },
  BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }), getAllWindows: () => [] },
  ipcRenderer: { invoke: transport.invoke },
  contextBridge: { exposeInMainWorld: transport.expose },
}));

let bridge: DuanjuBridge;
beforeAll(async () => {
  registerIpcHandlers();
  await import("../../src/preload/index");
  bridge = transport.expose.mock.calls[0][1];
  const frame = {
    url: pathToFileURL(path.resolve("dist/renderer/index.html")).href,
    processId: 1, routingId: 1, parent: null,
  };
  transport.invoke.mockImplementation(async (channel, payload) => {
    const handler = transport.handlers.get(channel);
    if (!handler) throw new Error("Missing IPC handler: " + channel);
    return handler({ senderFrame: frame, sender: { mainFrame: frame } }, payload);
  });
});

describe("renderer to main IPC", () => {
  it("registers every request and rejects invalid IDs before lookup", async () => {
    const keys = Object.keys(ipcRequestSchemas) as IpcRequestKey[];
    expect([...transport.handlers.keys()].sort()).toEqual(keys.map((key) => IPC_CHANNELS[key]).sort());
    expect(await bridge.listJobs()).toEqual([]);
    expect(await bridge.loadSession("missing")).toBeNull();
    await expect(bridge.loadSession("  ")).rejects.toThrow();
    await expect(bridge.cancelJob("")).rejects.toThrow();
    expect(await bridge.cancelJob("missing")).toEqual({ cancelled: false });
    await expect(transport.invoke(IPC_CHANNELS.listJobs, { extra: 1 })).rejects.toThrow();
  });

  it("retries an interrupted plan with its original parameters at most once while running", async () => {
    const previous = new JobManager();
    previous.setCallbacks({ onJobCheckpoint: upsertJobHistory });
    const episodesDir = path.join(resolveDataDir(), "missing-source");
    const { jobId } = previous.enqueuePlanJob(
      { episodesDir, customDramaTitle: "中断的计划", analysisMode: "local_offline" },
      () => new Promise(() => {}),
    );
    closeAppStore();
    registerIpcHandlers();
    expect(await bridge.listJobs()).toMatchObject([{ jobId, status: "interrupted", canRetry: true }]);
    await expect(bridge.retryJob("  ")).rejects.toThrow();
    const attempts = await Promise.allSettled([bridge.retryJob(jobId), bridge.retryJob(jobId)]);
    expect(attempts.map((attempt) => attempt.status)).toEqual(["fulfilled", "rejected"]);
    await vi.waitFor(async () => {
      expect(await bridge.listJobs()).toMatchObject([{
        jobId, status: "failed", dramaTitle: "中断的计划", error: expect.stringContaining("missing-source"), canRetry: true,
      }]);
    });
    expect(await bridge.dismissJob(jobId)).toEqual({ dismissed: true });
    await expect(bridge.retryJob(jobId)).rejects.toThrow();
  });
});
