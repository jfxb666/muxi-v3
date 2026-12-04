import { describe, expect, it } from "vitest";
import type { EditPlanDiffDto } from "../src/shared/schemas/delivery-ipc";
import { diffDurationText, diffEmptyNotice, diffRowLabel, diffRows, diffStructuralNotes, fieldText, segmentText } from "../src/renderer/src/lib/plan-diff-view";

function diffWith(overrides: Partial<EditPlanDiffDto>): EditPlanDiffDto {
  return {
    left: { planId: "plan_left", planVersion: 1, expectedDurationMs: 90000, specSha256: "a".repeat(64) },
    right: { planId: "plan_right", planVersion: 2, expectedDurationMs: 96000, specSha256: "b".repeat(64) },
    identicalContent: false,
    duration: { leftMs: 90000, rightMs: 96000, deltaMs: 6000 },
    segments: { added: [], removed: [], changed: [], reordered: false, unchanged: 0 },
    styleChanged: false,
    deliveryChanged: false,
    ...overrides,
  };
}

const ref = (index: number, assetId: string, srcInMs: number, srcOutMs: number, role = "body", audioMode = "source") => ({
  index,
  assetId,
  srcInMs,
  srcOutMs,
  role,
  audioMode,
});

describe("差异行的中文表述", () => {
  it("段引用写成素材·区间·角色·音轨，角色与音轨有中文就翻", () => {
    expect(segmentText(ref(0, "a1", 0, 4000, "hook", "mute"))).toBe("a1 · 0.0s–4.0s · 钩子 · 静音");
  });

  it("未知角色/音轨原样透出，不猜也不吞", () => {
    expect(segmentText(ref(0, "a1", 0, 1000, "bridge", "ducked"))).toContain("bridge");
    expect(segmentText(ref(0, "a1", 0, 1000, "bridge", "ducked"))).toContain("ducked");
  });

  it("已知字段翻成中文，未知字段保留下标原文", () => {
    expect(fieldText("srcInMs")).toBe("入点");
    expect(fieldText("audioMode")).toBe("音轨");
    expect(fieldText("somethingNew")).toBe("somethingNew");
  });
});

describe("差异行组装", () => {
  it("新增、删除、修改都出行，且按段号排序", () => {
    const diff = diffWith({
      segments: {
        added: [ref(2, "a3", 0, 3000)],
        removed: [ref(1, "a2", 0, 2000)],
        changed: [{ leftIndex: 0, rightIndex: 0, fields: ["srcOutMs", "audioMode"] }],
        reordered: false,
        unchanged: 0,
      },
    });
    const rows = diffRows(diff);
    expect(rows.map((row) => row.index)).toEqual([0, 1, 2]);
    expect(rows.map((row) => row.kind)).toEqual(["changed", "removed", "added"]);
    expect(rows[0]!.text).toBe("改了 出点、音轨");
    expect(rows[2]!.text).toContain("a3");
  });

  it("修改行没有字段名时给出段号，而不是空字符串", () => {
    const diff = diffWith({
      segments: { added: [], removed: [], changed: [{ leftIndex: 1, rightIndex: 1, fields: [] }], reordered: false, unchanged: 0 },
    });
    expect(diffRows(diff)[0]!.text).toBe("第 2 段内容变化");
  });

  it("段表没变时没有行", () => {
    expect(diffRows(diffWith({}))).toHaveLength(0);
  });

  it("三种变化各有中文标签", () => {
    expect(diffRowLabel("added")).toBe("新增");
    expect(diffRowLabel("removed")).toBe("删除");
    expect(diffRowLabel("changed")).toBe("修改");
  });
});

describe("结构性提示与空态", () => {
  it("顺序变化单独说明，不混进逐段行", () => {
    const diff = diffWith({ segments: { added: [], removed: [], changed: [], reordered: true, unchanged: 3 } });
    const notes = diffStructuralNotes(diff);
    expect(notes[0]).toContain("顺序变了");
    expect(notes[1]).toBe("3 段未变");
  });

  it("时长增减带符号与上下游时长", () => {
    expect(diffDurationText(diffWith({}))).toBe("时长 +6.0s（90.0s → 96.0s）");
    expect(
      diffDurationText(
        diffWith({ duration: { leftMs: 96000, rightMs: 90000, deltaMs: -6000 } }),
      ),
    ).toBe("时长 −6.0s（96.0s → 90.0s）");
    expect(
      diffDurationText(diffWith({ duration: { leftMs: 90000, rightMs: 90000, deltaMs: 0 } })),
    ).toBe("时长不变（90.0s）");
  });

  it("两版完全一致时明说一致，避免用户以为没跑", () => {
    const diff = diffWith({ identicalContent: true });
    expect(diffEmptyNotice(diff)).toContain("完全一致");
  });

  it("只有样式或交付参数不同时也给出说明", () => {
    const diff = diffWith({ styleChanged: true, deliveryChanged: true });
    expect(diffEmptyNotice(diff)).toContain("只有样式或交付参数不同");
  });

  it("有逐段行时不给空态文案", () => {
    const diff = diffWith({
      segments: { added: [ref(0, "a1", 0, 1000)], removed: [], changed: [], reordered: false, unchanged: 0 },
    });
    expect(diffEmptyNotice(diff)).toBeNull();
  });
});
