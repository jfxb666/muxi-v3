import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ffmpegRenderClip } from "../media/ffmpeg";
import { runQaChecks, type QaResult } from "../media/qa";
import { getClipById } from "./clip-service";
import { getAssetById } from "./asset-service";
import { getProjectById } from "./project-service";
import { appendTaskEvent, newTaskId } from "./task-service";
import { log, sanitizeLogMessage } from "./logger";

export interface StartRenderInput {
  clipId: string;
  outputDir?: string;
}

export interface RenderJobRow {
  id: string;
  clip_id: string;
  project_id: string;
  output_path: string;
  preset: string;
  status: string;
  progress_stage: string;
  progress_percent: number;
  error_code: string | null;
  error_message: string | null;
  ffmpeg_command: string | null;
  checkpoint_ref: string | null;
  created_at: string;
  updated_at: string;
}

const activeRenders = new Map<string, AbortController>();

const pendingQueue: Array<{ jobId: string; clipId: string; inputPath: string; outputPath: string; startMs: number; endMs: number }> = [];
let processing = false;

export function startVariantRender(input: {
  projectId: string;
  batchId: string;
  variantId: string;
  outputDir?: string;
}): RenderJobRow {
  const db = getDatabase();
  const variant = db.prepare("SELECT * FROM variants WHERE id = ?").get(input.variantId) as
    | { id: string; batch_id: string; title: string }
    | undefined;
  if (!variant) throw new Error(`方案不存在: ${input.variantId}`);

  const segments = db.prepare(
    "SELECT vs.*, c.asset_id, c.start_ms AS cand_start, c.end_ms AS cand_end FROM variant_segments vs JOIN candidates c ON c.id = vs.candidate_id WHERE vs.variant_id = ? ORDER BY vs.order_index ASC"
  ).all(input.variantId) as unknown as Array<{ candidate_id: string; asset_id: string; cand_start: number; cand_end: number }>;
  if (segments.length === 0) throw new Error("方案没有片段");

  const project = getProjectById(input.projectId);
  if (!project) throw new Error(`项目不存在: ${input.projectId}`);

  const outputDir = input.outputDir || path.join(project.root_path, "renders", input.batchId);
  fs.mkdirSync(outputDir, { recursive: true });

  const firstSegment = segments[0];
  const asset = getAssetById(firstSegment.asset_id);
  if (!asset) throw new Error(`素材不存在: ${firstSegment.asset_id}`);

  let clipId = firstSegment.candidate_id;
  const existingClip = db.prepare("SELECT id FROM clips WHERE id = ?").get(clipId);
  if (!existingClip) {
    clipId = `clip_${firstSegment.candidate_id}`;
    const hasDerivedClip = db.prepare("SELECT id FROM clips WHERE id = ?").get(clipId);
    if (!hasDerivedClip) {
      db.prepare(
        "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status) VALUES (?, ?, ?, ?, ?, ?, 'derived')"
      ).run(clipId, firstSegment.asset_id, input.projectId, `variant_${input.variantId.slice(0, 8)}`, firstSegment.cand_start, firstSegment.cand_end);
    }
  }

  const baseName = (variant.title || input.variantId.slice(0, 8)).replace(/[/\\:*?"<>|]/g, "_");
  let outputPath = path.join(outputDir, `${baseName}.mp4`);
  let counter = 1;
  while (fs.existsSync(outputPath)) {
    outputPath = path.join(outputDir, `${baseName}_${counter}.mp4`);
    counter++;
  }

  const jobId = newTaskId();
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, variant_id, batch_id)
     VALUES (?, ?, ?, ?, 'queued', 'queued', ?, ?)`
  ).run(jobId, clipId, input.projectId, outputPath, input.variantId, input.batchId);
  appendTaskEvent({ taskId: jobId, eventType: "queued", stage: "queued", message: "批量渲染任务已排队" });

  enqueueRender({
    jobId,
    clipId,
    inputPath: asset.source_path,
    outputPath,
    startMs: firstSegment.cand_start,
    endMs: firstSegment.cand_end,
  });

  return getRenderJobById(jobId)!;
}

function enqueueRender(item: { jobId: string; clipId: string; inputPath: string; outputPath: string; startMs: number; endMs: number }): void {
  pendingQueue.push(item);
  processQueue();
}

function processQueue(): void {
  if (processing) return;
  const next = pendingQueue.shift();
  if (!next) return;
  processing = true;

  const controller = new AbortController();
  activeRenders.set(next.jobId, controller);
  const db = getDatabase();
  db.prepare("UPDATE render_jobs SET status = 'running', progress_stage = 'rendering', updated_at = datetime('now') WHERE id = ?").run(next.jobId);
  appendTaskEvent({ taskId: next.jobId, eventType: "started", stage: "rendering", progress: 0 });

  executeVariantRender(next, controller.signal)
    .catch((err) => {
      log.error(`批量渲染异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
    })
    .finally(() => {
      activeRenders.delete(next.jobId);
      processing = false;
      setImmediate(processQueue);
    });
}

async function executeVariantRender(
  item: { jobId: string; clipId: string; inputPath: string; outputPath: string; startMs: number; endMs: number },
  signal: AbortSignal
): Promise<void> {
  const db = getDatabase();
  const partialPath = item.outputPath + ".partial";

  const updateJob = (fields: Partial<RenderJobRow>) => {
    const sets = Object.keys(fields).map((k) => `${k} = ?`).join(", ");
    db.prepare(`UPDATE render_jobs SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(fields), item.jobId);
  };

  try {
    const result = await ffmpegRenderClip({
      inputPath: item.inputPath,
      outputPath: partialPath,
      startMs: item.startMs,
      endMs: item.endMs,
      signal,
      onProgress: (pct) => updateJob({ progress_percent: Math.round(pct * 10) / 10 }),
    });
    fs.renameSync(partialPath, item.outputPath);

    const qaResult = await runQaChecks({
      outputPath: item.outputPath,
      expectedDurationMs: item.endMs - item.startMs,
      requiresAudio: true,
    });
    const qaId = randomUUID();
    db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES (?, ?, ?, ?)").run(
      qaId, item.jobId, qaResult.overallStatus, JSON.stringify(qaResult.checks)
    );
    updateJob({ status: qaResult.overallStatus === "failed" ? "qa_failed" : "completed", progress_stage: "done", progress_percent: 100 });
    appendTaskEvent({ taskId: item.jobId, eventType: "completed", stage: "done", progress: 100, message: `QA: ${qaResult.overallStatus}` });
  } catch (err) {
    try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* ignore */ }
    const message = err instanceof Error ? err.message : String(err);
    if (message === "FFMPEG_CANCELLED") {
      updateJob({ status: "cancelled", progress_stage: "cancelled", error_code: "CANCELLED", error_message: "用户取消" });
    } else {
      updateJob({ status: "failed", progress_stage: "failed", error_code: "RENDER_ERROR", error_message: message.slice(0, 500) });
      appendTaskEvent({ taskId: item.jobId, eventType: "failed", stage: "failed", message: message.slice(0, 200) });
    }
  }
}

export function startRender(input: StartRenderInput): RenderJobRow {
  const db = getDatabase();
  const clip = getClipById(input.clipId);
  if (!clip) throw new Error(`片段不存在: ${input.clipId}`);
  if (clip.status === "rendering") throw new Error("该片段正在渲染中");

  const asset = getAssetById(clip.asset_id);
  if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);
  if (asset.availability_status !== "available") throw new Error(`素材不可用: ${asset.availability_status}`);

  const project = getProjectById(clip.project_id);
  if (!project) throw new Error(`项目不存在: ${clip.project_id}`);

  const outputDir = input.outputDir || path.join(project.root_path, "renders");
  fs.mkdirSync(outputDir, { recursive: true });

  const baseName = (clip.name || `clip_${clip.id.slice(0, 8)}`).replace(/[/\\:*?"<>|]/g, "_");
  let outputPath = path.join(outputDir, `${baseName}.mp4`);
  let counter = 1;
  while (fs.existsSync(outputPath)) {
    outputPath = path.join(outputDir, `${baseName}_${counter}.mp4`);
    counter++;
  }

  const jobId = newTaskId();
  const ffmpegCmd = `ffmpeg -ss ${(clip.start_ms / 1000).toFixed(3)} -i "${asset.source_path}" -t ${((clip.end_ms - clip.start_ms) / 1000).toFixed(3)} ...`;
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, ffmpeg_command)
     VALUES (?, ?, ?, ?, '{}', 'queued', 'queued', ?)`
  ).run(jobId, clip.id, clip.project_id, outputPath, ffmpegCmd);

  db.prepare("UPDATE clips SET status = 'rendering', updated_at = datetime('now') WHERE id = ?").run(clip.id);
  appendTaskEvent({ taskId: jobId, eventType: "queued", stage: "queued", message: "渲染任务已排队" });

  const controller = new AbortController();
  activeRenders.set(jobId, controller);

  executeRender(jobId, clip.id, asset.source_path, outputPath, clip.start_ms, clip.end_ms, controller.signal).catch((err) => {
    log.error(`渲染任务异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  });

  return getRenderJobById(jobId)!;
}

async function executeRender(
  jobId: string,
  clipId: string,
  inputPath: string,
  outputPath: string,
  startMs: number,
  endMs: number,
  signal: AbortSignal
): Promise<void> {
  const db = getDatabase();
  const partialPath = outputPath + ".partial";

  const updateJob = (fields: Partial<RenderJobRow>) => {
    const sets = Object.keys(fields).map((k) => `${k} = ?`).join(", ");
    const values = Object.values(fields);
    db.prepare(`UPDATE render_jobs SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...values, jobId);
  };

  try {
    updateJob({ status: "running", progress_stage: "rendering", progress_percent: 0 });
    appendTaskEvent({ taskId: jobId, eventType: "started", stage: "rendering", progress: 0, message: "FFmpeg 启动" });

    const result = await ffmpegRenderClip({
      inputPath,
      outputPath: partialPath,
      startMs,
      endMs,
      signal,
      onProgress: (pct) => {
        updateJob({ progress_percent: Math.round(pct * 10) / 10 });
      },
      onStderr: (line) => {
        appendTaskEvent({ taskId: jobId, eventType: "stderr", stage: "rendering", message: line.slice(0, 200) });
      },
    });

    fs.renameSync(partialPath, outputPath);
    updateJob({ status: "qa_checking", progress_stage: "qa", progress_percent: 100 });
    appendTaskEvent({ taskId: jobId, eventType: "render_done", stage: "qa", progress: 100, message: "渲染完成，开始 QA" });

    const qaResult: QaResult = await runQaChecks({
      outputPath,
      expectedDurationMs: endMs - startMs,
      requiresAudio: true,
    });

    const qaId = randomUUID();
    db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES (?, ?, ?, ?)").run(
      qaId, jobId, qaResult.overallStatus, JSON.stringify(qaResult.checks)
    );

    const finalStatus = qaResult.overallStatus === "failed" ? "qa_failed" : "completed";
    updateJob({ status: finalStatus, progress_stage: "done" });
    db.prepare("UPDATE clips SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
      finalStatus === "completed" ? "rendered" : "render_failed", clipId
    );
    appendTaskEvent({
      taskId: jobId, eventType: "completed", stage: "done", progress: 100,
      message: `QA 结果: ${qaResult.overallStatus}`, payloadSafe: { qaId, outputPath }
    });
  } catch (err) {
    try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* ignore */ }

    const message = err instanceof Error ? err.message : String(err);
    if (message === "FFMPEG_CANCELLED") {
      updateJob({ status: "cancelled", progress_stage: "cancelled", error_code: "CANCELLED", error_message: "用户取消" });
      appendTaskEvent({ taskId: jobId, eventType: "cancelled", stage: "cancelled", message: "渲染被取消" });
    } else {
      updateJob({ status: "failed", progress_stage: "failed", error_code: "RENDER_ERROR", error_message: message.slice(0, 500) });
      appendTaskEvent({ taskId: jobId, eventType: "failed", stage: "failed", message: message.slice(0, 200) });
    }
    db.prepare("UPDATE clips SET status = 'render_failed', updated_at = datetime('now') WHERE id = ?").run(clipId);
  } finally {
    activeRenders.delete(jobId);
  }
}

export function cancelRender(jobId: string): boolean {
  const controller = activeRenders.get(jobId);
  if (!controller) return false;
  controller.abort();
  return true;
}

export function getRenderJobById(id: string): RenderJobRow | undefined {
  const db = getDatabase();
  return db.prepare("SELECT * FROM render_jobs WHERE id = ?").get(id) as RenderJobRow | undefined;
}

export function listRenderJobs(projectId: string): RenderJobRow[] {
  const db = getDatabase();
  return db.prepare("SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC").all(projectId) as unknown as RenderJobRow[];
}

export function retryRender(jobId: string): RenderJobRow {
  const db = getDatabase();
  const job = getRenderJobById(jobId);
  if (!job) throw new Error(`渲染任务不存在: ${jobId}`);
  if (job.status !== "failed" && job.status !== "cancelled" && job.status !== "qa_failed") {
    throw new Error(`当前状态不可重试: ${job.status}`);
  }
  const clip = getClipById(job.clip_id);
  if (!clip) throw new Error(`关联片段不存在: ${job.clip_id}`);

  db.prepare("DELETE FROM qa_reports WHERE render_job_id = ?").run(jobId);
  db.prepare("DELETE FROM task_events WHERE task_id = ?").run(jobId);
  db.prepare(
    "UPDATE render_jobs SET status = 'queued', progress_stage = 'queued', progress_percent = 0, error_code = NULL, error_message = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(jobId);
  db.prepare("UPDATE clips SET status = 'rendering', updated_at = datetime('now') WHERE id = ?").run(clip.id);
  appendTaskEvent({ taskId: jobId, eventType: "retrying", stage: "queued", message: "任务重试" });

  const asset = getAssetById(clip.asset_id);
  if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);

  const controller = new AbortController();
  activeRenders.set(jobId, controller);
  executeRender(jobId, clip.id, asset.source_path, job.output_path, clip.start_ms, clip.end_ms, controller.signal).catch((err) => {
    log.error(`渲染重试异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  });

  return getRenderJobById(jobId)!;
}

