import { getDatabase } from "../database/connection";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ffprobeMedia } from "../media/ffmpeg";
import { appendTaskEvent } from "./task-service";
import { log, sanitizeLogMessage } from "./logger";

export interface ExportRecordRow {
  id: string;
  project_id: string;
  render_job_id: string;
  variant_id: string | null;
  source_path: string;
  target_path: string;
  file_name: string;
  format: string;
  params_json: string | null;
  status: string;
  file_size_bytes: number | null;
  content_hash: string | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface ExportCandidateRow {
  render_job_id: string;
  project_id: string;
  output_path: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  variant_id: string | null;
  variant_title: string | null;
  batch_name: string | null;
  qa_status: string | null;
  approval_decision: string | null;
  file_size_bytes: number | null;
  exported_at: string | null;
  export_path: string | null;
}

export interface ExportInput {
  renderJobId: string;
  targetDir: string;
  fileName: string;
  overwrite?: boolean;
}

export function listExportCandidates(projectId: string): ExportCandidateRow[] {
  const db = getDatabase();
  return db.prepare(
    `SELECT rj.id AS render_job_id, rj.project_id, rj.output_path, rj.status, rj.created_at,
            rj.updated_at AS completed_at, rj.variant_id, v.title AS variant_title, b.name AS batch_name,
            (SELECT overall_status FROM qa_reports q WHERE q.render_job_id = rj.id ORDER BY q.created_at DESC LIMIT 1) AS qa_status,
            (SELECT decision FROM approvals a WHERE a.render_job_id = rj.id ORDER BY a.created_at DESC LIMIT 1) AS approval_decision,
            (SELECT file_size_bytes FROM export_records e WHERE e.render_job_id = rj.id AND e.status = 'exported' ORDER BY e.created_at DESC LIMIT 1) AS file_size_bytes,
            (SELECT completed_at FROM export_records e WHERE e.render_job_id = rj.id AND e.status = 'exported' ORDER BY e.created_at DESC LIMIT 1) AS exported_at,
            (SELECT target_path FROM export_records e WHERE e.render_job_id = rj.id AND e.status = 'exported' ORDER BY e.created_at DESC LIMIT 1) AS export_path
       FROM render_jobs rj
       LEFT JOIN variants v ON v.id = rj.variant_id
       LEFT JOIN batches b ON b.id = rj.batch_id
      WHERE rj.project_id = ? AND rj.status = 'completed'
      ORDER BY rj.created_at DESC`
  ).all(projectId) as unknown as ExportCandidateRow[];
}

export function listExportRecords(projectId: string, limit = 50): ExportRecordRow[] {
  const db = getDatabase();
  return db.prepare(
    "SELECT * FROM export_records WHERE project_id = ? ORDER BY created_at DESC LIMIT ?"
  ).all(projectId, limit) as unknown as ExportRecordRow[];
}

function sanitizeFileName(raw: string, extension: string): string {
  const base = path.basename(raw.trim() || "成片");
  const withoutExtension = base.toLowerCase().endsWith(extension)
    ? base.slice(0, -extension.length)
    : base;
  const cleaned = withoutExtension.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "成片";
  return `${cleaned}${extension}`;
}

export async function exportRender(input: ExportInput): Promise<ExportRecordRow> {
  const db = getDatabase();
  const job = db.prepare(
    `SELECT rj.*, rj.project_id FROM render_jobs rj WHERE rj.id = ?`
  ).get(input.renderJobId) as
    | { id: string; project_id: string; output_path: string; status: string; variant_id: string | null }
    | undefined;
  if (!job) throw new Error("渲染任务不存在");
  if (job.status !== "completed") throw new Error(`渲染未完成（当前状态: ${job.status}），不能导出`);
  if (!fs.existsSync(job.output_path)) throw new Error("渲染成片文件不存在，请重新渲染");

  const qa = db.prepare(
    "SELECT overall_status FROM qa_reports WHERE render_job_id = ? ORDER BY created_at DESC LIMIT 1"
  ).get(job.id) as { overall_status: string } | undefined;
  if (!qa) throw new Error("缺少 QA 记录，不能导出");
  if (qa.overall_status === "failed") throw new Error("QA 未通过，不能导出");

  const approval = db.prepare(
    "SELECT decision FROM approvals WHERE render_job_id = ? ORDER BY created_at DESC LIMIT 1"
  ).get(job.id) as { decision: string } | undefined;
  if (!approval) throw new Error("尚未人工批准，不能导出");
  if (approval.decision !== "approved") throw new Error("人工审核未通过（最近一次为驳回），不能导出");

  const targetDir = path.resolve(input.targetDir.trim());
  if (!fs.existsSync(targetDir)) throw new Error(`导出目录不存在: ${targetDir}`);
  if (!fs.statSync(targetDir).isDirectory()) throw new Error(`导出路径不是目录: ${targetDir}`);

  const extension = path.extname(job.output_path).toLowerCase() || ".mp4";
  const fileName = sanitizeFileName(input.fileName, extension);
  const targetPath = path.join(targetDir, fileName);
  if (fs.existsSync(targetPath) && !input.overwrite) {
    throw new Error(`目标文件已存在: ${targetPath}；请改名或勾选覆盖`);
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO export_records (id, project_id, render_job_id, variant_id, source_path, target_path, file_name, format, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'exporting')`
  ).run(id, job.project_id, job.id, job.variant_id, job.output_path, targetPath, fileName, extension.replace(".", ""));
  appendTaskEvent({ taskId: job.id, eventType: "export_started", stage: "exporting", message: `开始导出到 ${targetPath}` });

  try {
    fs.copyFileSync(job.output_path, targetPath);
    const stat = fs.statSync(targetPath);
    if (stat.size <= 0) throw new Error("导出文件大小为 0");
    await ffprobeMedia(targetPath);

    const hash = createHash("sha256");
    const stream = fs.createReadStream(targetPath, { highWaterMark: 4 * 1024 * 1024 });
    for await (const chunk of stream) hash.update(chunk as Buffer);
    const digest = hash.digest("hex");

    db.prepare(
      `UPDATE export_records SET status = 'exported', file_size_bytes = ?, content_hash = ?,
         completed_at = datetime('now') WHERE id = ?`
    ).run(stat.size, digest, id);
    appendTaskEvent({
      taskId: job.id, eventType: "export_completed", stage: "exported", progress: 100,
      message: `导出完成：${targetPath}`, payloadSafe: { exportId: id, size: stat.size },
    });
    return db.prepare("SELECT * FROM export_records WHERE id = ?").get(id) as unknown as ExportRecordRow;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch { /* keep */ }
    db.prepare(
      "UPDATE export_records SET status = 'failed', error_message = ? WHERE id = ?"
    ).run(message.slice(0, 1000), id);
    appendTaskEvent({ taskId: job.id, eventType: "export_failed", stage: "failed", message: message.slice(0, 500) });
    log.warn(`导出失败: ${sanitizeLogMessage(message)}`);
    throw new Error(`导出失败: ${message}`);
  }
}
