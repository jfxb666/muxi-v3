import {
  claimNextDeliveryJob,
  executeDeliveryJob,
  reconcileOrphanDrafts,
  pruneProgressEvents,
  recoverInterruptedDeliveries,
  requeueStaleDeliveries,
  retryDueDeliveries,
} from "./delivery-service";
import { createDefaultDeliveryPorts } from "./delivery-ports";
import type { DeliveryPorts } from "./delivery-service";

/**
 * 交付调度器（SPEC-10 §10–§12 的"谁去跑"）。
 *
 * 为什么需要它：任务行只由用户在 UI 点「开始交付」时创建，但没有任何人负责
 * 认领和推进——任务会永远停在 queued/failed，用户看到的就是"点了没反应"。
 *
 * 约束：
 * - 同一时刻只跑一条（FFmpeg / capcut-cli 都是重活，串行更可预测）；
 * - 一轮最多推进一条，避免长任务把定时器堆住；
 * - 计时器失败只记日志，绝不让异常冒到主进程 uncaughtException。
 */

export interface DeliveryDriverOptions {
  intervalMs?: number;
  log?: { info(message: string): void; error(message: string): void };
  /** 测试注入替身；生产留空即用 ffmpeg / capcut 真端口。 */
  ports?: DeliveryPorts;
}

let timer: NodeJS.Timeout | null = null;
let ticking = false;

export const DEFAULT_DELIVERY_TICK_MS = 3_000;

async function tick(log: DeliveryDriverOptions["log"], ports?: DeliveryPorts): Promise<boolean> {
  if (ticking) return false;
  ticking = true;
  try {
    // 0) 心跳过期的任务先退回队列：进程还活着但子进程卡死的任务，靠启动恢复扫不到。
    const stale = requeueStaleDeliveries();
    if (stale.requeued.length > 0 || stale.exhausted.length > 0) {
      log?.info(`心跳过期：requeued=${stale.requeued.length} exhausted=${stale.exhausted.length}`);
    }
    // 1) 到期的可重试失败先回到队列（退避由 retryDueDeliveries 判断）。
    retryDueDeliveries();
    // 2) 认领一条并跑完；返回 false 表示队列为空。
    const job = claimNextDeliveryJob();
    if (!job) return false;
    const finished = await executeDeliveryJob({ jobId: job.id, ports: ports ?? createDefaultDeliveryPorts() });
    if (finished.status === "failed") {
      log?.info(`交付失败：${job.target} / ${job.id} / ${finished.error?.code ?? "unknown"}`);
    }
    return true;
  } catch (error) {
    log?.error(`交付调度异常：${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    ticking = false;
  }
}

/** 启动即恢复中断任务，然后按固定节拍推进队列。 */
export function startDeliveryDriver(options: DeliveryDriverOptions = {}): { recovered: number; exhausted: number } {
  const log = options.log;
  const recovery = recoverInterruptedDeliveries();
  if (recovery.requeued.length > 0 || recovery.exhausted.length > 0) {
    log?.info(`交付任务重启恢复：requeued=${recovery.requeued.length} exhausted=${recovery.exhausted.length}`);
  }
  // 上一次进程可能死在"草稿已写盘、还没插 draft_exports 行"之间：
  // 这种目录会让下一次同名交付被判"目录已存在"，所以启动时先隔离掉（只改名不删）。
  // 进度事件是遥测，不是审计：跑得越久攒得越多，启动时裁一次就够（§25.108）。
  try {
    const pruned = pruneProgressEvents();
    if (pruned.deleted > 0) log?.info(`裁剪过期进度事件：${pruned.deleted} 条`);
  } catch (error) {
    log?.error(`裁剪进度事件失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const drafts = reconcileOrphanDrafts();
  if (drafts.quarantined.length > 0) {
    log?.info(`隔离上次崩溃遗留的草稿目录：${drafts.quarantined.length} 个`);
  }
  stopDeliveryDriver();
  const intervalMs = Math.max(options.intervalMs ?? DEFAULT_DELIVERY_TICK_MS, 1_000);
  timer = setInterval(() => {
    void tick(log, options.ports);
  }, intervalMs);
  timer.unref?.();
  return { recovered: recovery.requeued.length, exhausted: recovery.exhausted.length };
}

export function stopDeliveryDriver(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** 供测试/手动触发一轮（与定时器共用同一把"串行"锁）。 */
export async function runDeliveryTickOnce(
  log?: DeliveryDriverOptions["log"],
  ports?: DeliveryPorts
): Promise<boolean> {
  return tick(log, ports);
}
