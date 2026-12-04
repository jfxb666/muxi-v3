/**
 * 「从方案生成 CEP」入口的纯逻辑：过滤、记忆、默认选择。
 *
 * 从面板里抽出来的理由不是好看，是**可测**：过滤口径、记忆格式与默认选择这三件事
 * 一旦和行为不一致，用户看到的是「下拉框里没有我上次选的批次」，而且无从排查。
 */

export interface EntrySelection {
  batchId: string;
  variantId: string;
}

/** 大小写不敏感的子串匹配；空查询放行全部。 */
export function matchesQuery(text: string, query: string): boolean {
  if (!query.trim()) return true;
  return text.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * 读记忆。任何不合预期的输入都当作「没有记忆」——损坏的记忆不该把用户卡在空下拉框上。
 */
export function parseEntryMemory(raw: string | null): EntrySelection | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { batchId?: unknown; variantId?: unknown };
    if (parsed && typeof parsed.batchId === "string" && typeof parsed.variantId === "string") {
      return { batchId: parsed.batchId, variantId: parsed.variantId };
    }
    return null;
  } catch {
    return null;
  }
}

export function serializeEntryMemory(selection: EntrySelection): string {
  return JSON.stringify({ batchId: selection.batchId, variantId: selection.variantId });
}

/**
 * 批次选择顺序：当前值 > 记忆 > 第一个。记忆只在与现有列表兼容时生效——批次被删掉后
 * 不能拿一个不存在的 id 去当选中值，那会让下拉框显示空白而实际提交空串。
 */
export function pickBatchId(current: string, stored: EntrySelection | null, batches: Array<{ id: string }>): string {
  const ids = new Set(batches.map((batch) => batch.id));
  if (current && ids.has(current)) return current;
  if (stored && ids.has(stored.batchId)) return stored.batchId;
  return batches[0]?.id ?? "";
}

/**
 * 方案选择顺序：当前值 > 记忆（且属于当前批次）> 第一个。
 */
export function pickVariantId(
  current: string,
  stored: EntrySelection | null,
  batchId: string,
  variants: Array<{ id: string }>,
): string {
  const ids = new Set(variants.map((variant) => variant.id));
  if (current && ids.has(current)) return current;
  if (stored && stored.batchId === batchId && ids.has(stored.variantId)) return stored.variantId;
  return variants[0]?.id ?? "";
}
