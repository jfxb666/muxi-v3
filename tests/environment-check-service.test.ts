import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ffmpegAvailable: true,
  draftDirOverride: "" as string,
}));

vi.mock("../src/main/services/diagnostics-service", () => ({
  getSystemHealth: async () => ({
    appVersion: "test",
    ffmpeg: { available: state.ffmpegAvailable, version: state.ffmpegAvailable ? "ffmpeg 9.0" : null },
    ffprobe: { available: true, version: "ffprobe 9.0" },
    whisper: { available: false, version: null },
  }),
}));

import {
  getEnvironmentCheck, resolveJianyingDraftDir, resolveJianyingVersion,
} from "../src/main/services/environment-check-service";

describe("environment check service", () => {
  let tempRoot: string;
  const originalLocalAppData = process.env.LOCALAPPDATA;
  const originalOverride = process.env.MUXI_JIANYING_DRAFT_DIR;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-envcheck-"));
    state.ffmpegAvailable = true;
    delete process.env.MUXI_JIANYING_DRAFT_DIR;
  });

  afterEach(() => {
    if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = originalLocalAppData;
    if (originalOverride === undefined) delete process.env.MUXI_JIANYING_DRAFT_DIR;
    else process.env.MUXI_JIANYING_DRAFT_DIR = originalOverride;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("derives the draft directory from LOCALAPPDATA instead of a hard-coded user name", () => {
    process.env.LOCALAPPDATA = path.join(tempRoot, "AppData", "Local");
    const expected = path.join(
      tempRoot, "AppData", "Local", "JianyingPro", "User Data", "Projects", "com.lveditor.draft"
    );
    expect(resolveJianyingDraftDir()).toBe(expected);
    expect(resolveJianyingDraftDir()).not.toContain("Administrator");
  });

  it("honors an explicit draft directory override", () => {
    process.env.MUXI_JIANYING_DRAFT_DIR = path.join(tempRoot, "custom-drafts");
    expect(resolveJianyingDraftDir()).toBe(path.join(tempRoot, "custom-drafts"));
  });

  it("marks required tools as not ready and gives guidance when FFmpeg is missing", async () => {
    state.ffmpegAvailable = false;
    const report = await getEnvironmentCheck();
    expect(report.requiredReady).toBe(false);
    const ffmpeg = report.items.find((item) => item.id === "ffmpeg");
    expect(ffmpeg?.available).toBe(false);
    expect(ffmpeg?.guidance).toContain("MUXI_FFMPEG_PATH");
  });

  it("reports the draft library as available when the directory exists", async () => {
    const draftDir = path.join(tempRoot, "drafts");
    fs.mkdirSync(draftDir);
    process.env.MUXI_JIANYING_DRAFT_DIR = draftDir;
    const report = await getEnvironmentCheck();
    const jianying = report.items.find((item) => item.id === "jianying");
    expect(jianying?.available).toBe(true);
    expect(jianying?.level).toBe("optional");
  });

  it("detects a Jianying version from the version marker next to the draft library", () => {
    const draftDir = path.join(tempRoot, "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
    fs.mkdirSync(draftDir, { recursive: true });
    fs.writeFileSync(path.join(tempRoot, "JianyingPro", "version.txt"), "11.8.0", "utf8");
    expect(resolveJianyingVersion(draftDir)).toBe("11.8.0");
  });

  it("returns no version when no marker exists", () => {
    const draftDir = path.join(tempRoot, "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
    fs.mkdirSync(draftDir, { recursive: true });
    expect(resolveJianyingVersion(draftDir)).toBeNull();
  });

  it("keeps generatedAt and platform for evidence records", async () => {
    const report = await getEnvironmentCheck();
    expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.platform).toBe(process.platform);
    expect(report.items).toHaveLength(4);
  });
});
