import type { PlanCheckDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划行的检查摘要（SPEC-10 §26.18）。
 *
 * 计划级检查（`edit_plans.validation_json` 里的 `checks`）此前只存在数据库与 IPC 里，
 * 面板一行都不显示——于是 `seg_source_continuity`、`batch_total_with_outro` 这类提示
 * 等于做了没人看见。行里能放的字很少，所以：**失败优先、只给数量、详情进 title**。
 */

export interface PlanCheckNote {
  tone: "danger" | "warning";
  label: string;
  title: string;
}

function messages(checks: PlanCheckDto[], limit = 3): string {
  const shown = checks.slice(0, limit).map((check) => check.message);
  const rest = checks.length - shown.length;
  return rest > 0 ? `${shown.join("；")}；另有 ${rest} 条` : shown.join("；");
}

export function planCheckCounts(checks: PlanCheckDto[]): { pass: number; warn: number; fail: number } {
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) {
    if (check.status === "pass") counts.pass += 1;
    else if (check.status === "warn") counts.warn += 1;
    else if (check.status === "fail") counts.fail += 1;
  }
  return counts;
}

/**
 * 行内提示。失败压过提示：一条 fail 比三条 warn 更该先被看见。
 * 全 pass 或空数组返回 null——没有需要用户处理的东西就不该占位。
 */
export function planCheckNote(checks: PlanCheckDto[]): PlanCheckNote | null {
  const fails = checks.filter((check) => check.status === "fail");
  if (fails.length > 0) {
    return { tone: "danger", label: `${fails.length} 条未通过`, title: messages(fails) };
  }
  const warns = checks.filter((check) => check.status === "warn");
  if (warns.length > 0) {
    return { tone: "warning", label: `${warns.length} 条提示`, title: messages(warns) };
  }
  return null;
}

/** 计划摘要行（选中计划的卡片头部用）：`通过 12 · 提示 2`，全通过时不提失败。 */
export function planCheckSummary(checks: PlanCheckDto[]): string {
  const { pass, warn, fail } = planCheckCounts(checks);
  const parts = [`通过 ${pass}`];
  if (warn > 0) parts.push(`提示 ${warn}`);
  if (fail > 0) parts.push(`未通过 ${fail}`);
  return `检查 ${parts.join(" · ")}`;
}
