/**
 * 诊断包的可读摘要（§26.68）。
 *
 * 诊断包是发给别人看的东西。事件流说明「发生了什么」，但收到包的人第一眼要的是
 * 「失败在哪、下一步做什么」。这段摘要由服务端用与界面相同的文案表生成，
 * 避免「以界面为准」与「以诊断包为准」两套说法。
 */

import { DELIVERY_ERROR_COPY, type DeliveryErrorCopy } from "./delivery-copy";
import type { DeliveryErrorCode } from "./schemas/delivery-ipc";
import { failureDraftText, type FailureDraftFacts } from "./draft-failure";

export interface DiagnosticsSummaryInput {
  status: string;
  errorCode: string | null;
  environment: { id: string; label: string } | null;
  failureDraft: FailureDraftFacts | null;
  lastPreflight: { state: string; headline: string } | null;
  lastReclaimAt: string | null;
}

export interface DiagnosticsSummary {
  /** 一句话：这次是什么结局。 */
  headline: string;
  /** 下一步该做什么；成功时为 null（没有下一步）。 */
  next: string | null;
  /** 补证：草稿现场、刚清理过、预检结论过期等。 */
  facts: string[];
}

function copyOf(code: string | null): DeliveryErrorCopy | null {
  if (!code) return null;
  return (DELIVERY_ERROR_COPY as Record<string, DeliveryErrorCopy>)[code] ?? null;
}

export function diagnosticsSummary(input: DiagnosticsSummaryInput): DiagnosticsSummary {
  const succeeded = input.status === "succeeded";
  const copy = copyOf(input.errorCode);
  const headline = succeeded
    ? "交付成功"
    : copy
      ? "交付失败：" + copy.title
      : "交付以「" + input.status + "」结束" + (input.errorCode ? "（" + input.errorCode + "）" : "");

  const nextParts: string[] = [];
  if (!succeeded) {
    if (copy) nextParts.push(copy.hint);
    if (input.environment) nextParts.push("先处理环境项「" + input.environment.label + "」");
  }

  const facts: string[] = [];
  const draft = failureDraftText(input.failureDraft);
  if (draft) facts.push(draft);
  if (input.lastReclaimAt && !succeeded) facts.push("本项目最近清理过产物（" + input.lastReclaimAt + "），产物「不见了」先看这条");
  if (input.lastPreflight && input.lastPreflight.state === "stale") {
    facts.push("上一次预检结论已过期，卡住的项可能已经变了");
  }
  if (input.lastPreflight && input.lastPreflight.state === "blocked" && !succeeded) {
    facts.push("预检当时就判为不可交付：" + input.lastPreflight.headline);
  }

  return { headline, next: nextParts.length > 0 ? nextParts.join("；") : null, facts };
}
