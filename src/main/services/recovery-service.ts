import { getDatabase } from "../database/connection";
import fs from "node:fs";
import { appendTaskEvent } from "./task-service";
import { log, sanitizeLogMessage } from "./logger";

export interface RecoveryReport {
  markedFailed: number;
  orphanPartials: number;
  preservedOutputs: number;
}

export function recoverInterruptedJobs(): RecoveryReport {
  const db = getDatabase();
  const report: RecoveryReport = { markedFailed: 0, orphanPartials: 0, preservedOutputs: 0 };

  const interrupted = db.prepare(
    "SELECT id, output_path, status FROM render_jobs WHERE status IN ('running', 'qa_checking') ORDER BY created_at ASC"
  ).all() as unknown as Array<{ id: string; output_path: string; status: string }>;

  for (const job of interrupted) {
    const outputExists = fs.existsSync(job.output_path);
    const partialExists = fs.existsSync(job.output_path + ".partial");
    if (partialExists) {
      try { fs.unlinkSync(job.output_path + ".partial"); report.orphanPartials++; } catch { /* keep */ }
    }
    const message = outputExists
      ? job.status === "qa_checking"
        ? "应用重启时 QA 中断；遗留输出未确认完成，已标记失败，重试会重新渲染"
        : "应用重启时任务中断；发现遗留输出，未确认为本次结果，已标记失败，重试会重新渲染"
      : "应用重启时任务中断，可重试";
    db.prepare(
      "UPDATE render_jobs SET status = 'failed', progress_stage = 'failed', error_code = 'APP_RESTART', error_message = ?, updated_at = datetime('now') WHERE id = ? AND status NOT IN ('completed','qa_failed','failed','cancelled')"
    ).run(message, job.id);
    appendTaskEvent({
      taskId: job.id,
      eventType: "recovered_failed",
      stage: "failed",
      message: outputExists
        ? `重启恢复：发现遗留输出但无法确认属于本次任务，标记为 failed。${message}`
        : "重启恢复：任务未完成，标记为 failed 可重试",
    });
    report.markedFailed++;
    if (outputExists) report.preservedOutputs++;
    log.info(`恢复任务 ${job.id}: ${sanitizeLogMessage(JSON.stringify(report))}`);
  }

  return report;
}
