import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DeliveryPreflightPanel, summarizePreflightChecks, type PreflightCheck,
} from "../../src/renderer/src/components/DeliveryPreflightPanel";
import {
  ProductionModeSwitch, WorkflowProjectHeader, WorkflowStageRail,
} from "../../src/renderer/src/components/WorkflowShell";
import { DisabledReasonHint, GateBlockerBanner } from "../../src/renderer/src/components/GateBlockerBanner";
import {
  ReviewTriageBar, filterAndSortReviewItems, type ReviewTriageItem,
} from "../../src/renderer/src/components/ReviewTriageBar";

const noop = () => undefined;

function buttonFor(html: string, label: string) {
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  const found = buttons.find((button) => button.includes(label));
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
}

const clips = Object.freeze([
  { no: 1, status: "ready", locked: true },
  { no: 2, status: "repaired" },
  { no: 8, status: "blocked", locked: true },
  { no: 3, status: "pending" },
  { no: 5, status: "blocked" },
] satisfies ReviewTriageItem[]);

describe("issue-first review", () => {
  it("keeps input order within each priority and preserves clip identity", () => {
    const ordered = filterAndSortReviewItems(clips);
    expect(ordered.map((clip) => clip.no)).toEqual([8, 5, 3, 2, 1]);
    expect(ordered[0]).toBe(clips[2]);
  });

  it("keeps blockers and unconfirmed repairs in the queue, independently of locks", () => {
    expect(filterAndSortReviewItems(clips, "pending").map((row) => row.no)).toEqual([8, 5, 3, 2]);
    expect(filterAndSortReviewItems(clips, "blocked").map((row) => row.no)).toEqual([8, 5]);
    expect(filterAndSortReviewItems(clips, "locked").map((row) => row.no)).toEqual([8, 1]);
    expect(filterAndSortReviewItems(clips, "repaired")).toEqual([clips[1]]);
    expect(filterAndSortReviewItems([], "all")).toEqual([]);
  });

  it("counts the whole batch even when filtered and locates blockers outside the selection", () => {
    const html = renderToStaticMarkup(createElement(ReviewTriageBar, {
      items: clips, filter: "repaired", onFilterChange: noop, onLocateBlocker: noop,
    }));
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="审片筛选"');
    for (const label of ["全部 5", "待处理 4", "阻塞导出 2", "已修复 1", "已锁定 2"]) {
      expect(html).toContain(label);
    }
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("修复后仍需确认");
    expect(html).toContain("定位首个阻塞项");
    const pending = renderToStaticMarkup(createElement(ReviewTriageBar, {
      items: clips, filter: "pending", onFilterChange: noop, onLocateBlocker: noop,
    }));
    expect(pending).toContain("含阻塞、待复检和修复待确认");
  });

  it("distinguishes stale revision zero, current reviews and a fully locked batch", () => {
    const props = {
      items: [clips[0]], filter: "all" as const, onFilterChange: noop, onLocateBlocker: noop, revision: 1,
    };
    const stale = renderToStaticMarkup(createElement(ReviewTriageBar, { ...props, reviewedRevision: 0 }));
    expect(stale).toContain("审片结果已过期");
    expect(stale).toContain("AI 重审会保留已锁定的 1 条");
    expect(stale).toContain("先解锁");
    expect(stale).not.toContain("定位首个阻塞项");
    const current = renderToStaticMarkup(createElement(ReviewTriageBar, { ...props, reviewedRevision: 1 }));
    expect(current).not.toContain("已过期");
    const empty = renderToStaticMarkup(createElement(ReviewTriageBar, { ...props, items: [] }));
    expect(empty).toContain('role="status"');
    expect(empty).toContain("暂无成片");
    expect(empty).not.toContain("AI 重审");
  });
});

describe("gate explanations", () => {
  it("keeps a single blocker and its disabled repair reason visible and associated", () => {
    const html = renderToStaticMarkup(createElement(GateBlockerBanner, {
      issues: {
        code: "SOURCE_MISSING", severity: "blocker", reason: "找不到第 3 集原片", affectedCount: 2,
        action: { label: "重新定位原片", onClick: noop, disabledReason: "请等待素材扫描完成" },
      },
    }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("阻塞");
    expect(html).toContain("SOURCE_MISSING");
    expect(html).toContain("找不到第 3 集原片");
    expect(html).toContain("影响 2 条");
    expect(html).toContain("重新定位原片");
    expect(html).toContain('disabled=""');
    const hintId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(hintId).toBeTruthy();
    expect(html).toContain(`id="${hintId}"`);
    expect(html).toContain("请等待素材扫描完成");
    expect(html).not.toContain("<details");
  });

  it("announces only the leading issue and keeps other actions in a native disclosure", () => {
    const issues = [
      { code: "I", severity: "info", reason: "已复用分析缓存" },
      { code: "A", severity: "warning", reason: "请试听片尾", action: { label: "去试听", onClick: noop } },
      { code: "B", severity: "blocker", reason: "缺少素材" },
      { code: "C", severity: "blocker", reason: "结尾重复" },
    ] as const;
    const html = renderToStaticMarkup(createElement(GateBlockerBanner, { issues }));
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html.indexOf("缺少素材")).toBeGreaterThan(0);
    expect(html.indexOf("缺少素材")).toBeLessThan(html.indexOf("<details"));
    expect(html).toContain("<summary");
    expect(html).toContain("其余 3 项");
    expect(html).toContain("去试听");
    expect(html.indexOf("结尾重复")).toBeLessThan(html.indexOf("请试听片尾"));
    expect(html.indexOf("请试听片尾")).toBeLessThan(html.indexOf("已复用分析缓存"));
    const advisory = renderToStaticMarkup(createElement(GateBlockerBanner, { issues: issues[1] }));
    expect(advisory).toContain('role="status"');
    expect(advisory).not.toContain('role="alert"');
    expect(renderToStaticMarkup(createElement(GateBlockerBanner, { issues: [] }))).toBe("");
    expect(renderToStaticMarkup(createElement(DisabledReasonHint, { id: "empty" }))).toBe("");
  });
});

describe("project and workflow navigation", () => {
  it("names the workflow, project and active mode and explains the mode selection", () => {
    const html = renderToStaticMarkup(createElement(WorkflowProjectHeader, {
      workflow: "mashup", projectName: "第 1 部 <试剪>",
    }, createElement(ProductionModeSwitch, { value: "quick", onChange: noop })));
    expect(html).toContain("多源混剪");
    expect(html).toContain("第 1 部 &lt;试剪&gt;");
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="生产模式"');
    expect(buttonFor(html, "快速模式")).toContain('aria-pressed="true"');
    expect(buttonFor(html, "专业模式")).toContain('aria-pressed="false"');
    expect(html).toContain("推荐参数");
    const pro = renderToStaticMarkup(createElement(ProductionModeSwitch, { value: "pro", onChange: noop }));
    expect(pro).toContain("高级设置");
    expect(pro.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("exposes one current step, completed stages, and the visible reason for a disabled stage", () => {
    const html = renderToStaticMarkup(createElement(WorkflowStageRail, {
      current: 2,
      onChange: noop,
      stages: [
        { id: 1, label: "放入素材", done: true },
        { id: 2, label: "审片" },
        { id: 3, label: "交付", disabledReason: "先完成排片" },
      ],
    }));
    expect(html).toMatch(/<nav [^>]*aria-label="工作流步骤"/);
    expect(html).toContain("已完成");
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(buttonFor(html, "审片")).toContain('aria-current="step"');
    expect(html).toContain('disabled=""');
    const hintId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain(`id="${hintId}"`);
    expect(html).toContain("先完成排片");
  });
});

describe("delivery preflight", () => {
  const checks = [
    { id: "dir", label: "输出目录", status: "pass" },
    { id: "volume", label: "响度跳变", status: "warning" },
    { id: "source", label: "缺少原片", status: "blocker", action: { label: "去修复", onClick: noop } },
  ] as const satisfies readonly PreflightCheck[];

  it("counts checks independently and never grants delivery on empty or incomplete evidence", () => {
    expect(summarizePreflightChecks(checks)).toEqual({
      total: 3, passed: 1, warnings: 1, blockers: 1, unchecked: 0, canDeliver: false,
    });
    expect(summarizePreflightChecks([])).toMatchObject({ total: 0, canDeliver: false });
    expect(summarizePreflightChecks([checks[0], { id: "audio", label: "声音", status: "unchecked" }]))
      .toMatchObject({ unchecked: 1, canDeliver: false });
    expect(summarizePreflightChecks(checks.slice(0, 2))).toMatchObject({ warnings: 1, canDeliver: true });
    expect(summarizePreflightChecks([checks[0]])).toMatchObject({ passed: 1, canDeliver: true });
  });

  const base = {
    targets: [
      { id: "draft", label: "剪映草稿", disabledReason: "请先关闭剪映" },
      { id: "mp4", label: "MP4" },
    ],
    target: "mp4", onTargetChange: noop, checks,
    deliveryAction: { label: "开始渲染", onClick: noop },
  };

  it("retains all three named regions with no targets, no checks and no receipt", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, targets: [], target: null, checks: [],
    }));
    expect(html.match(/<section /g)).toHaveLength(3);
    for (const title of ["交付目标", "交付前检查单", "交付结果与回执"]) {
      expect(html).toContain(`aria-label="${title}"`);
      expect(html).toContain(title);
    }
    expect(html).toContain("暂无交付目标");
    expect(html).toContain("尚未检查");
    expect(html).toContain("暂无交付回执");
    expect(html).toContain('disabled=""');
    expect(html).toContain("请先选择交付目标");
  });

  it("uses a single target, shows blockers first with fixes and explains every disabled action", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPreflightPanel, base));
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain("请先关闭剪映");
    expect(html).toContain('role="alert"');
    expect(html).toContain("缺少原片");
    expect(html).toContain("去修复");
    expect(html.indexOf("缺少原片")).toBeLessThan(html.indexOf("响度跳变"));
    expect(html.indexOf("响度跳变")).toBeLessThan(html.indexOf("输出目录"));
    expect(html).toContain("请先解决 1 项阻塞");
    const controls = html.match(/<(?:button|input) [^>]*disabled=""[^>]*>/g);
    expect(controls).toHaveLength(2);
    for (const control of controls ?? []) {
      const id = control.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(id).toBeTruthy();
      expect(html).toContain(`id="${id}"`);
    }
    const warning = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, checks: checks.slice(0, 2),
    }));
    expect(warning).not.toMatch(/<button [^>]*disabled/);
    expect(warning).toContain("警告 1");
  });

  it("preserves all receipt counts and identifies historical output and its actions", () => {
    const receipt = {
      succeeded: 6, failed: 1, skipped: 2, reused: 3, stale: true, path: "D:/测试/旧版", targetLabel: "上一批 MP4",
    };
    const html = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, receipt, onOpenPath: noop, onViewLog: noop,
    }));
    for (const text of ["上一批 MP4", "回执已过期", "成功 6", "失败 1", "跳过 2", "复用 3", receipt.path, "打开路径", "查看日志"]) {
      expect(html).toContain(text);
    }
    const current = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, receipt: { ...receipt, stale: false, path: undefined }, onOpenPath: noop,
    }));
    expect(current).not.toContain("回执已过期");
    expect(current).not.toContain("打开路径");
    expect(current).not.toContain("查看日志");
  });

  it.each([
    { target: null, reason: "请先选择交付目标" },
    { target: "missing", reason: "请先选择交付目标" },
    { target: "draft", reason: "请先关闭剪映" },
  ])("does not submit to an unavailable target ($target) even with passing checks", ({ target, reason }) => {
    const html = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, target, checks: [checks[0]],
    }));
    const button = buttonFor(html, "开始渲染");
    expect(button).toContain('disabled=""');
    const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain(`id="${id}"`);
    expect(html).toContain(reason);
  });

  it("distinguishes a busy job, missing checks and an incomplete check with a disabled repair", () => {
    const busy = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base, checks: [checks[0]], deliveryAction: { ...base.deliveryAction, disabledReason: "已有任务在渲染" },
    }));
    expect(buttonFor(busy, "开始渲染")).toContain('disabled=""');
    expect(busy).toContain("已有任务在渲染");
    const empty = renderToStaticMarkup(createElement(DeliveryPreflightPanel, { ...base, checks: [] }));
    expect(buttonFor(empty, "开始渲染")).toContain('disabled=""');
    expect(empty).toContain("请先完成交付检查");
    const incomplete = renderToStaticMarkup(createElement(DeliveryPreflightPanel, {
      ...base,
      checks: [{
        id: "scan", label: "素材扫描", status: "unchecked",
        action: { label: "重新扫描", onClick: noop, disabledReason: "正在读取目录" },
      }],
    }));
    expect(incomplete).toContain("还有 1 项待检查");
    expect(incomplete).toContain("正在读取目录");
    expect(buttonFor(incomplete, "重新扫描")).toContain('disabled=""');
    expect(buttonFor(incomplete, "开始渲染")).toContain('disabled=""');
    expect(incomplete).not.toContain('role="alert"');
  });
});
