import type { DeliveryDiagnosticsDto } from "../../../shared/schemas/delivery-ipc";

type DiagnosticEvent = DeliveryDiagnosticsDto["events"][number];

/**
 * 把事件表读成人话。
 *
 * 诊断包是给「出了事要讲清楚」用的：JSON 交给我们自己看，用户看到的应该是
 * 「第 3 步 · 渲染到一半失败」这种句子。顺序一律按 `seq`（写入顺序），
 * 因为同一次交付里大部分事件时间戳相同。
 */

export interface TimelineLine {
  step: number;
  kind: string;
  text: string;
  at: string;
  /** 距上一步的毫秒数；首条、时间不可解析或时钟回拨时为 null。 */
  gapMs: number | null;
  /** 间隔超过阈值：真正卡住的往往是「某一步等了很久」，而不是最后的错误码。 */
  slow: boolean;
}

const KIND_LABEL: Record<string, string> = {
  created: "任务已创建",
  claimed: "开始执行",
  progress: "渲染进度",
  verifying: "进入校验",
  succeeded: "交付成功",
  failed: "交付失败",
  cancelled: "已取消",
  retry_scheduled: "已安排重试",
  recovered_interrupted: "启动时恢复中断任务",
  orphan_draft_quarantined: "隔离了遗留草稿目录",
  orphan_quarantine_failed: "隔离遗留草稿失败",
  quarantine_skipped: "跳过隔离",
  quarantined_draft: "隔离了重复草稿",
  recreate_requested: "重建交付",
  artifact_projection_skipped: "未并入渲染记录",
  artifact_written: "产物已落盘",
};

function payloadOf(event: DiagnosticEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === "object" ? (event.payload as Record<string, unknown>) : {};
}

export function describeDiagnosticEvent(event: DiagnosticEvent): string {
  const label = KIND_LABEL[event.kind] ?? event.kind;
  const payload = payloadOf(event);

  if (event.kind === "progress") {
    const stage = typeof payload.stage === "string" ? payload.stage : "rendering";
    const percent = typeof payload.percent === "number" ? ` ${Math.round(payload.percent)}%` : "";
    return `${label}（${stage}${percent}）`;
  }
  if (event.kind === "failed") {
    const code = typeof payload.code === "string" ? payload.code : null;
    return code ? `${label}：${code}` : label;
  }
  if (event.kind === "retry_scheduled") {
    const attempt = typeof payload.attempt === "number" ? `，第 ${payload.attempt} 次` : "";
    return `${label}${attempt}`;
  }
  if (event.kind === "recovered_interrupted") {
    // 恢复事件带了崩溃时卡在哪一步（§26.102）：没有进度就不加括号，不编「渲染到 0%」。
    const stage = typeof payload.stage === "string" ? payload.stage : null;
    const percent = typeof payload.percent === "number" ? ` ${Math.round(payload.percent)}%` : "";
    return stage ? `${label}（崩在 ${stage}${percent}）` : label;
  }
  if (event.kind === "created") {
    const targets = Array.isArray(payload.targets) ? payload.targets.join(" + ") : null;
    return targets ? `${label}（${targets}）` : label;
  }
  return label;
}

/**
 * 采样展示：步数推进的编号必须来自 `seq` 的位置，而不是数组下标——
 * 窗口截断后下标会从 1 重新开始，那会把「第 87 步」显示成「第 1 步」。
 */
/** 默认的「慢」阈值：一步超过 10 秒，用户就会开始怀疑它卡死了。 */
export const SLOW_STEP_MS = 10_000;

function timeOf(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function timelineLines(
  events: DiagnosticEvent[],
  options: { limit?: number; slowStepMs?: number } = {},
): TimelineLine[] {
  const limit = options.limit ?? 40;
  const slowStepMs = options.slowStepMs ?? SLOW_STEP_MS;
  const order = (event: DiagnosticEvent) => event.seq;
  const sorted = [...events].sort((left, right) => order(left) - order(right));
  const base = sorted.length > 0 ? sorted[0]!.seq : 0;

  // 先算整条序列的间隔，再截窗口：否则截断后的第一条会是「没有上一步」，
  // 而它恰恰可能是最慢的那一步。
  const withGaps = sorted.map((event, index) => {
    const previous = index > 0 ? timeOf(sorted[index - 1]!.at) : null;
    const current = timeOf(event.at);
    const raw = previous === null || current === null ? null : current - previous;
    // 时钟回拨会得到负值；那不是「很快」，是没有可信间隔。
    const gapMs = raw !== null && raw >= 0 ? raw : null;
    return { event, gapMs, slow: gapMs !== null && gapMs > slowStepMs };
  });

  return withGaps.slice(-limit).map(({ event, gapMs, slow }) => ({
    step: event.seq - base + 1,
    kind: event.kind,
    text: describeDiagnosticEvent(event),
    at: event.at,
    gapMs,
    slow,
  }));
}
