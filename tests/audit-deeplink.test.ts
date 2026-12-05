import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { exportRoute, readDeliveryEntry } from "../src/renderer/src/lib/delivery-deep-link";

describe("自检直达（§26.52）", () => {
  it("exportRoute 带上 audit=1，readDeliveryEntry 读回来仍是 true", () => {
    const route = exportRoute("p1", { audit: true });
    expect(route).toBe("/project/p1/export?audit=1");
    const params = new URLSearchParams(route.split("?")[1]);
    expect(readDeliveryEntry(params).audit).toBe(true);
  });

  it("没要求自检时不带参数，默认 false", () => {
    const route = exportRoute("p1", { planId: "plan_1" });
    expect(route).toBe("/project/p1/export?plan=plan_1");
    expect(readDeliveryEntry(new URLSearchParams(route.split("?")[1])).audit).toBe(false);
  });

  it("plan 与 audit 可同时出现，plan 仍优先于 variant", () => {
    const route = exportRoute("p1", { planId: "plan_1", variantId: "v9", audit: true });
    const entry = readDeliveryEntry(new URLSearchParams(route.split("?")[1]));
    expect(entry.planId).toBe("plan_1");
    expect(entry.audit).toBe(true);
    expect(route).not.toContain("variant=");
  });

  it("面板只在首次落地跑一次自检，刷新不重复跑", () => {
    const panel = readFileSync("src/renderer/src/components/DualDeliveryPanel.tsx", "utf8");
    expect(panel).toContain("if (!initialAudit || initialAuditRun.current) return;");
  });

  it("概览卡的「去自检」指向导出页并带 audit=1", () => {
    const card = readFileSync("src/renderer/src/components/ProjectDeliverySummaryCard.tsx", "utf8");
    expect(card).toContain('data-testid="project-delivery-audit"');
    expect(card).toContain("/export?audit=1");
  });
});
