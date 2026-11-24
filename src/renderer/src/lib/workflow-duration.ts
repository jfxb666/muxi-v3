export interface WorkflowStageTiming {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
}

const EMPTY = "—";

/**
 * Formats a stage duration. Running stages use the caller-provided clock, so a
 * local tick can refresh the text without re-reading SQLite; a finished stage
 * stays fixed on its own timestamp. Invalid or missing timestamps render "—".
 */
export function formatWorkflowStageDuration(stage: WorkflowStageTiming, now: number): string {
  if (!stage.startedAt) return EMPTY;
  const start = Date.parse(stage.startedAt);
  if (!Number.isFinite(start)) return EMPTY;
  const finished = stage.finishedAt ? Date.parse(stage.finishedAt) : null;
  const end = finished !== null && Number.isFinite(finished) ? finished : stage.status === "running" && Number.isFinite(now) ? now : null;
  if (end === null || end < start) return EMPTY;
  const seconds = Math.floor((end - start) / 1000);
  return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
}
