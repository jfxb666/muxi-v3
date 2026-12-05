import { describe, expect, it } from "vitest";
import { buildMp4Checks, type Mp4Facts } from "../src/main/services/delivery-qa";

/**
 * 静音段在成片里是否真的生效（§26.123）。
 *
 * 这是唯一能**从产物证明** audioMode 生效的地方：全段静音 → 没有音轨；
 * 混有配音 → 有音轨。ffprobe 没读到音轨信息时不出结论（不猜）。
 */
const BASE: Mp4Facts = {
  exists: true,
  sizeBytes: 1024,
  expectedDurationMs: 6000,
  actualDurationMs: 6000,
  rate: { fpsNum: 30, fpsDen: 1 },
  expectedSequence: ["a1", "a2"],
  actualSequence: ["a1", "a2"],
};

const audioCheck = (facts: Partial<Mp4Facts>) => buildMp4Checks({ ...BASE, ...facts }).find((item) => item.id === "mp4_audio_mute");

describe("静音段在成片里要真的生效", () => {
  it("全段静音且成片没有音轨 → pass", () => {
    const check = audioCheck({ audioPresent: false, muteSegments: 2, totalSegments: 2 });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("没有音轨");
  });

  it("全段静音但成片音轨有声 → fail（判据是音量，不是有没有音轨）", () => {
    const check = audioCheck({ audioPresent: true, maxVolumeDb: -12.4, muteSegments: 2, totalSegments: 2 });
    expect(check).toMatchObject({ status: "fail" });
    expect(check?.message).toContain("音轨有声");
    expect(check?.message).toContain("-12.4dB");
  });

  it("全段静音、音轨存在但无声 → pass：静音段是插 anullsrc 实现的（§26.130）", () => {
    const check = audioCheck({ audioPresent: true, maxVolumeDb: -91, muteSegments: 2, totalSegments: 2 });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("无声");
  });

  it("有音轨但没量到音量 → warn：「没核到」不能写成通过", () => {
    const check = audioCheck({ audioPresent: true, muteSegments: 2, totalSegments: 2 });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("没量到");
  });

  it("混有静音段且成片有音轨 → pass 并说明比例", () => {
    const check = audioCheck({ audioPresent: true, muteSegments: 1, totalSegments: 2 });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("1/2 段静音");
  });

  it("混有静音段却没有音轨 → warn（配音也没了）", () => {
    const check = audioCheck({ audioPresent: false, muteSegments: 1, totalSegments: 2 });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("完全没有音轨");
  });

  it("没有静音段时不出这条检查", () => {
    expect(audioCheck({ audioPresent: true, muteSegments: 0, totalSegments: 2 })).toBeUndefined();
  });

  it("没读到音轨信息时不出结论", () => {
    expect(audioCheck({ audioPresent: null, muteSegments: 2, totalSegments: 2 })).toBeUndefined();
    expect(audioCheck({ muteSegments: 2, totalSegments: 2 })).toBeUndefined();
  });
});

describe("片尾有声时全段静音不算没有音轨（§26.124）", () => {
  it("主轨全静音 + 视频片尾：声音来自片尾，说清楚而不是判失败", () => {
    const check = audioCheck({ audioPresent: true, muteSegments: 2, totalSegments: 2, outroHasAudio: true });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("声音来自片尾");
  });

  it("主轨全静音 + 图片片尾（已被跳过）：成片不该有音轨", () => {
    const check = audioCheck({ audioPresent: true, maxVolumeDb: -3, muteSegments: 2, totalSegments: 2, outroHasAudio: false });
    expect(check).toMatchObject({ status: "fail" });
  });
});
