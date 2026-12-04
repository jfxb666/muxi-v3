import { describe, expect, it } from "vitest";
import {
  captionSummary,
  captionsForPlan,
  captionsOutsideWindow,
  overlappingCaptions,
  type TranscriptLine,
} from "../src/main/edit-plan/captions";

const line = (startMs: number, endMs: number, text: string): TranscriptLine => ({ startMs, endMs, text });

describe("captionsForPlan", () => {
  it("把素材绝对时间的转写平移到时间线坐标", () => {
    const captions = captionsForPlan({
      segments: [
        { assetId: "a1", srcInMs: 10_000, srcOutMs: 14_000 },
        { assetId: "a1", srcInMs: 20_000, srcOutMs: 23_000 },
      ],
      transcriptsByAsset: {
        a1: [line(11_000, 12_000, "第一句"), line(20_500, 21_500, "第二句")],
      },
    });

    // 第二段从时间线 4000ms 起，素材 20500ms 对应 4500ms
    expect(captions).toEqual([
      { startMs: 1000, endMs: 2000, text: "第一句" },
      { startMs: 4500, endMs: 5500, text: "第二句" },
    ]);
  });

  it("裁剪跨越片段边界的转写，不让它把时间线撑开", () => {
    const captions = captionsForPlan({
      segments: [{ assetId: "a1", srcInMs: 5_000, srcOutMs: 8_000 }],
      transcriptsByAsset: { a1: [line(3_000, 6_000, "前半句"), line(7_500, 9_000, "后半句")] },
    });

    expect(captions).toEqual([
      { startMs: 0, endMs: 1000, text: "前半句" },
      { startMs: 2500, endMs: 3000, text: "后半句" },
    ]);
  });

  it("丢掉完全落在片段之外的转写", () => {
    const captions = captionsForPlan({
      segments: [{ assetId: "a1", srcInMs: 5_000, srcOutMs: 8_000 }],
      transcriptsByAsset: { a1: [line(1_000, 2_000, "没用到"), line(9_000, 9_500, "也没用到")] },
    });
    expect(captions).toEqual([]);
  });

  it("空白文案不产生字幕", () => {
    const captions = captionsForPlan({
      segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 5_000 }],
      transcriptsByAsset: { a1: [line(0, 1_000, "   "), line(1_000, 2_000, "")] },
    });
    expect(captions).toEqual([]);
  });

  it("没有转写证据时返回空数组而不是抛错", () => {
    const captions = captionsForPlan({
      segments: [{ assetId: "missing", srcInMs: 0, srcOutMs: 5_000 }],
      transcriptsByAsset: {},
    });
    expect(captions).toEqual([]);
  });

  it("按时间线顺序返回（多段素材交错）", () => {
    const captions = captionsForPlan({
      segments: [
        { assetId: "a2", srcInMs: 0, srcOutMs: 2_000 },
        { assetId: "a1", srcInMs: 0, srcOutMs: 2_000 },
      ],
      transcriptsByAsset: {
        a2: [line(500, 1_000, "B 段")],
        a1: [line(300, 900, "A 段")],
      },
    });
    expect(captions.map((caption) => caption.text)).toEqual(["B 段", "A 段"]);
    expect(captions.map((caption) => caption.startMs)).toEqual([500, 2300]);
  });
});

describe("captionSummary", () => {
  it("没有字幕时三个字段都为空", () => {
    expect(captionSummary([])).toEqual({ count: 0, firstMs: null, lastMs: null });
  });

  it("统计条数与首尾时间", () => {
    const summary = captionSummary([
      { startMs: 500, endMs: 1_200, text: "a" },
      { startMs: 2_000, endMs: 3_400, text: "b" },
    ]);
    expect(summary).toEqual({ count: 2, firstMs: 500, lastMs: 3_400 });
  });
});

describe("captionsOutsideWindow / overlappingCaptions", () => {
  it("越界字幕被单独列出（提示映射错误，而不是素材问题）", () => {
    const outside = captionsOutsideWindow(
      [
        { startMs: 0, endMs: 1_000, text: "ok" },
        { startMs: 8_000, endMs: 9_500, text: "越界" },
      ],
      9_000,
    );
    expect(outside.map((caption) => caption.text)).toEqual(["越界"]);
  });

  it("相邻重叠能指出具体两条", () => {
    const pairs = overlappingCaptions([
      { startMs: 0, endMs: 2_000, text: "a" },
      { startMs: 1_500, endMs: 3_000, text: "b" },
      { startMs: 4_000, endMs: 5_000, text: "c" },
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0][1].text).toBe("b");
  });
});
