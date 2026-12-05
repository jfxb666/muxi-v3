/**
 * 从「有几条渲染失败」跳到「那一条」（§26.55）。
 *
 * 提示说「渲染失败 2 条」之后，用户还得自己在列表里找是哪两条；列表默认按更新时间排，
 * 失败的任务可能已经在第二屏。这里给第一个该看的那条：最近失败的、还没被取消的。
 */
export interface RenderFailureLike {
  id: string;
  status: string;
  updated_at?: string | null;
  created_at?: string | null;
}

/** 与任务页顶部「失败 / 取消」统计同一口径。 */
export const RENDER_FAILURE_STATUSES = ["failed", "qa_failed"] as const;

function stampOf(task: RenderFailureLike): string {
  return task.updated_at || task.created_at || "";
}

/**
 * 最近一条失败（同时间戳时保持原顺序，不靠 id 排序）。
 * 取消不算：取消是用户的决定，不是需要修的失败。
 */
export function firstFailedRender<T extends RenderFailureLike>(tasks: T[]): T | null {
  const failed = tasks.filter((task) => (RENDER_FAILURE_STATUSES as readonly string[]).includes(task.status));
  if (failed.length === 0) return null;
  let best = failed[0];
  for (const task of failed.slice(1)) {
    if (stampOf(task) > stampOf(best)) best = task;
  }
  return best;
}

export function renderFocusText(task: RenderFailureLike | null): string {
  if (!task) return "";
  if (task.status === "qa_failed") return "跳到最近一条 QA 未通过的渲染任务";
  return "跳到最近一条渲染失败的任务";
}
