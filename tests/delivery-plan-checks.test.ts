import { describe, expect, it } from "vitest";
import { planCheckCounts, planCheckNote, planCheckSummary } from "../src/renderer/src/lib/delivery-plan-checks";
import type { PlanCheckDto } from "../src/shared/schemas/delivery-ipc";

/**
 * 计划级检查的行内摘要（SPEC-10 §26.18）。
 *
 * 这些检查（`seg_source_continuity`、`batch_total_with_outro`、候选资格……）此前只写进
 * `edit_plans.validation_json`，界面一行都不显示。行内空间有限：失败优先、只给数量、
 * 详情放 title。
 */

function check(id: string, status: PlanCheckDto["status"], message = `${id} 说明`): PlanCheckDto {
  return { id, level: "L2", status, severity: status === "fail" ? "blocking" : "info", message } as PlanCheckDto;
}

describe("计划检查摘要", () => {
  it("全 pass → 不出行内提示", () => {
    expect(planCheckNote([check("a", "pass"), check("b", "pass")])).toBeNull();
  });

  it("只有 warn → 提示计数 + 警告色", () => {
    const note = planCheckNote([check("seg_source_continuity", "warn"), check("a", "pass")]);

    expect(note).toEqual({
      tone: "warning",
      label: "1 条提示",
      title: "seg_source_continuity 说明",
    });
  });

  it("有 fail → 失败压过提示，且只数失败", () => {
    const note = planCheckNote([
      check("a", "warn"),
      check("b", "fail", "总时长越界"),
      check("c", "fail", "候选未过审"),
    ]);

    expect(note?.tone).toBe("danger");
    expect(note?.label).toBe("2 条未通过");
    expect(note?.title).toContain("总时长越界");
    expect(note?.title).not.toContain("a 说明");
  });

  it("超过三条时 title 截断并说明还有几条", () => {
    const note = planCheckNote([
      check("a", "warn"),
      check("b", "warn"),
      check("c", "warn"),
      check("d", "warn"),
    ]);

    expect(note?.title).toContain("另有 1 条");
  });

  it("计数与摘要文案只提存在的档位", () => {
    expect(planCheckCounts([check("a", "pass"), check("b", "warn")])).toEqual({ pass: 1, warn: 1, fail: 0 });
    expect(planCheckSummary([check("a", "pass"), check("b", "warn")])).toBe("检查 通过 1 · 提示 1");
    expect(planCheckSummary([check("a", "fail")])).toBe("检查 通过 0 · 未通过 1");
  });
});

describe("行内可读的明细（§26.86）", () => {
  it("失败在前、同类按 id 稳定排序，空消息不占位", async () => {
    const { planCheckIssues } = await import("../src/renderer/src/lib/delivery-plan-checks");
    const issues = planCheckIssues([
      { id: "seg_overlap", level: "blocking", status: "fail", message: "第 2 段与第 3 段重叠 800ms" },
      { id: "batch_total_with_outro", level: "advisory", status: "warn", message: "含片尾超出上限" },
      { id: "seg_duplicate", level: "blocking", status: "fail", message: "第 1 段重复" },
      { id: "seg_continuity", level: "blocking", status: "fail", message: "" },
      { id: "batch_duration_window", level: "advisory", status: "pass", message: "在窗口内" },
    ]);
    expect(issues.map((issue) => issue.id)).toEqual([
      "seg_duplicate",
      "seg_overlap",
      "batch_total_with_outro",
    ]);
    expect(issues[0].status).toBe("fail");
  });
});
