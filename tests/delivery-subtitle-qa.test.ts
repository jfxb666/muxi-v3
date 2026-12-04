import { describe, expect, it } from "vitest";
import { buildMp4Checks, type Mp4Facts } from "../src/main/services/delivery-qa";

const base: Mp4Facts = {
  exists: true,
  sizeBytes: 1024,
  expectedDurationMs: 6_000,
  actualDurationMs: 6_000,
  rate: { fpsNum: 25, fpsDen: 1 },
  expectedSequence: ["a1", "a2", "a3"],
  actualSequence: ["a1", "a2", "a3"],
  outputOnDisk: true,
  sequenceVerified: true,
};

function check(facts: Mp4Facts, id: string) {
  return buildMp4Checks(facts).find((item) => item.id === id);
}

describe("mp4_subtitles_burned", () => {
  it("声明烧录且烧了、旁挂 SRT 在 → pass", () => {
    const found = check(
      { ...base, captionsRequested: true, subtitlesBurned: true, srtPath: "C:/tmp/cep.srt" },
      "mp4_subtitles_burned",
    );
    expect(found?.status).toBe("pass");
  });

  it("烧了但没有旁挂 SRT → warn（能看画面，没法复核文案）", () => {
    const found = check(
      { ...base, captionsRequested: true, subtitlesBurned: true, srtPath: null },
      "mp4_subtitles_burned",
    );
    expect(found?.status).toBe("warn");
    expect(found?.message).toContain("无法复核");
  });

  it("声明 burned_in 但产物没烧 → fail（接口承诺没兑现）", () => {
    const found = check({ ...base, captionsRequested: true, subtitlesBurned: false }, "mp4_subtitles_burned");
    expect(found?.status).toBe("fail");
  });

  it("没声明烧录时不产生这条检查（校对用字幕不该被当成缺陷）", () => {
    expect(check({ ...base, captionsRequested: false }, "mp4_subtitles_burned")).toBeUndefined();
  });
});
