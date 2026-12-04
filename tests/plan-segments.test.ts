import { describe, expect, it } from "vitest";
import type { EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import { captionNote, assetLabelFromPath, segmentRows, segmentSummary } from "../src/renderer/src/lib/plan-segments";

function plan(spec: Record<string, unknown>): EditPlanViewDto {
  return {
    id: "plan_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    projectId: "11111111-1111-4111-8111-111111111111",
    batchId: null,
    variantId: null,
    schemaVersion: 1,
    planVersion: 1,
    specSha256: "a".repeat(64),
    expectedDurationMs: 90000,
    status: "validated",
    envelope: {},
    spec,
    checks: [],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lockedAt: null,
    supersedesPlanId: null,
  isHead: true,
  };
}

const SOURCES = [
  { assetId: "a1", relPath: "media/cam-a.mp4" },
  { assetId: "a2", relPath: "media/b/cam-b.mp4" },
];

describe("assetLabelFromPath", () => {
  it("正反斜杠都只取文件名", () => {
    expect(assetLabelFromPath("media/a.mp4")).toBe("a.mp4");
    expect(assetLabelFromPath("media\\sub\\b.mp4")).toBe("b.mp4");
    expect(assetLabelFromPath("plain.mp4")).toBe("plain.mp4");
  });
});

describe("segmentRows", () => {
  it("按 index 排序，并把素材路径翻译成文件名", () => {
    const table = segmentRows(
      plan({
        sources: SOURCES,
        segments: [
          { index: 1, role: "body", assetId: "a2", srcInMs: 5000, srcOutMs: 20000, continuity: "hard_cut", audioMode: "mute" },
          { index: 0, role: "hook", assetId: "a1", srcInMs: 0, srcOutMs: 8000, continuity: "hard_cut", audioMode: "source" },
        ],
      }),
    );
    expect(table.rows.map((row) => row.index)).toEqual([0, 1]);
    expect(table.rows[0]).toMatchObject({ assetLabel: "cam-a.mp4", durationMs: 8000, missingSource: false });
    expect(table.rows[1]).toMatchObject({ assetLabel: "cam-b.mp4", audioMode: "mute", missingSource: false });
    expect(table.unparsed).toBe(0);
  });

  it("引用不到的素材仍出行，但标记 missingSource 并用 id 前缀兜底", () => {
    const table = segmentRows(
      plan({ sources: [], segments: [{ index: 0, assetId: "ghost-asset-id", srcInMs: 0, srcOutMs: 1000 }] }),
    );
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toMatchObject({ assetLabel: "ghost-asset-…", missingSource: true });
  });

  it("区间非法或字段缺失的段落计数为 unparsed，而不是静默消失", () => {
    const table = segmentRows(
      plan({
        sources: SOURCES,
        segments: [
          { index: 0, assetId: "a1", srcInMs: 0, srcOutMs: 1000 },
          { index: 1, assetId: "a1", srcInMs: 2000, srcOutMs: 2000 },
          { index: 2, assetId: "a1", srcInMs: 0 },
          null,
          "not-a-segment",
        ],
      }),
    );
    expect(table.rows).toHaveLength(1);
    expect(table.unparsed).toBe(4);
  });

  it("缺省字段给保守默认值：body / hard_cut / source", () => {
    const table = segmentRows(
      plan({ sources: SOURCES, segments: [{ index: 0, assetId: "a1", srcInMs: 0, srcOutMs: 500 }] }),
    );
    expect(table.rows[0]).toMatchObject({ role: "body", continuity: "hard_cut", audioMode: "source" });
  });

  it("spec 为空或不是对象时给空表，不抛错", () => {
    expect(segmentRows(plan({}))).toEqual({ rows: [], unparsed: 0 });
    expect(segmentRows(plan({ sources: "oops", segments: 42 }))).toEqual({ rows: [], unparsed: 0 });
  });
});

describe("segmentSummary", () => {
  it("没有片段返回 null，而不是「0 段」", () => {
    expect(segmentSummary({ rows: [], unparsed: 0 })).toBeNull();
  });

  it("给出段数、总秒数、硬切与静音统计", () => {
    const table = segmentRows(
      plan({
        sources: SOURCES,
        segments: [
          { index: 0, assetId: "a1", srcInMs: 0, srcOutMs: 30000, continuity: "hard_cut", audioMode: "source" },
          { index: 1, assetId: "a1", srcInMs: 30000, srcOutMs: 60000, continuity: "continuous", audioMode: "source" },
          { index: 2, assetId: "a2", srcInMs: 0, srcOutMs: 15000, continuity: "hard_cut", audioMode: "mute" },
        ],
      }),
    );
    expect(segmentSummary(table)).toBe("3 段 · 共 75.0 秒 · 2 处硬切 · 1 段静音");
  });

  it("全部保留原声时明确说出来，并带上无法解析的段数", () => {
    const summary = segmentSummary({
      rows: [{ index: 0, role: "hook", assetLabel: "a.mp4", srcInMs: 0, srcOutMs: 2000, durationMs: 2000, continuity: "hard_cut", audioMode: "source", missingSource: false }],
      unparsed: 2,
    });
    expect(summary).toBe("1 段 · 共 2.0 秒 · 1 处硬切 · 全部保留原声 · 2 段无法解析");
  });
});

describe("captionNote：字幕要说是哪种", () => {
  const withCaptions = (captions: unknown) =>
    ({ spec: { sources: [], segments: [], captions } }) as unknown as Parameters<typeof captionNote>[0];

  it("校对用字幕明确说「不烧录」，避免误以为成片里有字幕", () => {
    const note = captionNote(
      withCaptions({ mode: "oversight_only", source: "ocr", segments: [{ startMs: 0, endMs: 1, text: "a" }] }),
    );
    expect(note).toBe("1 条字幕（校对用，不烧录 · 来自对白转写）");
  });

  it("烧录字幕与手工来源分别说清", () => {
    const note = captionNote(
      withCaptions({ mode: "burned_in", source: "manual", segments: [{}, {}] }),
    );
    expect(note).toBe("2 条字幕（烧录进画面 · 手工填写）");
  });

  it("没有字幕、或 captions 形状不认识时返回 null（不写「0 条字幕」）", () => {
    expect(captionNote(withCaptions({ mode: "none", source: "manual", segments: [] }))).toBeNull();
    expect(captionNote(withCaptions(null))).toBeNull();
    expect(captionNote(withCaptions("broken"))).toBeNull();
  });
});
