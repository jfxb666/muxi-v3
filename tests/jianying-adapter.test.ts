import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getAppPath: () => "/tmp/muxi-test",
    getPath: () => "/tmp/muxi-test",
  },
}));

import {
  buildCapcutTimelineSpec,
  CAPCUT_CLI_VERSION,
  DEFAULT_CAPCUT_STDOUT_LIMIT_BYTES,
  DEFAULT_CAPCUT_TIMEOUT_MS,
  removeFailedDraftDirectory,
  resolveCapcutCliLimits,
} from "../src/main/workflows/short-drama-batch/jianying-adapter";

describe("native Jianying timeline spec", () => {
  const episodeOne = path.resolve("media", "episode-01.mp4");
  const episodeTwo = path.resolve("media", "episode-02.mp4");
  it("builds a video-only Jianying timeline and does not emit ASR captions as subtitle tracks", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-variant",
      displayName: "MUXI 测试项目 第 1 条",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [
        {
          sourcePath: episodeOne,
          startMs: 1000,
          endMs: 4000,
          durationMs: 3000,
          captions: [
            { startMs: 500, endMs: 1500, text: "第一行对白" },
            { startMs: 1800, endMs: 2500, text: "第二行对白" },
          ],
        },
        {
          sourcePath: episodeTwo,
          startMs: 5000,
          endMs: 7000,
          durationMs: 2000,
          captions: [{ startMs: 5200, endMs: 6500, text: "第三行对白" }],
        },
      ],
    });

    expect(spec.name).toBe("MUXI 测试项目 第 1 条");
    expect(spec.tracks.map((track) => track.type)).toEqual(["video"]);
    expect(spec.tracks).toHaveLength(1);
    expect(spec.tracks[0].items).toEqual([
      { path: episodeOne, start: 0, duration: 3, sourceStart: 1, type: "video" },
      { path: episodeTwo, start: 3, duration: 2, sourceStart: 5, type: "video" },
    ]);
  });

  it("rejects unsafe draft names, invalid dimensions and invalid source ranges", () => {
    const base = {
      draftName: "MUXI-project-run-variant",
      displayName: "MUXI 项目",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [{ sourcePath: path.resolve("media", "episode.mp4"), startMs: 100, endMs: 500, durationMs: 400 }],
    };
    expect(() => buildCapcutTimelineSpec({ ...base, draftName: "../outside" })).toThrow(/安全/);
    expect(() => buildCapcutTimelineSpec({ ...base, width: 100 })).toThrow(/画布/);
    expect(() => buildCapcutTimelineSpec({ ...base, segments: [{ ...base.segments[0], durationMs: 399 }] })).toThrow(/时间码/);
    expect(() => buildCapcutTimelineSpec({ ...base, segments: [{ ...base.segments[0], sourcePath: "relative.mp4" }] })).toThrow(/时间码/);
  });

  it("appends the assigned outro on its own track after the last main segment", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-outro",
      displayName: "MUXI 片尾测试",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [
        { sourcePath: episodeOne, startMs: 1000, endMs: 4000, durationMs: 3000 },
        { sourcePath: episodeTwo, startMs: 5000, endMs: 7000, durationMs: 2000 },
      ],
      outro: { sourcePath: path.resolve("media", "outro.mp4"), kind: "video", durationMs: 4000 },
    });
    expect(spec.tracks).toHaveLength(2);
    expect(spec.tracks[0].items).toHaveLength(2);
    expect(spec.tracks[1].name).toContain("片尾");
    expect(spec.tracks[1].items[0]).toMatchObject({
      path: path.resolve("media", "outro.mp4"),
      start: 5,
      duration: 4,
      sourceStart: 0,
      type: "video",
    });
  });

  it("marks an image outro as a photo item, which capcut-cli requires a duration for", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-photo",
      displayName: "MUXI 图片片尾",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [{ sourcePath: episodeOne, startMs: 0, endMs: 2500, durationMs: 2500 }],
      outro: { sourcePath: path.resolve("media", "outro.png"), kind: "image", durationMs: 3000 },
    });
    expect(spec.tracks[1].items[0]).toMatchObject({ type: "photo", start: 2.5, duration: 3 });
  });

  it("leaves the ratio label to capcut-cli, which rejects labels outside its presets", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-ratio",
      displayName: "MUXI 比例",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [{ sourcePath: episodeOne, startMs: 0, endMs: 2500, durationMs: 2500 }],
    });
    // capcut-cli 0.36.0 resolveCanvas throws Unknown --ratio original while width/height are
    // both given, so sending any label here aborts every compile.
    expect(spec).not.toHaveProperty("ratio");
  });

  it("spans a still-image template across the whole timeline including the outro", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-template",
      displayName: "MUXI 模板",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [
        { sourcePath: episodeOne, startMs: 0, endMs: 3000, durationMs: 3000 },
        { sourcePath: episodeTwo, startMs: 0, endMs: 2000, durationMs: 2000 },
      ],
      outro: { sourcePath: path.resolve("media", "outro.mp4"), kind: "video", durationMs: 3000 },
      template: { sourcePath: path.resolve("media", "frame.png"), kind: "image" },
    });
    const track = spec.tracks[2];
    expect(track.name).toContain("模板");
    expect(track.items).toEqual([
      expect.objectContaining({ start: 0, duration: 8, sourceStart: 0, type: "photo" }),
    ]);
  });

  it("loops a short video template and clips the last repetition to the timeline end", () => {
    const spec = buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-loop",
      displayName: "MUXI 循环模板",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [
        { sourcePath: episodeOne, startMs: 0, endMs: 3000, durationMs: 3000 },
        { sourcePath: episodeTwo, startMs: 0, endMs: 2000, durationMs: 2000 },
      ],
      template: { sourcePath: path.resolve("media", "frame.mp4"), kind: "video", durationMs: 3000 },
    });
    expect(spec.tracks[1].items.map((item) => [item.start, item.duration])).toEqual([[0, 3], [3, 2]]);
  });

  it("rejects a video template without a usable duration", () => {
    expect(() => buildCapcutTimelineSpec({
      draftName: "MUXI-project-run-badtpl",
      displayName: "MUXI 坏模板",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [{ sourcePath: episodeOne, startMs: 0, endMs: 2500, durationMs: 2500 }],
      template: { sourcePath: path.resolve("media", "frame.mp4"), kind: "video", durationMs: 0 },
    })).toThrow(/模板/);
  });

  it("rejects an outro that is not renderable", () => {
    const base = {
      draftName: "MUXI-project-run-bad",
      displayName: "MUXI 非法片尾",
      width: 1080,
      height: 1920,
      fps: 30,
      segments: [{ sourcePath: episodeOne, startMs: 0, endMs: 2500, durationMs: 2500 }],
    };
    expect(() => buildCapcutTimelineSpec({ ...base, outro: { sourcePath: "relative.mp4", kind: "video", durationMs: 3000 } })).toThrow(/片尾/);
    expect(() => buildCapcutTimelineSpec({ ...base, outro: { sourcePath: path.resolve("media", "o.mp4"), kind: "image", durationMs: 0 } })).toThrow(/片尾/);
  });

  it("pins the adapter to the audited package release", () => {
    expect(CAPCUT_CLI_VERSION).toBe("0.36.0");
  });
});

describe("failed draft cleanup", () => {
  it("removes the half-written draft so the same draft name can be retried", async () => {
    const draftsDir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-drafts-"));
    const draftName = "MUXI-project-run-variant";
    const draftPath = path.join(draftsDir, draftName);
    await fs.mkdir(path.join(draftPath, "materials"), { recursive: true });
    await fs.writeFile(path.join(draftPath, "draft_content.json"), "{}", "utf8");

    await expect(removeFailedDraftDirectory(draftsDir, draftName)).resolves.toBeNull();
    await expect(fs.stat(draftPath)).rejects.toThrow(/ENOENT/);
    await fs.rm(draftsDir, { recursive: true, force: true });
  });

  it("refuses names that escape the draft library and deletes nothing", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-drafts-"));
    const draftsDir = path.join(root, "drafts");
    const outside = path.join(root, "outside");
    await fs.mkdir(draftsDir, { recursive: true });
    await fs.mkdir(outside, { recursive: true });

    await expect(removeFailedDraftDirectory(draftsDir, "../outside")).resolves.toMatch(/拒绝清理/);
    await expect(fs.stat(outside)).resolves.toBeTruthy();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("treats an already missing draft directory as clean", async () => {
    const draftsDir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-drafts-"));
    await expect(removeFailedDraftDirectory(draftsDir, "MUXI-absent")).resolves.toBeNull();
    await fs.rm(draftsDir, { recursive: true, force: true });
  });
});

describe("capcut-cli caps", () => {
  it("defaults to the shipped caps and accepts env overrides", () => {
    expect(resolveCapcutCliLimits({})).toEqual({
      timeoutMs: DEFAULT_CAPCUT_TIMEOUT_MS,
      stdoutLimitBytes: DEFAULT_CAPCUT_STDOUT_LIMIT_BYTES,
    });
    expect(resolveCapcutCliLimits({ MUXI_CAPCUT_CLI_TIMEOUT_MS: "60000", MUXI_CAPCUT_CLI_STDOUT_LIMIT_BYTES: "8192" })).toEqual({
      timeoutMs: 60000,
      stdoutLimitBytes: 8192,
    });
  });

  it("ignores unusable overrides instead of disabling the safety valve", () => {
    const limits = resolveCapcutCliLimits({ MUXI_CAPCUT_CLI_TIMEOUT_MS: "0", MUXI_CAPCUT_CLI_STDOUT_LIMIT_BYTES: "-1" });
    expect(limits.timeoutMs).toBe(DEFAULT_CAPCUT_TIMEOUT_MS);
    expect(limits.stdoutLimitBytes).toBe(DEFAULT_CAPCUT_STDOUT_LIMIT_BYTES);
    expect(resolveCapcutCliLimits({ MUXI_CAPCUT_CLI_TIMEOUT_MS: "abc" }).timeoutMs).toBe(DEFAULT_CAPCUT_TIMEOUT_MS);
  });
});
