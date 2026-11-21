// 任务状态的渲染端口径（B-03）：
// 与主进程 task-service.ts 的 ACTIVE_STATUSES 保持一致——
// 进行中 = queued（排队）/ running（渲染中）/ qa_checking（QA 检查）/ paused（暂停）。
// 该集合在此显式列举并配有单测，主进程口径变化时此处必须同步。

export const ACTIVE_TASK_STATUSES = ["queued", "running", "qa_checking", "paused"] as const;

export interface TaskStatusRow {
  status: string;
}

export function countRunningTasks(rows: TaskStatusRow[] | null | undefined): number {
  if (!rows) return 0;
  return rows.filter((row) => (ACTIVE_TASK_STATUSES as readonly string[]).includes(row.status)).length;
}
