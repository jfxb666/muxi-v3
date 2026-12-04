import { describe, expect, it } from "vitest";
import {
  burnDecision,
  escapeFilterPath,
  formatSrtTime,
  srtPathFor,
  toSrt,
} from "../src/main/edit-plan/subtitles";

describe("formatSrtTime", () => {
  it("补零到 HH:MM:SS,mmm", () => {
    expect(formatSrtTime(0)).toBe("00:00:00,000");
    expect(formatSrtTime(1_234)).toBe("00:00:01,234");
    expect(formatSrtTime(3_661_007)).toBe("01:01:01,007");
  });

  it("负数夹到 0（时间线不会出现负时间，出现了也不该写出非法 SRT）", () => {
    expect(formatSrtTime(-500)).toBe("00:00:00,000");
  });
});

describe("toSrt", () => {
  it("按序编号，块之间空行", () => {
    const srt = toSrt([
      { startMs: 1_000, endMs: 2_000, text: "第一句" },
      { startMs: 2_500, endMs: 3_000, text: "第二句" },
    ]);
    expect(srt).toBe("1\n00:00:01,000 --> 00:00:02,000\n第一句\n\n2\n00:00:02,500 --> 00:00:03,000\n第二句\n");
  });

  it("换行压成空格（否则会打断 SRT 结构）", () => {
    const srt = toSrt([{ startMs: 0, endMs: 1_000, text: "上半句\n下半句" }]);
    expect(srt).toContain("上半句 下半句");
    expect(srt.split("\n").filter(Boolean)).toHaveLength(3);
  });

  it("空白与零长度被跳过，编号仍然连续", () => {
    const srt = toSrt([
      { startMs: 0, endMs: 1_000, text: "   " },
      { startMs: 1_000, endMs: 1_000, text: "零长度" },
      { startMs: 2_000, endMs: 3_000, text: "留下" },
    ]);
    expect(srt).toBe("1\n00:00:02,000 --> 00:00:03,000\n留下\n");
  });

  it("没有字幕时返回空串，而不是一个文件头", () => {
    expect(toSrt([])).toBe("");
  });
});

describe("burnDecision", () => {
  it("burned_in 且有字幕才烧", () => {
    expect(burnDecision({ mode: "burned_in", captionCount: 3 })).toEqual({ burn: true, reason: "burned_in" });
  });

  it("校对用字幕不烧（不声明的动作不会发生）", () => {
    expect(burnDecision({ mode: "oversight_only", captionCount: 3 })).toEqual({ burn: false, reason: "not_requested" });
  });

  it("没有字幕时不烧，哪怕声明了 burned_in", () => {
    expect(burnDecision({ mode: "burned_in", captionCount: 0 })).toEqual({ burn: false, reason: "no_captions" });
  });
});

describe("srtPathFor / escapeFilterPath", () => {
  it("旁挂 SRT 与成片同主名", () => {
    expect(srtPathFor("C:/tmp/renders/cep-abc.mp4")).toBe("C:/tmp/renders/cep-abc.srt");
  });

  it("filtergraph 路径转义：正斜杠 + 冒号与单引号", () => {
    expect(escapeFilterPath("C:\\tmp\\a b\\cep.srt")).toBe("'C\\:/tmp/a b/cep.srt'");
  });
});
