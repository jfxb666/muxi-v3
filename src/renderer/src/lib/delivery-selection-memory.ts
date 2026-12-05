/**
 * 记住「上次在看哪个计划」（SPEC-10 §25.148）。
 *
 * 面板切走再回来会回到第一个方案，用户得重新找刚才那条。
 * 记忆按项目存，且必须能安全退化：计划被取代、被删、换了项目时，
 * 宁可回到第一个可见计划，也不能停在一个不存在或不可见的 id 上。
 */

import type { EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";

const PREFIX = "muxi.cep.plan.";

export function planMemoryKey(projectId: string): string {
  return `${PREFIX}${projectId}`;
}

export function parsePlanMemory(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 恢复选中的计划。
 * 记忆里的 id 仍在这批计划里 → 用它；否则退回第一个可见计划（没有则空串）。
 */
export function pickRestoredPlanId(plans: Array<Pick<EditPlanViewDto, "id">>, memory: string | null): string {
  if (memory && plans.some((plan) => plan.id === memory)) return memory;
  return plans[0]?.id ?? "";
}

/** 每次选择都写一次；空 id 表示「回到未选」——写成空串而不是删键，读侧逻辑只有一个。 */
export function serializePlanMemory(planId: string): string {
  return planId;
}
