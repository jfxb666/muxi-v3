import { describe, expect, it } from "vitest";
import { captionDiff, captionDiffChanged, captionDiffNote } from "../src/renderer/src/lib/caption-diff";

const cap = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });

describe("改版后字幕变化（§26.48）", () => {
  it("坐标整体挪位但文本不变 → 只算挪位", () => {
    const diff = captionDiff([cap(40000, 46000, "第一句")], [cap(20000, 26000, "第一句")]);
    expect(diff).toMatchObject({ before: 1, after: 1, moved: 1, edited: 0, added: 0, removed: 0 });
    expect(captionDiffNote(diff)).toBe("字幕 1 → 1 条：1 条坐标跟着变了（烧录前确认一次）");
  });

  it("什么都没动 → 不提示", () => {
    const diff = captionDiff([cap(1000, 2000, "同一句")], [cap(1000, 2000, "同一句")]);
    expect(captionDiffChanged(diff)).toBe(false);
    expect(captionDiffNote(diff)).toBeNull();
  });

  it("文本改了算「改字」而不是「删一条加一条」", () => {
    const diff = captionDiff([cap(1000, 2000, "错误字")], [cap(1000, 2000, "正确字")]);
    expect(diff).toMatchObject({ moved: 0, edited: 1, added: 0, removed: 0 });
    expect(captionDiffNote(diff)).toContain("1 条文本不同");
  });

  it("一条改字 + 一条在位：改字优先配对，不算删一条加一条", () => {
    const diff = captionDiff(
      [cap(0, 1000, "甲"), cap(1000, 2000, "乙")],
      [cap(0, 1000, "甲"), cap(2000, 3000, "丙")],
    );
    // 乙→丙 视为「改字」：同一条字幕换了文字，比「删一条加一条」更接近事实
    expect(diff).toMatchObject({ before: 2, after: 2, moved: 0, edited: 1, added: 0, removed: 0 });
    expect(captionDiffNote(diff)).toContain("1 条文本不同");
  });

  it("重复文本按出现次数配对，不把两条同文并成一条", () => {
    const diff = captionDiff(
      [cap(0, 1000, "嗯"), cap(5000, 6000, "嗯")],
      [cap(0, 1000, "嗯"), cap(9000, 10000, "嗯")],
    );
    expect(diff).toMatchObject({ moved: 1, added: 0, removed: 0 });
  });

  it("从无到有 / 从有到无都算变化", () => {
    expect(captionDiffNote(captionDiff([], [cap(0, 500, "新字幕")]))).toBe(
      "字幕 0 → 1 条：多出 1 条（烧录前确认一次）",
    );
    expect(captionDiffNote(captionDiff([cap(0, 500, "旧字幕")], []))).toBe(
      "字幕 1 → 0 条：少了 1 条（烧录前确认一次）",
    );
    expect(captionDiffNote(captionDiff([], []))).toBeNull();
  });
});
