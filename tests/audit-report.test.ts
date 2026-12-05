import { describe, expect, it } from "vitest";
import { buildAuditReport } from "../src/renderer/src/lib/delivery-audit-view";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";

const audit = (issues: DeliveryAuditDto["issues"]): DeliveryAuditDto => ({
  checked: 3,
  draftsChecked: 1,
  rendersChecked: 1,
  plansChecked: 2,
  issues,
});

const issue = (
  kind: string,
  over: Partial<DeliveryAuditDto["issues"][number]> = {},
): DeliveryAuditDto["issues"][number] => ({
  kind,
  jobId: "job_1234567890abc",
  editPlanId: "plan_abcdefghijkl",
  target: "mp4",
  detail: "细节",
  ...over,
});

const NOW = new Date("2026-12-05T10:00:00.000Z");

describe("自检报告文本（§26.51）", () => {
  it("没有问题时只给一行结论，不输出空段落", () => {
    const text = buildAuditReport(audit([]), NOW);
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain("没有发现不一致");
  });

  it("按类型分组，组内带处置说明与逐条清单", () => {
    const text = buildAuditReport(
      audit([
        issue("mp4_output_missing", { detail: "成片文件不在磁盘上：/a.mp4" }),
        issue("plan_source_missing", { jobId: "", editPlanId: "plan_x", target: "", detail: "素材丢了" }),
      ]),
      NOW,
    );
    expect(text).toContain("成片文件不在了（1 条）");
    expect(text).toContain("素材已不在磁盘上（1 条）");
    expect(text).toContain("处置：");
    expect(text).toContain("1) 成片文件不在了·MP4·job_12345678：成片文件不在磁盘上：/a.mp4");
    expect(text).toContain("1) 素材已不在磁盘上·计划 plan_x：素材丢了");
  });

  it("同类多条编号连续，且不把计划级问题说成 MP4/剪映任务", () => {
    const text = buildAuditReport(
      audit([issue("dangling_reference"), issue("dangling_reference", { jobId: "job_zzz" })]),
      NOW,
    );
    expect(text).toContain("1) 产物行已丢失");
    expect(text).toContain("2) 产物行已丢失");
    expect(text).not.toContain("·计划 plan_");
  });

  it("头部带时间与范围，便于贴进对话", () => {
    const text = buildAuditReport(audit([]), NOW);
    expect(text.startsWith("[CEP 自检报告] 2026-12-05T10:00:00.000Z")).toBe(true);
    expect(text).toContain("范围：检查 3 条交付任务、2 份可交付计划");
  });
});
