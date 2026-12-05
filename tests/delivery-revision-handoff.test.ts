import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { revisionCanDeliver, revisionHandoffText } from "../src/renderer/src/lib/delivery-revision-handoff";

describe("改版后的下一步（§26.27）", () => {
  it("校验通过或已锁定时，明确说「用这一版交付」并指出旧版本的下场", () => {
    for (const status of ["validated", "locked"] as const) {
      const text = revisionHandoffText({ planId: "p", planVersion: 3, status });
      expect(text).toContain("已保存 v3");
      expect(text).toContain("旧版本会在交付时被标记为已取代");
      expect(revisionCanDeliver({ planId: "p", planVersion: 3, status })).toBe(true);
    }
  });

  it("校验没通过时不给交付按钮，而是把用户推回编辑", () => {
    const handoff = { planId: "p", planVersion: 4, status: "rejected" as const };
    expect(revisionHandoffText(handoff)).toContain("校验没通过");
    expect(revisionCanDeliver(handoff)).toBe(false);
  });

  it("其它状态（草稿/已取代）也给提示，但不给交付按钮", () => {
    for (const status of ["draft", "superseded"] as const) {
      const handoff = { planId: "p", planVersion: 5, status };
      expect(revisionHandoffText(handoff)).toContain("已保存 v5");
      expect(revisionCanDeliver(handoff)).toBe(false);
    }
  });

  it("没有改版时不说话", () => {
    expect(revisionHandoffText(null)).toBeNull();
    expect(revisionCanDeliver(null)).toBe(false);
  });

  it("面板交付的是「这一版」的 id，而不是跟着当前选中项走（避免异步选中造成的错版）", () => {
    const source = readFileSync(join(process.cwd(), "src/renderer/src/components/DualDeliveryPanel.tsx"), "utf8");
    expect(source).toContain('data-testid="deliver-revision"');
    expect(source).toContain('startDeliveryFlow("ensure", false, revisionHandoff.planId)');
    expect(source).toContain("revisionHandoff.planId === selectedPlanId");
  });
});
