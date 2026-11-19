import { getDatabase } from "../database/connection";
import fs from "node:fs";
import { appendTaskEvent } from "./task-service";
import { log, sanitizeLogMessage } from "./logger";

export interface RecoveryReport {
  recoveredToQueued: number;
  markedFailed: number;
  orphanPartials: number;
}

export function recoverInterruptedJobs(): RecoveryReport {
  const db = getDatabase();
  const report: RecoveryReport = { recoveredToQueued: 0, markedFailed: 0, orphanPartials: 0 };

  const interrupted = db.prepare(
    "SELECT id, output_path, status FROM render_jobs WHERE status IN ('running', 'qa_checking') ORDER BY created_at ASC"
  ).all() as unknown as Array<{ id: string; output_path: string; status: string }>;

  for (const job of interrupted) {
    const outputExists = fs.existsSync(job.output_path);
    const partialExists = fs.existsSync(job.output_path + ".partial");
    if (partialExists) {
      try { fs.unlinkSync(job.output_path + ".partial"); report.orphanPartials++; } catch { /* keep */ }
    }
    if (outputExists && job.status === "qa_checking") {
      db.prepare("UPDATE render_jobs SET status = 'completed', progress_stage = 'done', progress_percent = 100, updated_at = datetime('now') WHERE id = ?").run(job.id);
      appendTaskEvent({ taskId: job.id, eventType: "recovered", stage: "done", message: "重启恢复：渲染完成但 QA 中断，标记为 completed" });
      report.recoveredToQueued++;
    } else if (outputExists) {
      db.prepare("UPDATE render_jobs SET status = 'completed', progress_stage = 'done', progress_percent = 100, updated_at = datetime('now') WHERE id = ?").run(job.id);
      appendTaskEvent({ taskId: job.id, eventType: "recovered", stage: "done", message: "重启恢复：输出文件已存在，标记为 completed" });
      report.recoveredToQueued++;
    } else {
      db.prepare(
        "UPDATE render_jobs SET status = 'failed', progress_stage = 'failed', error_code = 'APP_RESTART', error_message = '应用重启时任务中断，可重试', updated_at = datetime('now') WHERE id = ?"
      ).run(job.id);
      appendTaskEvent({ taskId: job.id, eventType: "recovered_failed", stage: "failed", message: "重启恢复：任务未完成，标记为 failed 可重试" });
      report.markedFailed++;
    }
    log.info(`恢复任务 ${job.id}: ${sanitizeLogMessage(JSON.stringify(report))}`);
  }

  return report;
}
