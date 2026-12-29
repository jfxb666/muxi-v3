import type { WorkflowErrorCode } from "./workflow-state";

export type { WorkflowErrorCode } from "./workflow-state";

export interface UiErrorDto {
  code: WorkflowErrorCode | "unknown";
  safeMessage: string;
  diagnosticId: string;
  retryable: boolean;
}

/** Shared by main, preload and renderer. Never import Node or Electron here. */
export function redactUiMessage(text: string): string {
  return text
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/gi, "[REDACTED]")
    .replace(/\b(?:(?:proxy-)?authorization|(?:set-)?cookie)["']?\s*[:=][^\r\n]*/gi, "[REDACTED]")
    .replace(/\b(Bearer[ \t]+)[\w.~+/=-]+/gi, "$1[REDACTED]")
    .replace(/\b(?:(?:sk|rk|pk)[-_]|ghp_|AIza)[\w-]+/gi, "[REDACTED]")
    .replace(
      /(\b(?:password|passwd|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|(?:client[_-]?)?secret)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;，；。]+)/gi,
      "$1[REDACTED]",
    );
}

/** Match specific causes before broad terms like 质量, 剪映 and 路径. */
export function inferUiErrorCode(message: string): UiErrorDto["code"] {
  if (/云端.*授权|cloud.*authori[sz]/i.test(message)) return "cloud_authorization_unconfirmed";
  if (/取消|预算|限额|配额|cancel|budget|quota/i.test(message)) return "task_failed";
  if (/超时|稍后重试|暂时不可用|timed?\s*out|ETIMEDOUT|ECONNRESET|temporarily unavailable/i.test(message)) {
    return "task_failed_recoverable";
  }
  if (/版本.*(?:过期|变化|不一致)|项目已(?:经)?更新|stale.*revision|revision.*(?:stale|mismatch)/i.test(message)) {
    return "revision_stale";
  }
  if (/覆盖|(?:路径|目录|文件).*(?:冲突|已存在|越界)|overwrite|path conflict|already exists|EEXIST/i.test(message)) {
    return "output_path_conflict";
  }
  if (/(?:没有|无可用|未选择|未选中|缺少).*(?:成片|片段)|(?:成片|片段)为空|no clips/i.test(message)) return "no_clips";
  if (/重复|复用|相同|同一|不唯一|duplicat|reused/i.test(message)) {
    if (/开头|开场|opening/i.test(message)) return "duplicate_opening";
    if (/结尾|片尾|ending/i.test(message)) return "duplicate_ending";
  }
  if (/接缝|换源异常|seam/i.test(message)) return "seam_anomaly";
  if (/未(?:完成)?(?:体检|质检)|未经检查|unchecked/i.test(message)) return "quality_unchecked";
  if (/(?:质量|体检|质检|quality).*(?:警告|提醒|warning)/i.test(message)) return "quality_warning";
  if (/质量|红线|体检|质检|重复|quality/i.test(message)) return "quality_redline";
  if (/剪映|jianying|capcut/i.test(message)) return "jianying_unavailable";
  if (/环境|ffmpeg|ffprobe|whisper|ocr|environment/i.test(message)) return "environment_missing";
  if (/目录|路径|素材|源文件|找不到|ENOENT|directory|\bpath\b|source|file not found/i.test(message)) return "source_missing";
  if (/任务失败|task failed/i.test(message)) return "task_failed";
  return "unknown";
}

export function toSafeUiError(
  err: unknown,
  ctx: Partial<Pick<UiErrorDto, "code" | "retryable" | "diagnosticId">> = {},
): UiErrorDto {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "未知错误";
  const safeMessage = redactUiMessage(message);
  const code = ctx.code ?? inferUiErrorCode(safeMessage);
  return {
    code,
    safeMessage,
    diagnosticId: ctx.diagnosticId ?? `diag_${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    retryable: ctx.retryable ?? (code === "task_failed_recoverable"),
  };
}
