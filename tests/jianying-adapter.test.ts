import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getAppPath: () => "/tmp/muxi-test",
    getPath: () => "/tmp/muxi-test",
  },
}));

import { buildCapcutTimelineSpec, CAPCUT_CLI_VERSION } from "../src/main/workflows/short-drama-batch/jianying-adapter";

describe("native Jianying timeline spec", () => {
  const episodeOne = path.resolve("media", "episode-01.mp4");
  const episodeTwo = path.resolve("media", "episode-02.mp4");
  it("builds a deterministic editable video track and clips source-timed subtitles onto timeline time", () => {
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
            { startMs: 500, endMs: 1500, text: "  第一行对白  " },
            { startMs: 1800, endMs: 2500, text: "第二行\n对白" },
            { startMs: 4100, endMs: 4500, text: "片段之外" },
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
    expect(spec.tracks.map((track) => track.type)).toEqual(["video", "text"]);
    expect(spec.tracks[0].items).toEqual([
      { path: episodeOne, start: 0, duration: 3, sourceStart: 1, type: "video" },
      { path: episodeTwo, start: 3, duration: 2, sourceStart: 5, type: "video" },
    ]);
    expect(spec.tracks[1].items).toEqual([
      { text: "第一行对白", start: 0, duration: 0.5 },
      { text: "第二行 对白", start: 0.8, duration: 0.7 },
      { text: "第三行对白", start: 3.2, duration: 1.3 },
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

  it("pins the adapter to the audited package release", () => {
    expect(CAPCUT_CLI_VERSION).toBe("0.36.0");
  });
});
