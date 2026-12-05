import { failureDraft, failureDraftText } from "./delivery-failure-draft";
import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 把一条交付任务的检查结果整理成可以整段粘进问题单的纯文本。
 *
 * 界面上的 chip 只能表示「哪一项挂了」，但报问题时需要的是实测值与期望区间，
 * 那些值在 checks[].evidence 里。这里负责把它们摊平成稳定、可 diff 的文本，
 * 并且只做格式化——不查库、不算业务判断。
 */

export interface FailedCheckLine {
  id: string;
  level: string;
  message: string;
  evidence: string | null;
}

export function evidenceText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => evidenceText(item) ?? String(item));
    return items.length === 0 ? null : items.join(", ");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => {
        const text = evidenceText(item);
        return text === null ? null : key + "=" + text;
      })
      .filter((entry): entry is string => entry !== null);
    return entries.length === 0 ? null : entries.join(" ");
  }
  return null;
}

export function failedCheckLines(checks: DeliveryJobViewDto["checks"]): FailedCheckLine[] {
  return checks
    .filter((check) => check.status === "fail")
    .map((check) => ({
      id: check.id,
      level: check.level,
      message: check.message,
      evidence: evidenceText(check.evidence),
    }));
}

export function checkStatusCounts(checks: DeliveryJobViewDto["checks"]): { pass: number; warn: number; fail: number } {
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) {
    if (check.status === "pass") counts.pass += 1;
    else if (check.status === "warn") counts.warn += 1;
    else if (check.status === "fail") counts.fail += 1;
  }
  return counts;
}

const TARGET_LABEL: Record<DeliveryJobViewDto["target"], string> = { mp4: "MP4", jianying: "剪映草稿" };

function shortSha(sha: string): string {
  return sha.slice(0, 16) + (sha.length > 16 ? "…" : "");
}

export function buildCheckReport(job: DeliveryJobViewDto): string {
  const counts = checkStatusCounts(job.checks);
  const failures = failedCheckLines(job.checks);
  const lines: string[] = [];
  lines.push("[CEP 交付检查报告]");
  lines.push("目标: " + TARGET_LABEL[job.target]);
  lines.push("任务: " + job.id);
  lines.push("计划: " + job.editPlanId);
  lines.push("spec: " + shortSha(job.specSha256));
  lines.push(
    "状态: " + job.status + (job.attempt > 0 ? "（第 " + job.attempt + "/" + job.maxAttempts + " 次尝试）" : ""),
  );
  if (job.error) {
    lines.push(
      "错误: " + job.error.code + (job.error.retryable ? " [可重试]" : " [不可重试]") + " — " + job.error.message,
    );
  }
  if (job.timings) {
    lines.push("耗时: 端口 " + job.timings.portMs + "ms · 检查 " + job.timings.qaMs + "ms");
  }
  const draftLine = failureDraftText(failureDraft(job.facts));
  if (draftLine) lines.push("失败时草稿: " + draftLine);
  lines.push("检查: 通过 " + counts.pass + " · 警告 " + counts.warn + " · 失败 " + counts.fail);
  if (failures.length > 0) {
    lines.push("失败项:");
    failures.forEach((failure, index) => {
      lines.push("  " + (index + 1) + ") " + failure.id + " [" + failure.level + "] " + failure.message);
      if (failure.evidence) lines.push("     证据: " + failure.evidence);
    });
  }
  if (job.progress) {
    lines.push("最后阶段: " + job.progress.stage + (job.progress.percent == null ? "" : " " + job.progress.percent + "%"));
  }
  return lines.join("\n");
}

/**
 * 复制内容的兜底：Electron 的 file:// 页面不一定有 navigator.clipboard。
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
