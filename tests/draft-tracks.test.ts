import { describe, expect, it } from "vitest";
import { compareTracks, parseTracksOutput, roleOfTrackName } from "../src/main/edit-plan/draft-tracks";
import type { DraftTrack } from "../src/main/edit-plan/draft-manifest";

const expected: DraftTrack[] = [
  { role: "main", startMs: 0, durationMs: 4000, itemCount: 2 },
  { role: "outro", startMs: 4000, durationMs: 3000, itemCount: 1 },
];

describe("从草稿里读真实轨（§26.60）", () => {
  it("解析 capcut tracks 的 JSON", () => {
    const tracks = parseTracksOutput(
      '[{"index":0,"id":"x","type":"video","name":"MUXI 主视频轨 · A","segments":2,"duration_us":4000000,"muted":false,"hidden":false,"locked":false}]',
    )!;
    expect(tracks[0]).toMatchObject({ index: 0, type: "video", name: "MUXI 主视频轨 · A", segments: 2, durationUs: 4000000 });
  });

  it("空输出或坏 JSON 返回 null，不伪装成 0 条轨", () => {
    expect(parseTracksOutput("")).toBeNull();
    expect(parseTracksOutput("not json")).toBeNull();
    expect(parseTracksOutput("{}")).toBeNull();
  });

  it("轨数与每条轨条目一致时判一致", () => {
    const actual = parseTracksOutput(
      '[{"index":0,"type":"video","name":"a","segments":2,"duration_us":4000000},{"index":1,"type":"video","name":"b","segments":1,"duration_us":3000000}]',
    );
    expect(compareTracks(expected, actual)).toMatchObject({ ok: true, expectedCount: 2, actualCount: 2, differences: [] });
  });

  it("轨数不符说清差几条", () => {
    const actual = parseTracksOutput('[{"index":0,"type":"video","name":"a","segments":2,"duration_us":4000000}]');
    const result = compareTracks(expected, actual);
    expect(result.ok).toBe(false);
    expect(result.differences[0]).toBe("轨数 1 ≠ 期望 2");
  });

  it("条目数不符指到第几条轨", () => {
    const actual = parseTracksOutput(
      '[{"index":0,"type":"video","name":"a","segments":1,"duration_us":4000000},{"index":1,"type":"video","name":"b","segments":1,"duration_us":3000000}]',
    );
    expect(compareTracks(expected, actual).differences[0]).toBe("第 1 条轨条目 1 ≠ 期望 2");
  });

  it("读不到轨信息时判不失一致（不能当通过）", () => {
    const result = compareTracks(expected, null);
    expect(result.ok).toBe(false);
    expect(result.differences[0]).toContain("读不到");
  });
});

describe("缺轨与条目数不同要分开（§26.128）", () => {
  const expected = [
    { role: "main" as const, startMs: 0, durationMs: 4000, itemCount: 2 },
    { role: "template" as const, startMs: 0, durationMs: 4000, itemCount: 1 },
  ];

  it("轨数少于期望 → missingTracks 记缺口", () => {
    const result = compareTracks(expected, [
      { index: 0, type: "video", name: "主轨", segments: 2, durationUs: 4_000_000 },
    ]);
    expect(result.ok).toBe(false);
    expect(result.missingTracks).toBe(1);
    expect(result.differences[0]).toBe("轨数 1 ≠ 期望 2");
  });

  it("条目数不同但轨数对得上 → missingTracks 为 0", () => {
    const result = compareTracks(expected, [
      { index: 0, type: "video", name: "主轨", segments: 1, durationUs: 4_000_000 },
      { index: 1, type: "image", name: "模板", segments: 1, durationUs: 4_000_000 },
    ]);
    expect(result.missingTracks).toBe(0);
    expect(result.differences).toHaveLength(1);
  });
});

describe("同位置的轨角色（§26.129）", () => {
  const expected = [
    { role: "main" as const, startMs: 0, durationMs: 4000, itemCount: 2 },
    { role: "outro" as const, startMs: 4000, durationMs: 3000, itemCount: 1 },
    { role: "template" as const, startMs: 0, durationMs: 7000, itemCount: 1 },
  ];

  it("按适配器的轨名分工角色，读不出来返回 null 不猜", () => {
    expect(roleOfTrackName("MUXI 主视频轨 · A")).toBe("main");
    expect(roleOfTrackName("MUXI 片尾 · A")).toBe("outro");
    expect(roleOfTrackName("MUXI 模板 · A")).toBe("template");
    expect(roleOfTrackName("")).toBeNull();
  });

  it("片尾与模板互换位置（数量都对得上）也要报出来", () => {
    const result = compareTracks(expected, [
      { index: 0, type: "video", name: "MUXI 主视频轨 · A", segments: 2, durationUs: 4_000_000 },
      { index: 1, type: "image", name: "MUXI 模板 · A", segments: 1, durationUs: 7_000_000 },
      { index: 2, type: "video", name: "MUXI 片尾 · A", segments: 1, durationUs: 3_000_000 },
    ]);
    expect(result.ok).toBe(false);
    expect(result.missingTracks).toBe(0);
    expect(result.differences).toContain("第 2 条轨是模板，期望是片尾");
    expect(result.differences).toContain("第 3 条轨是片尾，期望是模板");
  });

  it("名字读不出来时只按数量比，不误报角色", () => {
    const result = compareTracks(expected, [
      { index: 0, type: "video", name: "", segments: 2, durationUs: 4_000_000 },
      { index: 1, type: "video", name: "", segments: 1, durationUs: 3_000_000 },
      { index: 2, type: "image", name: "", segments: 1, durationUs: 7_000_000 },
    ]);
    expect(result.ok).toBe(true);
    expect(result.differences).toEqual([]);
  });
});
