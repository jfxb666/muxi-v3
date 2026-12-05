import { describe, expect, it } from "vitest";
import { buildJianyingChecks, type JianyingFacts } from "../src/main/services/delivery-qa";

const base: JianyingFacts = {
  draftPathExists: true,
  sidecarPresent: true,
  sidecarStatus: "ready",
  expectedTimelineCount: 1,
  actualTimelineCount: 1,
  expectedDurationMs: 7000,
  actualDurationUs: 7000000,
  lintExitCode: 0,
  capcutCliVersion: "0.36.0",
  draftName: "MUXI-p1-run-abcdef12",
  expectedTracks: [
    { role: "main", startMs: 0, durationMs: 4000, itemCount: 2 },
    { role: "outro", startMs: 4000, durationMs: 3000, itemCount: 1 },
  ],
  actualTracks: [
    { index: 0, type: "video", name: "MUXI 主视频轨 · A", segments: 2, durationUs: 4000000 },
    { index: 1, type: "video", name: "MUXI 片尾 · A", segments: 1, durationUs: 3000000 },
  ],
};

const trackCheck = (facts: JianyingFacts) => buildJianyingChecks(facts).find((check) => check.id === "draft_tracks");

describe("轨结构的实测检查（§26.60）", () => {
  it("实测与期望一致给 pass", () => {
    expect(trackCheck(base)).toMatchObject({ status: "pass" });
    expect(trackCheck(base)?.message).toContain("轨 2 条");
  });

  it("条目数不符给 warn 并指出第几条轨", () => {
    const facts = { ...base, actualTracks: [{ ...base.actualTracks![0], segments: 1 }, base.actualTracks![1]] };
    expect(trackCheck(facts)).toMatchObject({ status: "warn" });
    expect(trackCheck(facts)?.message).toContain("第 1 条轨");
  });

  it("读不到轨信息给 warn 而不是 pass：没核到不能说一致", () => {
    const check = trackCheck({ ...base, actualTracks: null });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("读不到");
  });

  // 缺一条轨＝片尾或模板没进草稿：交付内容少了，判 fail 不放 warn（§26.128）。
  it("整条轨缺失判 fail，条目数不同仍只 warn", () => {
    const missing = trackCheck({
      ...base,
      expectedTracks: [...base.expectedTracks!, { role: "template", startMs: 0, durationMs: 4000, itemCount: 1 }],
    });
    expect(missing).toMatchObject({ status: "fail" });
    expect(missing?.message).toContain("少了 1 条轨");

    const shifted = trackCheck({
      ...base,
      actualTracks: [base.actualTracks![0], { ...base.actualTracks![1], segments: 2 }],
    });
    expect(shifted).toMatchObject({ status: "warn" });
  });

  it("没有期望轨时不出这条检查（旧计划/无覆盖层时不硬造结论）", () => {
    expect(trackCheck({ ...base, expectedTracks: undefined })).toBeUndefined();
  });
});

describe("静音段在两条交付上的差异（§26.87 / §26.132）", () => {
  const muteCheck = (facts: JianyingFacts) =>
    buildJianyingChecks(facts).find((check) => check.id === "draft_audio_mute");

  it("回读不到草稿音量时如实说「没核到」，不写成通过", () => {
    const check = muteCheck({ ...base, muteSegments: 2 });
    expect(check).toMatchObject({ status: "warn", level: "A" });
    expect(check?.message).toContain("2 段");
    expect(check?.message).toContain("没能从草稿回读校验");
    expect(check?.evidence).toEqual({ muteSegments: 2, verified: false });
  });

  it("回读到主轨音量全为 0 时给 pass（这才是证据）", () => {
    const check = muteCheck({ ...base, muteSegments: 2, totalSegments: 2, muteVolumes: [0, 0] });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("音量全为 0");
  });

  it("有音量但没拿到方案段数时不给通过：比较对象缺一边，就等于没核对", () => {
    const check = muteCheck({ ...base, muteSegments: 2, muteVolumes: [0, 0] });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("没拿到方案段数");
  });
  it("回读到还有音量时判 fail：写入没生效是缺陷，不是提示", () => {
    const check = muteCheck({ ...base, muteSegments: 2, totalSegments: 2, muteVolumes: [0, 0.8] });
    expect(check).toMatchObject({ status: "fail" });
    expect(check?.message).toContain("1/2 段有音量");
  });

  it("草稿分段数与方案对不上时不猜对应关系，只报「没核到」", () => {
    const check = muteCheck({ ...base, muteSegments: 2, totalSegments: 3, muteVolumes: [0, 0] });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("对不上");
  });

  it("没有静音段时不出现这条检查", () => {
    expect(muteCheck(base)).toBeUndefined();
    expect(muteCheck({ ...base, muteSegments: 0 })).toBeUndefined();
  });
});

describe("字幕在两条交付上的差异（§26.119）", () => {
  const captionCheck = (facts: JianyingFacts) =>
    buildJianyingChecks(facts).find((check) => check.id === "draft_captions");

  it("烧录字幕：MP4 有、草稿没有，要说清导入后要补", () => {
    const check = captionCheck({ ...base, captionsMode: "burned_in", captionSegments: 12 });
    expect(check).toMatchObject({ status: "warn", level: "A" });
    expect(check?.message).toContain("12 条");
    expect(check?.message).toContain("剪映草稿没有字幕轨");
    expect(check?.evidence).toEqual({ mode: "burned_in", captions: 12 });
  });

  it("只作校对：两条交付都不带字幕", () => {
    const check = captionCheck({ ...base, captionsMode: "oversight_only", captionSegments: 5 });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("两条交付都不带字幕");
  });

  it("没有字幕时不出这条检查", () => {
    expect(captionCheck({ ...base, captionsMode: "none" })).toBeUndefined();
    expect(captionCheck(base)).toBeUndefined();
  });
});
