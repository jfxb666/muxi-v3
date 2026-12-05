/**
 * 跨页面直达：批次详情页看到一条方案时，应当能直接落到导出页的那条计划上，
 * 而不是先去导出页、再在下拉里翻一分钟。
 *
 * 两种入口：有 CEP 时带 `plan`（直接选中计划），没有时带 `variant`（面板据此预选
 * 方案并提示「先点『从方案生成 CEP』」）。URL 是这里唯一的接口——不新增 IPC。
 */
export interface DeliveryEntry {
  planId: string;
  variantId: string;
  /** 落地后是否立刻跑一次自检（§26.52）：概览页发现不一致时直达检查结果。 */
  audit: boolean;
}

export function exportRoute(projectId: string, entry: Partial<DeliveryEntry>): string {
  const params = new URLSearchParams();
  if (entry.planId) params.set("plan", entry.planId);
  else if (entry.variantId) params.set("variant", entry.variantId);
  if (entry.audit) params.set("audit", "1");
  const query = params.toString();
  return `/project/${projectId}/export${query ? `?${query}` : ""}`;
}

/** 只取第一个非空值：同一 URL 同时带 plan 与 variant 时，plan 更具体，优先。 */
export function readDeliveryEntry(params: URLSearchParams): DeliveryEntry {
  return {
    planId: (params.get("plan") || "").trim(),
    variantId: (params.get("variant") || "").trim(),
    audit: params.get("audit") === "1",
  };
}

/**
 * 从方案页跳过去时，方案可能还没有 CEP（或只有被取代的旧版）。这句话要说清
 * 「你已经到了正确的地方，只是少了第一步」，而不是让用户对着空面板发呆。
 */
export function variantEntryNotice(variantId: string): string {
  if (!variantId) return "";
  return "已定位到该方案：还没有可交付的 CEP，点『从方案生成 CEP』即可创建后再交付。";
}
