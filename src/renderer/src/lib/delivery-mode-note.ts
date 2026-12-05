import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 重建任务（`mode: "recreate"`）的注记。
 *
 * 「重新生成」不是「重试」：它清空尝试次数、沿用同一份规格与档位，从第 1 次重新开始。两者失败时
 * 的含义完全不同——
 *
 * - 普通任务失败：可能是偶发，重试有意义；
 * - 重建任务在**第 1 次**尝试就失败：同一份规格、同一个环境刚刚试过一次，重试几乎必然再失败。
 *
 * 卡片上原本只有错误码，用户看到「失败」就去点重试，于是拿同样的错误再换一次。这条注记把区别说出来，
 * 并给出不同的第一步：普通失败看错误码，重建失败先看预检与环境项。
 */
export interface ModeNote {
  tone: "info" | "danger";
  text: string;
}

export function recreateNote(job: DeliveryJobViewDto): ModeNote | null {
  if (job.mode !== "recreate") return null;

  if (job.status === "failed") {
    return {
      tone: "danger",
      text: "这条是重建的任务：第 1 次尝试就失败，通常不是偶发——先看预检与环境项，再决定要不要重建一次。",
    };
  }

  if (job.status === "queued" || job.status === "running" || job.status === "verifying") {
    return {
      tone: "info",
      text: `重建任务（第 ${job.attempt}/${job.maxAttempts} 次尝试）：规格与档位与原任务相同，尝试次数从头计。`,
    };
  }

  // 成功或取消：结果本身已经说明一切，再贴一句「这是重建的」只是噪音。
  return null;
}
