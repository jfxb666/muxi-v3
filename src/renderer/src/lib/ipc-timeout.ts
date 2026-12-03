/**
 * IPC 调用的超时与耗时埋点。
 *
 * 为什么放在渲染层：主进程的 handler 大多是同步 SQLite 查询，本身只有毫秒级，
 * 真正会"卡住"的是整次往返（主进程被长任务占住、渲染层排队）。只有从发起到拿回结果
 * 这一段能反映用户实际等待的时间。
 *
 * 目的不是兜底重试，而是让"读不到数据"不再和"没有数据"混在一起：
 * 超时会抛出一条带已等待毫秒数的错误，界面与 Playwright 快照都能直接看到。
 */

export class IpcTimeoutError extends Error {
  readonly label: string;
  readonly elapsedMs: number;
  readonly timeoutMs: number;

  constructor(label: string, elapsedMs: number, timeoutMs: number) {
    super(`${label} 请求超时：已等待 ${elapsedMs}ms，上限 ${timeoutMs}ms`);
    this.name = "IpcTimeoutError";
    this.label = label;
    this.elapsedMs = elapsedMs;
    this.timeoutMs = timeoutMs;
  }
}

export interface InvokeTimeoutOptions {
  /** 超过这个时间就判定为超时并抛 IpcTimeoutError。默认 8000ms。 */
  timeoutMs?: number;
  /** 成功但慢于这个时间时告警（不失败）。默认 1500ms。 */
  slowMs?: number;
  /** 测试注入用。 */
  now?: () => number;
  /** 测试注入用。 */
  warn?: (message: string) => void;
}

export const DEFAULT_IPC_TIMEOUT_MS = 8000;
export const DEFAULT_IPC_SLOW_MS = 1500;

/**
 * 包一层超时。注意：超时后原请求仍然可能返回，必须自己兜住它的 rejection，
 * 否则会在控制台冒出没人处理的 unhandled rejection。
 */
export async function invokeWithTimeout<T>(
  label: string,
  call: () => Promise<T>,
  options: InvokeTimeoutOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS;
  const slowMs = options.slowMs ?? DEFAULT_IPC_SLOW_MS;
  const now = options.now ?? (() => Date.now());
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const startedAt = now();

  const pending = call();
  pending.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new IpcTimeoutError(label, now() - startedAt, timeoutMs));
    }, timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
  });

  try {
    const value = await Promise.race([pending, timeout]);
    const elapsed = now() - startedAt;
    if (elapsed >= slowMs) warn(`[ipc-slow] ${label} 用时 ${elapsed}ms（阈值 ${slowMs}ms）`);
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
