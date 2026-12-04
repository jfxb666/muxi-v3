import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EditPlanDiffDto, PreflightResultDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryPreflightPanel } from "../src/renderer/src/components/DeliveryPreflightPanel";
import { PlanDiffPanel } from "../src/renderer/src/components/PlanDiffPanel";

type Check = PreflightResultDto["checks"][number];

const NOW = Date.parse("2026-12-04T10:00:00.000Z");

function preflight(checks: Check[], overrides: Partial<PreflightResultDto> = {}): PreflightResultDto {
  return {
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    targets: ["mp4", "jianying"],
    specSha256: "a".repeat(64),
    ready: !checks.some((check) => check.status === "fail"),
    estimatedBytes: 1024,
    checks,
    checkedAt: new Date(NOW - 30_000).toISOString(),
    ...overrides,
  } as PreflightResultDto;
}

const clean: Check[] = [
  { id: "plan_state", label: "计划可用", status: "pass", message: "计划已校验" },
  { id: "sources_present", label: "素材可读", status: "pass", message: "3 个素材都可读" },
];
const warned: Check[] = [
  ...clean,
  { id: "disk_space", label: "磁盘余量", status: "warn", message: "只够 1.2 倍预估" },
];
const failing: Check[] = [
  { id: "plan_state", label: "计划可用", status: "pass", message: "ok" },
  { id: "sources_present", label: "素材可读", status: "fail", message: "a3.mp4 不在了" },
  { id: "disk_space", label: "磁盘余量", status: "warn", message: "只够 1.2 倍预估" },
];

function renderPreflight(result: PreflightResultDto, nowMs = NOW): string {
  return renderToStaticMarkup(h(DeliveryPreflightPanel, { preflight: result, nowMs }));
}

describe("预检面板：默认视图只放问题", () => {
  it("全部通过时不铺检查项，只给结论与展开入口", () => {
    const html = renderPreflight(preflight(clean, { ready: true }));
    expect(html).toContain("全部通过");
    expect(html).not.toContain("计划已校验");
    expect(html).toContain("看全部 2 项");
  });

  it("有失败时结论变红并列出失败与提醒，通过项不出现", () => {
    const html = renderPreflight(preflight(failing, { ready: false }));
    expect(html).toContain("项失败");
    expect(html).toContain("a3.mp4 不在了");
    expect(html).toContain("只够 1.2 倍预估");
    expect(html).toContain("看全部 3 项");
  });

  it("只有提醒没有失败时，结论是「确认后可开始」", () => {
    expect(renderPreflight(preflight(warned, { ready: true }))).toContain("确认后可开始");
  });
});

describe("预检面板：时效", () => {
  it("刚跑过的结论标注「刚才」", () => {
    // 5 秒前：分钟数取整后为 0，显示「刚才」；30 秒会被四舍五入成 1 分钟（既有行为）。
    const fresh = preflight(clean, { checkedAt: new Date(NOW - 5_000).toISOString() });
    expect(renderPreflight(fresh)).toContain("结论来自刚才");
  });

  it("超过阈值后给出重跑建议，而不是让旧结论冒充现状", () => {
    const stale = preflight(clean, { checkedAt: new Date(NOW - 20 * 60_000).toISOString() });
    const html = renderPreflight(stale);
    expect(html).toContain("建议重跑");
  });
});

describe("预检面板：零检查", () => {
  it("没有检查项时明说而不是冒充通过", () => {
    const html = renderPreflight(preflight([], { ready: false }));
    expect(html).toContain("预检没有返回任何检查项");
  });
});

const diff: EditPlanDiffDto = {
  left: { planId: "plan_left", planVersion: 1, expectedDurationMs: 90000, specSha256: "a".repeat(64) },
  right: { planId: "plan_right", planVersion: 2, expectedDurationMs: 96000, specSha256: "b".repeat(64) },
  identicalContent: false,
  duration: { leftMs: 90000, rightMs: 96000, deltaMs: 6000 },
  segments: {
    added: [{ index: 2, assetId: "a3", srcInMs: 0, srcOutMs: 6000, role: "ending", audioMode: "source" }],
    removed: [],
    changed: [{ leftIndex: 0, rightIndex: 0, fields: ["srcOutMs"] }],
    reordered: false,
    unchanged: 1,
  },
  styleChanged: false,
  deliveryChanged: false,
};

function renderDiff(value: EditPlanDiffDto): string {
  return renderToStaticMarkup(h(PlanDiffPanel, { diff: value }));
}

describe("差异面板：结论常显、明细收起", () => {
  it("结论行同时给出加减改与时长变化", () => {
    const html = renderDiff(diff);
    expect(html).toContain("v1 → v2");
    expect(html).toContain("+1 段");
    expect(html).toContain("改 1 段");
    expect(html).toContain("时长 +6.0s");
  });

  it("逐段明细默认不展开，只给入口与条数", () => {
    const html = renderDiff(diff);
    expect(html).toContain("逐段差异（2）");
    expect(html).not.toContain("#3 新增");
    expect(html).not.toContain("改了 出点");
  });

  it("未变的段数单独说明，不混进逐段行", () => {
    expect(renderDiff(diff)).toContain("1 段未变");
  });

  it("两版完全一致时明说一致，避免用户以为没跑", () => {
    const same = { ...diff, identicalContent: true, duration: { leftMs: 90000, rightMs: 90000, deltaMs: 0 }, segments: { ...diff.segments, added: [], changed: [], unchanged: 3 } };
    const html = renderDiff(same);
    expect(html).toContain("完全一致");
    expect(html).toContain("时长不变");
    expect(html).not.toContain("逐段差异");
  });

  it("样式或交付参数不同时给 chip，而不是让用户以为段表都没变就没事", () => {
    const styled = { ...diff, styleChanged: true, deliveryChanged: true };
    const html = renderDiff(styled);
    expect(html).toContain("画布/样式不同");
    expect(html).toContain("交付参数不同");
  });
});
