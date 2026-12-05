import { describe, expect, it } from "vitest";
import { compareTracks, parseTracksOutput } from "../src/main/edit-plan/draft-tracks";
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
