import { describe, expect, it } from "vitest";
import { IPC_CHANNELS, ipcRequestSchemas, parseIpcRequest } from "../../src/shared/duanju-ipc";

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
