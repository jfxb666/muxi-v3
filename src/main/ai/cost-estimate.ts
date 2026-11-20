export interface PriceConfig {
  inputPricePerMillion: number | null;
  outputPricePerMillion: number | null;
}

export interface TokenEstimate {
  inputTokens: number;
  outputTokens: number;
}

export interface CostRange {
  minUsd: number;
  maxUsd: number;
  missingPrices: string[];
}

export function estimateTokensFromChars(chars: number): number {
  return Math.max(1, Math.ceil(Math.max(0, chars) / 3));
}

/** 粗略 token 估算：输入按字符数折算，输出按目标候选数折算。 */
export function estimateRequestTokens(inputChars: number, targetCount: number): TokenEstimate {
  const candidates = Math.max(1, Math.min(20, Math.round(targetCount)));
  return {
    inputTokens: estimateTokensFromChars(inputChars),
    outputTokens: Math.max(120, Math.round(candidates * 140 + 160)),
  };
}

/**
 * 成本区间估算。价格为“每百万 token 的美元单价”；缺失的价格按 0 计并在 missingPrices 中列出。
 * 没有设置任何价格时返回 null，避免展示伪精确金额。
 */
export function estimateCostRange(tokens: TokenEstimate, prices: PriceConfig): CostRange | null {
  const hasInput = prices.inputPricePerMillion !== null && Number.isFinite(prices.inputPricePerMillion);
  const hasOutput = prices.outputPricePerMillion !== null && Number.isFinite(prices.outputPricePerMillion);
  if (!hasInput && !hasOutput) return null;

  const inputCost = hasInput ? (tokens.inputTokens / 1_000_000) * prices.inputPricePerMillion! : 0;
  const outputCost = hasOutput ? (tokens.outputTokens / 1_000_000) * prices.outputPricePerMillion! : 0;
  const expected = inputCost + outputCost;
  const missingPrices: string[] = [];
  if (!hasInput) missingPrices.push("输入单价未设置");
  if (!hasOutput) missingPrices.push("输出单价未设置");

  return {
    minUsd: Math.round(expected * 0.7 * 10_000) / 10_000,
    maxUsd: Math.round(expected * 1.3 * 10_000) / 10_000,
    missingPrices,
  };
}

export function computeActualCost(
  inputTokens: number | null,
  outputTokens: number | null,
  prices: PriceConfig
): number | null {
  if (inputTokens === null && outputTokens === null) return null;
  const hasInput = prices.inputPricePerMillion !== null && Number.isFinite(prices.inputPricePerMillion);
  const hasOutput = prices.outputPricePerMillion !== null && Number.isFinite(prices.outputPricePerMillion);
  if (!hasInput && !hasOutput) return null;
  const inputCost = hasInput && inputTokens !== null ? (inputTokens / 1_000_000) * prices.inputPricePerMillion! : 0;
  const outputCost = hasOutput && outputTokens !== null ? (outputTokens / 1_000_000) * prices.outputPricePerMillion! : 0;
  return Math.round((inputCost + outputCost) * 1_000_000) / 1_000_000;
}
