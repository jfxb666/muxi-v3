import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { buildCleanupList } from "../src/shared/cleanup-list";
import { DeliveryAuditPanel } from "../src/renderer/src/components/DeliveryAuditPanel";

const issue = (kind: string, over: Record<string, unknown> = {}) => ({
  kind,
  jobId: "job_1",
  editPlanId: "plan_1",
  target: "jianying",
  detail: "x",
  ...over,
});

const audit = (issues: ReturnType<typeof issue>[]): DeliveryAuditDto => ({ checked: 1, issues });

const now = new Date("2026-12-05T13:00:00.000Z");

const render = (value: DeliveryAuditDto) =>
  renderToStaticMarkup(h(DeliveryAuditPanel, { audit: value, busy: "", onRun: () => {} }));

describe("清理清单", () => {
  it("没有可清条目时返回 null（不打空清单）", () => {
    expect(buildCleanupList(audit([issue("dangling_reference")]), now)).toBeNull();
    expect(buildCleanupList(audit([]), now)).toBeNull();
  });

  it("有路径的残留按类型分组，标出体量与合计", () => {
    const text = buildCleanupList(
      audit([
        issue("draft_failed_orphan", { path: "/d/MUXI-9", bytes: 2048, files: 3 }),
        issue("draft_failed_orphan", { path: "/d/MUXI-3", bytes: 1024, files: 1 }),
        issue("plan_draft_orphan", { path: "/d/MUXI-1" }),
      ]),
      now
    );
    expect(text).toContain("[CEP 可清理的草稿目录]");
    expect(text).toContain("生成时间: 2026-12-05T13:00:00.000Z");
    expect(text).toContain("共 3 个目录，合计 3.0 KB（另有 1 个大小未知）");
    expect(text).toContain("## 失败时留下的草稿目录");
    expect(text?.indexOf("/d/MUXI-3")).toBeLessThan(text?.indexOf("/d/MUXI-9") ?? 0);
    expect(text).toContain("/d/MUXI-1（大小未知）");
    expect(text).toContain("MUXI 不会替你删除");
  });

  it("没有路径的条目不算可清（清单只给能指的东西）", () => {
    expect(buildCleanupList(audit([issue("draft_failed_orphan", { bytes: 10 })]), now)).toBeNull();
  });

  it("清单末尾写清「删完点重新自检」，因为自检不会自动重跑", () => {
    const text = buildCleanupList(
      audit([issue("draft_failed_orphan", { path: "/d/MUXI-9", bytes: 10, files: 1 })]),
      now
    );
    expect(text).toContain("重新自检");
    expect(text).toContain("不会自己重跑");
  });
});

describe("面板上的入口", () => {
  it("有可清目录时出现「复制清理清单」", () => {
    const html = render(audit([issue("draft_failed_orphan", { path: "/d/MUXI-9", bytes: 2048, files: 3 })]));
    expect(html).toContain('data-testid="audit-copy-cleanup"');
  });

  it("只有状态矛盾时不出现（没有可清的东西）", () => {
    expect(render(audit([issue("dangling_reference")]))).not.toContain('data-testid="audit-copy-cleanup"');
  });

  it("有问题时按钮叫「重新自检」，干净时叫「自检」", () => {
    expect(render(audit([issue("dangling_reference")]))).toContain("重新自检");
    const clean = render(audit([]));
    expect(clean).toContain("自检");
    expect(clean).not.toContain("重新自检");
  });
});
