import { PLAN_BUCKET_COPY, type PlanView } from "./delivery-plan-view";

/**
 * 队列筛选的记忆（§26.141 / §26.144）。
 *
 * `planView` / `filter` 原本都是组件内 state：去批次页看一眼再回来，筛选全清空。
 * 多版本排查恰恰是「筛好 → 去别处看 → 回来接着筛」，所以按项目记一份。
 *
 * **只剩两层**：计划维度只有 `planView` 一个来源（`kind:"plan"` 就是「只看这一组」），
 * 原来并列的 `planOnly` 已删——两个字段表达同一件事，是下一个「以为有、其实没有」的坑。
 * 旧版本存下的 `planOnly` 读到时忽略，不迁移、不解释。
 */
export interface QueueFilterMemory {
  planView: PlanView | null;
  filter: string | null;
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
  };
  return memory.planView === null && memory.filter === null ? null : memory;
}

export function serializeFilterMemory(memory: QueueFilterMemory): string | null {
  if (memory.planView === null && memory.filter === null) return null;
  return JSON.stringify({ planView: memory.planView, filter: memory.filter });
}
