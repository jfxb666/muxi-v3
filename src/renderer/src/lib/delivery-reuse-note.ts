/**
 * 「开始交付」的返回值怎么讲给用户听（SPEC-10 §25.121）。
 *
 * 后端现在会区分两种命中同一 `deliveryKey` 的情况：产物还在就复用（`reused`），
 * 产物丢了才重做（`revived`）。但返回值里只有 id，用户看不到——于是「明明成功过，
 * 怎么又在跑」变成一次凭空的信任消耗。
 *
 * 三件事必须说清楚：
 *
 * 1. 复用了几项（省下的是一次几分钟的渲染，值得让人知道）；
 * 2. 有几项被重做，以及**为什么**（产物不在磁盘上，不是执行失败）；
 * 3. 什么都没发生时不说话——每次点按钮都弹一句「已复用 0 项」是噪音。
 */
export interface ReuseOutcome {
  reused?: string[];
  revived?: string[];
}

export interface ReuseNote {
  text: string;
  tone: "neutral" | "warning";
}

export function reuseNote(outcome: ReuseOutcome): ReuseNote | null {
  const reused = outcome.reused?.length ?? 0;
  const revived = outcome.revived?.length ?? 0;
  if (reused === 0 && revived === 0) return null;

  if (revived > 0 && reused > 0) {
    return { text: `复用 ${reused} 项产物；${revived} 项产物已不在磁盘上，已重新排队`, tone: "warning" };
  }
  if (revived > 0) {
    return { text: `${revived} 项产物已不在磁盘上，已重新排队（不是执行失败）`, tone: "warning" };
  }
  return { text: `复用 ${reused} 项已完成的产物，没有重新渲染`, tone: "neutral" };
}

/**
 * 队列行上的「重做」标记：`mode='recreate'` 的任务是从旧产物上复活的，
 * 不标出来会被当成「又一次普通的失败重试」。
 */
export function recreateMark(job: { mode?: string; status?: string }): string | null {
  if (job.mode !== "recreate") return null;
  if (job.status === "queued" || job.status === "running" || job.status === "verifying") return "重做";
  return null;
}
