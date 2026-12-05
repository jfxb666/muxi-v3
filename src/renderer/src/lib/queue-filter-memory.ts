import { PLAN_BUCKET_COPY, type PlanView } from "./delivery-plan-view";

/**
 * 队列筛选的记忆（§26.141）。
 *
 * `planView` / `filter` / `planOnly` 原本都是组件内 state：去批次页看一眼再回来，
 * 三层筛选全清空。多版本排查恰恰是「筛好 → 去别处看 → 回来接着筛」，所以按项目记一份。
 *
 * 只是**记住用户的选择**，不含任何业务事实：键与 §25.148 的计划选择记忆同一套前缀策略，
 * 读不到 / 存坏了 / 形状认不出都退回「没有筛选」，不抛错、不猜。
 */
export interface QueueFilterMemory {
  planView: PlanView | null;
  filter: string | null;
  planOnly: string | null;
}

const KEY_PREFIX = "muxi.cep.queueFilters.";

export function filterMemoryKey(projectId: string): string {
  return KEY_PREFIX + projectId;
}

function textOrNull(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.slice(0, max) : null;
}

function planViewOf(value: unknown): PlanView | null {
  if (typeof value !== "object" || value === null) return null;
  const view = value as Record<string, unknown>;
  const kind = textOrNull(view.kind, 16);
  if (kind === "bucket") {
    const bucket = textOrNull(view.bucket, 32);
    // 只认已知档位：旧版本留下的档位名不该被解释成一个「筛出空结果的筛选」。
    return bucket && bucket in PLAN_BUCKET_COPY ? { kind: "bucket", bucket: bucket as keyof typeof PLAN_BUCKET_COPY } : null;
  }
  if (kind === "plan") {
    const planId = textOrNull(view.planId, 64);
    return planId ? { kind: "plan", planId } : null;
  }
  return null;
}

export function parseFilterMemory(raw: string | null): QueueFilterMemory | null {
  if (!raw || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const source = parsed as Record<string, unknown>;
  const memory: QueueFilterMemory = {
    planView: planViewOf(source.planView),
    filter: textOrNull(source.filter, 32),
    planOnly: textOrNull(source.planOnly, 64),
  };
  return memory.planView === null && memory.filter === null && memory.planOnly === null ? null : memory;
}

export function serializeFilterMemory(memory: QueueFilterMemory): string | null {
  if (memory.planView === null && memory.filter === null && memory.planOnly === null) return null;
  return JSON.stringify({ planView: memory.planView, filter: memory.filter, planOnly: memory.planOnly });
}
