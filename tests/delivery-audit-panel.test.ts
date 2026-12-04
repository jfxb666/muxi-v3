import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryAuditPanel } from "../src/renderer/src/components/DeliveryAuditPanel";
import { auditIssueLine, auditKindCopy, auditSummary, sortAuditIssues } from "../src/renderer/src/lib/delivery-audit-view";

const issue = (kind: string, jobId: string, detail: string) => ({
  kind,
  jobId,
  editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
  target: "mp4",
  detail,
});

function render(audit: DeliveryAuditDto | null, busy = ""): string {
  return renderToStaticMarkup(h(DeliveryAuditPanel, { audit, busy, onRun: () => {} }));
}

describe("自检结论的措辞", () => {
  it("没有任务时不说「一切正常」——那会让人以为已经查过", () => {
    expect(auditSummary({ checked: 0, issues: [] })).toContain("还没有");
  });

  it("检查过且干净时，把检查条数说出来", () => {
    expect(auditSummary({ checked: 12, issues: [] })).toBe("检查 12 条交付任务，没有发现不一致");
  });

  it("有不一致时先给条数，明细留给展开", () => {
    expect(auditSummary({ checked: 12, issues: [issue("dangling_reference", "j1", "x")] })).toContain("1 项不一致");
  });

  it("未登记的类型原样透出，并提示带诊断包反馈", () => {
    expect(auditKindCopy("brand_new_kind").label).toBe("brand_new_kind");
    expect(auditKindCopy("brand_new_kind").hint).toContain("诊断包");
  });
});

describe("自检明细的排序与单行格式", () => {
  it("最误导的一类排最前：说完成却没产物", () => {
    const sorted = sortAuditIssues([
      issue("dangling_reference", "j3", "c"),
      issue("cancelled_with_artifact", "j2", "b"),
      issue("succeeded_without_artifact", "j1", "a"),
    ]);
    expect(sorted.map((item) => item.kind)).toEqual([
      "succeeded_without_artifact",
      "cancelled_with_artifact",
      "dangling_reference",
    ]);
  });

  it("同类按 jobId 稳定排序，刷新不会跳来跳去", () => {
    const sorted = sortAuditIssues([
      issue("dangling_reference", "b", "2"),
      issue("dangling_reference", "a", "1"),
    ]);
    expect(sorted.map((item) => item.jobId)).toEqual(["a", "b"]);
  });

  it("单行包含类型、目标、任务短号与细节", () => {
    const line = auditIssueLine(issue("succeeded_without_artifact", "job_1234567890", "缺少 render_job_id"));
    expect(line).toContain("已完成却没有产物");
    expect(line).toContain("MP4");
    expect(line).toContain("job_12345678");
    expect(line).toContain("缺少 render_job_id");
  });
});

describe("自检面板的渲染", () => {
  it("未运行过时只有按钮，不显示任何结论", () => {
    const html = render(null);
    expect(html).toContain("自检");
    expect(html).not.toContain("项不一致");
  });

  it("干净时给一句绿色结论，不给「明细」入口", () => {
    const html = render({ checked: 3, issues: [] });
    expect(html).toContain("没有发现不一致");
    expect(html).not.toContain("明细（");
  });

  it("有问题时给警告说明，并明确「只报告不改写」", () => {
    const html = render({ checked: 3, issues: [issue("cancelled_with_artifact", "job_1", "挂着 render_job_id")] });
    expect(html).toContain("项不一致");
    expect(html).toContain("不会自动改写");
    expect(html).toContain("明细（1）");
  });

  it("运行中禁用按钮并显示转圈", () => {
    expect(render(null, "audit")).toContain("animate-spin");
  });
});
