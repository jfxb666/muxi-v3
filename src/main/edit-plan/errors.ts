/**
 * SPEC-10：CEP 与双交付统一错误码。
 *
 * 只有这里列出的 code 才是"契约内"失败；其他异常的 code 是 `internal_error`，
 * 由 IPC 层统一收敛（不让调用方依赖 Node 错误文本）。
 */
export type DeliveryErrorCode =
  | "spec_invalid"
  | "unsupported_schema"
  | "source_missing"
  | "source_hash_mismatch"
  | "budget_exceeded"
  | "ffmpeg_exit"
  | "io_transient"
  | "disk_full"
  | "capcut_spawn_failed"
  | "capcut_lint_failed"
  | "capcut_unsupported_library"
  | "recovered_interrupted"
  | "qa_failed"
  | "qa_timeout"
  | "locked_plan_immutable"
  | "not_retryable"
  | "attempts_exhausted"
  | "plan_not_found"
  | "delivery_not_found"
  | "invalid_state"
  | "invalid_input"
  | "preflight_failed"
  | "preflight_needs_ack"
  | "project_missing"
  | "draft_name_invalid"
  | "internal_error";

/**
 * 可重试 = 同一输入重跑有实际概率改变结果（进程独占、IO 抖动、剪映未启动）。
 * 素材缺失、预算超限、片段非法这类"重跑一定一样"的错误必须不可重试，
 * 否则会把用户的时间浪费在必然失败的重试上。
 */
const RETRYABLE_CODES = new Set<DeliveryErrorCode>([
  "io_transient",
  // QA 失败多数是时长漂移/编码抖动，重跑一次可能就过；§17.3 把它标为可重试。
  // 代价：重试仍消耗 attempt，最多 3 次；用户想彻底重来用 recreate。
  "qa_failed",
  "ffmpeg_exit",
  "capcut_spawn_failed",
  "capcut_lint_failed",
  "recovered_interrupted",
]);

export function isRetryableCode(code: DeliveryErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}

export interface DeliveryErrorDetails {
  [key: string]: unknown;
}

export class DeliveryError extends Error {
  readonly code: DeliveryErrorCode;
  readonly retryable: boolean;
  readonly details?: DeliveryErrorDetails;

  constructor(code: DeliveryErrorCode, message: string, details?: DeliveryErrorDetails) {
    super(message);
    this.name = "DeliveryError";
    this.code = code;
    this.retryable = isRetryableCode(code);
    this.details = details;
  }
}

/**
 * 把任意 throw 收敛成 IPC/任务行可持久化的稳定结构。
 * 非 DeliveryError 一律 internal_error 且不可重试——不把底层异常文本当契约。
 */
export function toDeliveryError(error: unknown): {
  code: DeliveryErrorCode;
  message: string;
  retryable: boolean;
  details?: DeliveryErrorDetails;
} {
  if (error instanceof DeliveryError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      details: error.details,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: "internal_error", message, retryable: false };
}

/**
 * 跨平台路径比较的归一化（不涉及安全判断，只服务于"同一路径只能属于一个 plan"这条唯一约束）。
 * Windows 下 C:\A 与 c:\a 指向同一目录，比较草稿路径时必须先折叠大小写与分隔符。
 */
export function normalizePathForCompare(input: string): string {
  const unified = input.replace(/\\/g, "/").replace(/\/+$/g, "");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}
