import { describe, expect, it } from "vitest";

import { deliveryEvidence } from "../src/renderer/src/lib/delivery-evidence";

/**
 * 证据 chip：只把「人真正要判断的三件事」放上去，并且**没有证据就说没有**。
 *
 * 这条容易做错的地方不是选哪些 check，而是「缺失时的表达」：如果某条证据不存在就
 * 不显示 chip，界面看起来和「全部通过」一模一样——用户会把沉默读成绿灯。
 */

const pass = (id: string, message = "ok") => ({ id, status: "pass", message });

describe("mp4 证据", () => {
  it("画面来源通过时给绿灯，并带上比对说明", () => {
    const chips = deliveryEvidence([pass("mp4_frame_source_match", "3 段的成片画面都能对回声明素材")], "mp4");
    expect(chips[0]).toMatchObject({ id: "frame-source", tone: "mint", label: "画面来源已核" });
    expect(chips[0].detail).toContain("对回");
  });

  it("画面来源对不上时给红灯，标签直接说结论", () => {
    const chips = deliveryEvidence(
      [{ id: "mp4_frame_source_match", status: "fail", message: "1 段的画面与声明素材对不上，最差第 2 段差 96" }],
      "mp4",
    );
    expect(chips[0]).toMatchObject({ id: "frame-source", tone: "danger", label: "画面来源不符" });
  });

  it("没有这条证据时必须显式说「未核」，不能静默", () => {
    const chips = deliveryEvidence([pass("mp4_file_exists")], "mp4");
    expect(chips[0]).toMatchObject({ id: "frame-source", tone: "neutral", label: "画面来源未核" });
    expect(chips[0].detail).toContain("没有做逐段比对");
  });

  it("段序 check 是 pass 时不出 chip（回显不是证据，pass 也不值得夸）", () => {
    const chips = deliveryEvidence([pass("mp4_segment_sequence"), pass("mp4_frame_source_match")], "mp4");
    expect(chips.map((chip) => chip.id)).toEqual(["frame-source"]);
  });

  it("画面来源是 warn 时标签要说「部分核到」，不能只说「已核」", () => {
    const chips = deliveryEvidence(
      [{ id: "mp4_frame_source_match", status: "warn", message: "核了 2/3 段：核到的都对得上，另有 1 段没核到" }],
      "mp4",
    );
    expect(chips[0]).toMatchObject({ id: "frame-source", tone: "warning", label: "画面来源部分核到" });
    expect(chips[0].detail).toContain("核了 2/3 段");
  });

  it("段序为 warn 时给出「未验证」提示", () => {
    const chips = deliveryEvidence(
      [pass("mp4_frame_source_match"), { id: "mp4_segment_sequence", status: "warn", message: "回显" }],
      "mp4",
    );
    expect(chips[1]).toMatchObject({ id: "sequence", tone: "warning", label: "段序未验证" });
  });
});

describe("剪映证据", () => {
  it("侧车与 lint 都通过时给两条绿灯", () => {
    const chips = deliveryEvidence([pass("draft_sidecar_present"), pass("draft_lint")], "jianying");
    expect(chips.map((chip) => chip.tone)).toEqual(["mint", "mint"]);
  });

  it("草稿没跑 lint 时明确说「未跑 lint」", () => {
    const chips = deliveryEvidence([pass("draft_sidecar_present")], "jianying");
    expect(chips[1]).toMatchObject({ id: "lint", tone: "neutral", label: "未跑 lint" });
  });

  it("两侧一致性只在真有这条证据时出现", () => {
    const without = deliveryEvidence([pass("draft_sidecar_present")], "jianying");
    expect(without.some((chip) => chip.id === "parity")).toBe(false);
    const withParity = deliveryEvidence([pass("delivery_parity_duration", "两侧 6000ms")], "jianying");
    expect(withParity.find((chip) => chip.id === "parity")?.tone).toBe("mint");
  });
});

describe("A 类差异提示在卡片上可见（§26.120）", () => {
  const warn = (id: string, message: string, level = "A") => ({ id, status: "warn", message, level });

  it("静音/字幕这类 warn 出一条汇总 chip", () => {
    const chips = deliveryEvidence(
      [pass("draft_sidecar_present"), pass("draft_lint"), warn("draft_audio_mute", "方案里有 2 段标成静音"), warn("draft_captions", "方案选了烧录字幕")],
      "jianying",
    );
    const notes = chips.find((chip) => chip.id === "notes");
    expect(notes).toMatchObject({ label: "2 条交付差异", tone: "warning" });
    expect(notes?.detail).toContain("方案里有 2 段标成静音");
  });

  it("没有 A 类 warn 时不出这条 chip", () => {
    const chips = deliveryEvidence([pass("draft_sidecar_present"), pass("draft_lint")], "jianying");
    expect(chips.some((chip) => chip.id === "notes")).toBe(false);
  });

  it("B 类 warn（如侧车未记录时长）不算交付差异", () => {
    const chips = deliveryEvidence([warn("draft_duration", "侧车未记录时长", "B")], "jianying");
    expect(chips.some((chip) => chip.id === "notes")).toBe(false);
  });
});

describe("MP4 侧的 A 类差异也可见（§26.121）", () => {
  it("片尾是图片只能跳过时报一条差异", () => {
    const chips = deliveryEvidence(
      [pass("mp4_frame_source_match"), { id: "mp4_outro_skipped", status: "warn", message: "方案带图片片尾，MP4 只渲染了主轨", level: "A" }],
      "mp4",
    );
    const notes = chips.find((chip) => chip.id === "notes");
    expect(notes).toMatchObject({ label: "1 条交付差异", tone: "warning" });
    expect(notes?.detail).toContain("只渲染了主轨");
  });

  it("模板不进 MP4 也要说", () => {
    const chips = deliveryEvidence(
      [{ id: "mp4_template_absent", status: "warn", message: "方案带模板轨，MP4 不含模板", level: "A" }],
      "mp4",
    );
    expect(chips.find((chip) => chip.id === "notes")?.label).toBe("1 条交付差异");
  });

  it("MP4 侧没有 A 类 warn 时不出", () => {
    const chips = deliveryEvidence([pass("mp4_frame_source_match")], "mp4");
    expect(chips.some((chip) => chip.id === "notes")).toBe(false);
  });
});
