import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryAuditPanel } from "../src/renderer/src/components/DeliveryAuditPanel";
import { auditIssueLine, auditKindCopy, auditSummary, buildAuditReport, sortAuditIssues } from "../src/renderer/src/lib/delivery-audit-view";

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

describe("计划级问题（素材不在磁盘上）", () => {
  const planIssue = { kind: "plan_source_missing", jobId: "", editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh", target: "", detail: "计划 v1 引用的素材已不在磁盘上：media/a1.mp4" };

  it("没有任务、只有计划级问题时，也要给结论", () => {
    expect(auditSummary({ checked: 0, plansChecked: 3, issues: [planIssue] })).toBe("检查 0 条交付任务、3 份可交付计划，发现 1 项不一致");
  });

  it("计划级问题按计划 id 说，不套「剪映/MP4」", () => {
    const line = auditIssueLine(planIssue);
    expect(line).toContain("计划 plan_q7fk3m2");
    expect(line).not.toContain("剪映");
    expect(line).not.toContain("MP4");
  });

  it("有专属措辞，且解释为什么现在才出现", () => {
    const copy = auditKindCopy("plan_source_missing");
    expect(copy.label).toBe("素材已不在磁盘上");
    expect(copy.hint).toContain("校验时素材还在");
  });
});

describe("自检范围要说全（§26.108）", () => {
  it("查过草稿与成片时一并写出", () => {
    expect(auditSummary({ checked: 12, issues: [], plansChecked: 3, draftsChecked: 5, rendersChecked: 2 })).toBe(
      "检查 12 条交付任务、3 份可交付计划、5 份草稿导出、2 个成片，没有发现不一致"
    );
  });

  it("没查的那些不写，避免暗示查过", () => {
    expect(auditSummary({ checked: 4, issues: [], plansChecked: 0, draftsChecked: 0, rendersChecked: 0 })).toBe(
      "检查 4 条交付任务，没有发现不一致"
    );
  });
});

describe("残留体量要把三类都算进来（§26.109）", () => {
  it("只有失败草稿时是一句话，不自我重复", () => {
    expect(auditSummary({ checked: 3, issues: [issue("draft_failed_orphan", "j1", "x")], failedDraftBytes: 2048 })).toContain(
      "（残留 2.0 KB）"
    );
  });

  it("旧版本草稿与成片也算，给合计与明细", () => {
    const text = auditSummary({
      checked: 3,
      issues: [issue("draft_failed_orphan", "j1", "x")],
      failedDraftBytes: 2048,
      orphanDraftBytes: 8192,
      orphanMp4Bytes: 4096,
    });
    expect(text).toContain("残留合计 14.0 KB");
    expect(text).toContain("失败草稿 2.0 KB");
    expect(text).toContain("旧版本草稿 8.0 KB");
    expect(text).toContain("旧版本成片 4.0 KB");
  });

  it("一类都没有时不写残留，避免出现空的括号", () => {
    expect(auditSummary({ checked: 3, issues: [issue("dangling_reference", "j1", "x")] })).not.toContain("残留");
  });
});

describe("自检报告写清残留口径", () => {
  it("零不一致但有旧成片：报告仍要说残留与怎么删", () => {
    const report = buildAuditReport(
      { checked: 3, issues: [], orphanMp4Bytes: 314572800 } as unknown as DeliveryAuditDto,
      new Date("2026-12-05T00:00:00.000Z"),
    );
    expect(report).toContain("残留：旧版本成片 300.0 MB");
    expect(report).toContain("成片文件不在清理清单里，需要自己删");
    expect(report).not.toContain("草稿类可用");
  });

  it("两类都在：草稿与成片各自给处置", () => {
    const report = buildAuditReport(
      { checked: 3, issues: [], failedDraftBytes: 2048, orphanMp4Bytes: 1024 } as unknown as DeliveryAuditDto,
      new Date("2026-12-05T00:00:00.000Z"),
    );
    expect(report).toContain("残留：失败草稿 2.0 KB · 旧版本成片 1.0 KB");
    expect(report).toContain("草稿类可用「清理清单」删；成片文件不在清理清单里，需要自己删");
  });

  it("没有残留：报告不提残留", () => {
    const report = buildAuditReport({ checked: 3, issues: [] } as unknown as DeliveryAuditDto, new Date("2026-12-05T00:00:00.000Z"));
    expect(report).not.toContain("残留");
    expect(report.split("\n")).toHaveLength(2);
  });
});

describe("自检报告说明哪些能一键清", () => {
  it("有可清理项时给出数量与分类", () => {
    const report = buildAuditReport(
      {
        checked: 4,
        issues: [
          { kind: "plan_draft_orphan", jobId: "", editPlanId: "p1", target: "jianying", detail: "x", path: "/d/a", bytes: 1024 },
          { kind: "mp4_orphan", jobId: "j1", editPlanId: "p1", target: "mp4", detail: "y", path: "/d/a.mp4", bytes: 2048 },
          { kind: "dangling_reference", jobId: "j2", editPlanId: "p2", target: "mp4", detail: "z" },
        ],
      } as unknown as DeliveryAuditDto,
      new Date("2026-12-05T00:00:00.000Z"),
    );
    expect(report).toContain("可清理：2 项（草稿目录 1 项、旧成片 1 项）");
    expect(report).toContain("其余 1 项需要逐条处理");
  });

  it("全部都能清时不写「其余」", () => {
    const report = buildAuditReport(
      { checked: 1, issues: [{ kind: "draft_failed_orphan", jobId: "j1", editPlanId: "p1", target: "jianying", detail: "x", path: "/d/b", bytes: 1 }] } as unknown as DeliveryAuditDto,
      new Date("2026-12-05T00:00:00.000Z"),
    );
    expect(report).toContain("可清理：1 项（草稿目录 1 项）");
    expect(report).not.toContain("其余");
  });

  it("一条都清不了时直接说「没有」", () => {
    const report = buildAuditReport(
      { checked: 2, issues: [{ kind: "dangling_reference", jobId: "j1", editPlanId: "p1", target: "mp4", detail: "x" }] } as unknown as DeliveryAuditDto,
      new Date("2026-12-05T00:00:00.000Z"),
    );
    expect(report).toContain("可清理：没有——以下各项都需要逐条处理。");
  });
});
