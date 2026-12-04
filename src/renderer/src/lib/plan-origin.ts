import type { EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划行原来只显示 `plan_…` 前 8 位和 `v2`。想改某一段，先得知道「这一行是哪条方案的」，
 * 而答案是猜的：id 是随机 base32，版本号是项目级计数。
 *
 * 方案标题与批次名都拿得到（`plan.batchId` + `plan.variantId`，标题来自 `batches.variants`），
 * 缺的只是把它们拼到行上。
 */
export interface PlanOrigin {
  batchLabel: string | null;
  variantLabel: string | null;
  /** 表格里那一行副标题；两个标签都没有时给出可解释的占位，而不是空白。 */
  line: string;
}

export function planOriginLabel(input: {
  batchId: string | null;
  variantId: string | null;
  batchName?: string | null;
  variantTitle?: string | null;
}): PlanOrigin {
  const batchLabel = input.batchId ? (input.batchName?.trim() || null) : null;
  const variantLabel = input.variantId ? (input.variantTitle?.trim() || null) : null;

  if (variantLabel && batchLabel) return { batchLabel, variantLabel, line: `${batchLabel} · ${variantLabel}` };
  if (variantLabel) return { batchLabel, variantLabel, line: variantLabel };
  if (batchLabel) return { batchLabel, variantLabel, line: `${batchLabel} · 未关联方案` };
  return { batchLabel, variantLabel, line: input.variantId ? "方案标题未加载" : "不是从方案派生的计划" };
}

/**
 * 需要为哪些批次补拉方案标题：只算**当前这页计划**用到的批次，且跳过已经拉过的。
 *
 * 不这么做的话有两种坏结果：每次渲染都重拉（IPC 风暴），或者给每行单独拉（20 行 20 次）。
 */
export function batchIdsToFetch(
  plans: Array<Pick<EditPlanViewDto, "batchId">>,
  loadedBatchIds: ReadonlySet<string>,
  limit = 3,
): string[] {
  const seen = new Set<string>();
  for (const plan of plans) {
    if (!plan.batchId || loadedBatchIds.has(plan.batchId)) continue;
    seen.add(plan.batchId);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

/** 合并标题表；`title` 为空时保留旧值（不要用空串覆盖已知标题）。 */
export function mergeVariantTitles(
  current: Record<string, string>,
  rows: Array<{ id: string; title: string | null }>,
): Record<string, string> {
  const next = { ...current };
  for (const row of rows) {
    const title = row.title?.trim();
    if (title) next[row.id] = title;
  }
  return next;
}
