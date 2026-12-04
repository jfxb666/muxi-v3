import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ffmpegRenderClip, ffmpegRenderSegments, type RenderSegmentInput } from "../media/ffmpeg";
import { runQaChecks, type QaResult } from "../media/qa";
import { getClipById } from "./clip-service";
import { getAssetById } from "./asset-service";
import { getProjectById } from "./project-service";
import { appendTaskEvent, newTaskId } from "./task-service";
import { log, sanitizeLogMessage } from "./logger";
import { assertVariantEvidenceReady } from "../ai/evidence-logic";
import { validateVariant } from "./variant-validator";
import { assertDiskSpace, estimateRenderBytes } from "../media/disk";
import { assertBatchBudgetAllowsStart } from "./budget-service";
import { invalidateApprovals } from "./approval-service";
import { quarantineRenderArtifacts } from "../media/render-artifacts";
import { inImmediateTransaction } from "../database/transaction";
import {
  findIdempotentRenderJob,
  linkRenderJobInTransaction,
  resolveWorkflowRenderContext,
  type WorkflowRenderContext,
} from "./workflow-render-link";

export interface StartRenderInput {
  clipId: string;
  outputDir?: string;
  /** 可选工作流来源：写入持久化 stage↔render job 关联（严格校验同项目）。 */
  workflow?: WorkflowRenderContext;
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
  variant_id: string | null;
  batch_id: string | null;
  pause_requested: number;
  created_at: string;
  updated_at: string;
}

interface ResolvedSegment {
  candidateId: string;
  assetId: string;
  sourcePath: string;
  hasAudio: boolean;
  startMs: number;
  endMs: number;
  role: string;
  assetWidth: number | null;
  assetHeight: number | null;
  assetFps: number | null;
  evidenceStatus: string;
}

interface RenderPreset {
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  aspectRatio: string;
}

/** 允许通过 updateJob 直接改的字段：身份、创建时间与状态都不在其中（状态走 transitionJob）。 */
export type JobFieldPatch = Partial<Omit<RenderJobRow, "id" | "status" | "created_at">>;

interface QueueItem {
  jobId: string;
  clipId: string;
  outputPath: string;
  segments: RenderSegmentInput[];
  expectedDurationMs: number;
  preset: RenderPreset;
  requiresAudio: boolean;
  resumeCompleted: number;
}

const activeRenders = new Map<string, AbortController>();
const pendingQueue: QueueItem[] = [];
let processing = false;

function parsePreset(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function segmentCutPoints(segments: Array<{ startMs: number; endMs: number }>): number[] {
  const cuts: number[] = [];
  let accumulatedMs = 0;
  for (let index = 0; index < segments.length - 1; index += 1) {
    accumulatedMs += segments[index].endMs - segments[index].startMs;
    cuts.push(accumulatedMs);
  }
  return cuts;
}

function resolvePreset(batch: {
  aspect_ratio: string; render_preset: string;
}, first: ResolvedSegment): RenderPreset {
  const stored = parsePreset(batch.render_preset);
  const aspectRatio = typeof stored.aspectRatio === "string" ? stored.aspectRatio : batch.aspect_ratio;
  const templates: Record<string, { width: number; height: number }> = {
    "9:16": { width: 1080, height: 1920 },
    "16:9": { width: 1920, height: 1080 },
    "1:1": { width: 1080, height: 1080 },
    "4:5": { width: 1080, height: 1350 },
  };
  const template = templates[aspectRatio];
  const width = Number(stored.width ?? template?.width ?? first.assetWidth ?? 1280);
  const height = Number(stored.height ?? template?.height ?? first.assetHeight ?? 720);
  const fps = Number(stored.fps ?? first.assetFps ?? 30);
  return {
    width: even(Number.isFinite(width) ? width : 1280),
    height: even(Number.isFinite(height) ? height : 720),
    fps: Math.min(120, Math.max(1, Number.isFinite(fps) ? fps : 30)),
    crf: Math.min(51, Math.max(0, Number(stored.crf ?? 20))),
    preset: typeof stored.preset === "string" ? stored.preset : "veryfast",
    aspectRatio: typeof aspectRatio === "string" ? aspectRatio : "original",
  };
}

function resolveSegments(variantId: string): ResolvedSegment[] {
  const db = getDatabase();
  const rows = db.prepare(
    `SELECT vs.order_index, vs.role, vs.start_ms AS override_start, vs.end_ms AS override_end,
            COALESCE(c.id, '') AS candidate_id, COALESCE(vs.asset_id, c.asset_id) AS asset_id,
            c.start_ms AS cand_start, c.end_ms AS cand_end, c.evidence_status,
            a.source_path, a.has_audio, a.width, a.height, a.fps
     FROM variant_segments vs
     LEFT JOIN candidates c ON c.id = vs.candidate_id
     JOIN assets a ON a.id = COALESCE(vs.asset_id, c.asset_id)
     WHERE vs.variant_id = ?
     ORDER BY vs.order_index ASC`
  ).all(variantId) as unknown as Array<{
    order_index: number; role: string; override_start: number | null; override_end: number | null;
    candidate_id: string; asset_id: string; cand_start: number; cand_end: number; evidence_status: string;
    source_path: string; has_audio: number; width: number | null; height: number | null; fps: number | null;
  }>;

  return rows.map((row) => ({
    candidateId: row.candidate_id,
    assetId: row.asset_id,
    sourcePath: row.source_path,
    hasAudio: !!row.has_audio,
    startMs: row.override_start ?? row.cand_start,
    endMs: row.override_end ?? row.cand_end,
    role: row.role,
    assetWidth: row.width,
    assetHeight: row.height,
    assetFps: row.fps,
    evidenceStatus: row.candidate_id ? row.evidence_status : "continuous",
  }));
}

function buildQueueItem(jobId: string, clipId: string, outputPath: string, segments: ResolvedSegment[], preset: RenderPreset): QueueItem {
  return {
    jobId,
    clipId,
    outputPath,
    preset,
    expectedDurationMs: segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0),
    requiresAudio: segments.some((segment) => segment.hasAudio),
    resumeCompleted: 0,
    segments: segments.map((segment) => ({
      inputPath: segment.sourcePath,
      startMs: segment.startMs,
      endMs: segment.endMs,
      hasAudio: segment.hasAudio,
    })),
  };
}

export function startVariantRender(input: {
  projectId: string;
  batchId: string;
  variantId: string;
  outputDir?: string;
  /** 可选工作流来源：写入持久化 stage↔render job 关联（严格校验同项目）。 */
  workflow?: WorkflowRenderContext;
}): RenderJobRow {
  const db = getDatabase();

  // 幂等提交：同 run+stage+idempotencyKey 已有关联任务时直接返回，不重复创建。
  if (input.workflow) {
    const existing = findIdempotentRenderJob(input.projectId, input.workflow);
    if (existing) return existing;
    // 先校验工作流上下文（run/stage 存在且同项目），失败时不得创建任何任务。
    resolveWorkflowRenderContext(input.projectId, input.workflow);
  }

  const variant = db.prepare("SELECT * FROM variants WHERE id = ?").get(input.variantId) as
    | { id: string; batch_id: string; title: string }
    | undefined;
  if (!variant) throw new Error(`方案不存在: ${input.variantId}`);
  if (variant.batch_id !== input.batchId) throw new Error("方案不属于该批次");

  const batch = db.prepare("SELECT * FROM batches WHERE id = ?").get(input.batchId) as
    | { id: string; project_id: string; aspect_ratio: string; render_preset: string }
    | undefined;
  if (!batch) throw new Error(`批次不存在: ${input.batchId}`);
  if (batch.project_id !== input.projectId) throw new Error("批次不属于该项目");

  assertBatchBudgetAllowsStart(input.batchId);

  const segments = resolveSegments(input.variantId);
  if (segments.length === 0) throw new Error("方案没有片段");
  assertVariantEvidenceReady(segments.map((segment) => segment.evidenceStatus));

  const validation = validateVariant(input.variantId);
  if (!validation.ok) {
    throw new Error(`方案校验未通过: ${validation.errors.join("；")}`);
  }

  const project = getProjectById(input.projectId);
  if (!project) throw new Error(`项目不存在: ${input.projectId}`);

  const outputDir = input.outputDir || path.join(project.root_path, "renders", input.batchId);
  fs.mkdirSync(outputDir, { recursive: true });

  const preset = resolvePreset(batch, segments[0]);
  const expectedDurationMs = segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0);
  assertDiskSpace(
    outputDir,
    estimateRenderBytes({
      width: preset.width,
      height: preset.height,
      fps: preset.fps,
      durationMs: expectedDurationMs,
      segmentCount: segments.length,
    })
  );
  const baseName = (variant.title || input.variantId.slice(0, 8)).replace(/[/\\:*?"<>|]/g, "_");
  let outputPath = path.join(outputDir, `${baseName}.mp4`);
  let counter = 1;
  while (fs.existsSync(outputPath)) {
    outputPath = path.join(outputDir, `${baseName}_${counter}.mp4`);
    counter++;
  }

  const jobId = newTaskId();
  const presetJson = JSON.stringify(preset);
  const workflowContext = input.workflow
    ? resolveWorkflowRenderContext(input.projectId, input.workflow)
    : null;

  // render job、clip 派生、workflow 关联与首个事件在同一事务中落库，
  // 任一失败整体回滚，避免出现"有关联无任务"或"有任务无关联"的半状态。
  inImmediateTransaction(db, () => {
    let clipId = `clip_${segments[0].candidateId}`;
    const existingClip = db.prepare("SELECT id FROM clips WHERE id = ?").get(clipId);
    if (!existingClip) {
      db.prepare(
        "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status) VALUES (?, ?, ?, ?, ?, ?, 'derived')"
      ).run(clipId, segments[0].assetId, input.projectId, `variant_${input.variantId.slice(0, 8)}`, segments[0].startMs, segments[0].endMs);
    }

    db.prepare(
      `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, variant_id, batch_id)
       VALUES (?, ?, ?, ?, ?, 'queued', 'queued', ?, ?)`
    ).run(jobId, clipId, input.projectId, outputPath, presetJson, input.variantId, input.batchId);

    if (workflowContext) {
      linkRenderJobInTransaction(db, {
        projectId: input.projectId,
        context: { ...workflowContext, idempotencyKey: input.workflow?.idempotencyKey },
        renderJobId: jobId,
      });
    }

    appendTaskEvent({ taskId: jobId, eventType: "queued", stage: "queued", message: `批量渲染任务已排队（${segments.length} 段）` });
  });

  enqueueRender(buildQueueItem(jobId, clipIdForSegments(segments), outputPath, segments, preset));
  return getRenderJobById(jobId)!;
}

function clipIdForSegments(segments: ResolvedSegment[]): string {
  return `clip_${segments[0].candidateId}`;
}

function enqueueRender(item: QueueItem): void {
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
  // 认领要带条件：队列在内存里，DB 里那行可能已经被取消或暂停。
  const claimed = db
    .prepare("UPDATE render_jobs SET status = 'running', progress_stage = 'rendering', updated_at = datetime('now') WHERE id = ? AND status = 'queued'")
    .run(next.jobId);
  if (Number(claimed.changes) !== 1) {
    // 没认领到就别起执行器，否则会有一个没人认领的渲染在写同一个输出路径。
    activeRenders.delete(next.jobId);
    processing = false;
    setImmediate(processQueue);
    return;
  }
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

/** 只改非状态字段。动态拼 `SET` 时源码里没有字面量 `status =`，全仓扫描看不见它，所以 status 从类型里去掉。 */
export function updateJobFields(jobId: string, fields: JobFieldPatch): void {
  const db = getDatabase();
  const sets = Object.keys(fields).map((k) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE render_jobs SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(fields), jobId);
}

/** 状态迁移：必须说明「允许从哪些状态来」，且只在真的迁移成功时返回 true。 */
function transitionJobRow(jobId: string, from: string | string[], fields: JobFieldPatch & { status: string }): boolean {
  const db = getDatabase();
  const allowed = Array.isArray(from) ? from : [from];
  const { status, ...rest } = fields;
  const sets = Object.keys(rest).map((k) => `${k} = ?`).join(", ");
  const placeholders = allowed.map(() => "?").join(", ");
  const statement =
    sets.length > 0
      ? `UPDATE render_jobs SET status = ?, ${sets}, updated_at = datetime('now') WHERE id = ? AND status IN (${placeholders})`
      : `UPDATE render_jobs SET status = ?, updated_at = datetime('now') WHERE id = ? AND status IN (${placeholders})`;
  const result = db
    .prepare(statement)
    .run(status, ...Object.values(rest), jobId, ...allowed);
  return Number(result.changes) === 1;
}

async function executeVariantRender(item: QueueItem, signal: AbortSignal): Promise<void> {
  const db = getDatabase();
  const partialPath = item.outputPath + ".partial";
  const workingDir = item.outputPath + ".segments";
  let completedSegments = item.resumeCompleted;

  /**
   * 只改非状态字段。
   *
   * 状态写入必须走 `transitionJob`：动态拼 `SET ${fields}` 时源码里没有字面量
   * `status =`，全仓扫描（tests/delivery-terminal-writes.test.ts）看不见它——
   * 这正是上一轮留下的盲区。把 status 从类型里去掉，同一类遗漏就变成编译错误。
   */
  const updateJob = (fields: JobFieldPatch) => updateJobFields(item.jobId, fields);

  /** 状态迁移：必须说明「允许从哪些状态来」。 */
  const transitionJob = (from: string | string[], fields: JobFieldPatch & { status: string }) =>
    transitionJobRow(item.jobId, from, fields);

  try {
    let lastEventPercent = -10;
    const result = await ffmpegRenderSegments({
      segments: item.segments,
      outputPath: partialPath,
      width: item.preset.width,
      height: item.preset.height,
      fps: item.preset.fps,
      crf: item.preset.crf,
      preset: item.preset.preset,
      signal,
      workingDir,
      resumeCompleted: item.resumeCompleted,
      onSegmentComplete: (completed) => {
        completedSegments = completed;
        db.prepare("UPDATE render_jobs SET checkpoint_ref = ?, updated_at = datetime('now') WHERE id = ?").run(
          JSON.stringify({ completedSegments: completed, workingDir }),
          item.jobId
        );
      },
      onProgress: (pct) => {
        updateJob({ progress_percent: Math.round(pct * 10) / 10 });
        if (pct - lastEventPercent >= 10) {
          lastEventPercent = pct;
          appendTaskEvent({ taskId: item.jobId, eventType: "progress", stage: "rendering", progress: pct });
        }
      },
      onStderr: (line) => {
        appendTaskEvent({ taskId: item.jobId, eventType: "stderr", stage: "rendering", message: line.slice(0, 200) });
      },
    });
    fs.renameSync(partialPath, item.outputPath);

    const qaResult = await runQaChecks({
      outputPath: item.outputPath,
      expectedDurationMs: item.expectedDurationMs,
      requiresAudio: item.requiresAudio,
      expectedCutsMs: segmentCutPoints(item.segments),
    });
    const qaId = randomUUID();
    db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES (?, ?, ?, ?)").run(
      qaId, item.jobId, qaResult.overallStatus, JSON.stringify(qaResult.checks)
    );
    transitionJob("running", { status: qaResult.overallStatus === "failed" ? "qa_failed" : "completed", progress_stage: "done", progress_percent: 100, checkpoint_ref: null });
    appendTaskEvent({
      taskId: item.jobId, eventType: "completed", stage: "done", progress: 100,
      message: `QA: ${qaResult.overallStatus} · ${item.segments.length} 段 · ${(result.durationMs / 1000).toFixed(1)}s`,
      payloadSafe: { qaId, outputPath: item.outputPath },
    });
  } catch (err) {
    try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* ignore */ }
    const message = err instanceof Error ? err.message : String(err);
    if (message === "FFMPEG_CANCELLED") {
      const row = db.prepare("SELECT pause_requested FROM render_jobs WHERE id = ?").get(item.jobId) as { pause_requested: number } | undefined;
      if (row?.pause_requested) {
        transitionJob("running", {
          status: "paused",
          progress_stage: "paused",
          error_code: null,
          error_message: null,
          checkpoint_ref: JSON.stringify({ completedSegments, workingDir }),
        });
        appendTaskEvent({ taskId: item.jobId, eventType: "paused", stage: "paused", message: `已在第 ${completedSegments}/${item.segments.length} 段后暂停` });
      } else {
        transitionJob("running", { status: "cancelled", progress_stage: "cancelled", error_code: "CANCELLED", error_message: "用户取消", checkpoint_ref: null });
        appendTaskEvent({ taskId: item.jobId, eventType: "cancelled", stage: "cancelled", message: "渲染被取消" });
        try { fs.rmSync(workingDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    } else {
      transitionJob("running", { status: "failed", progress_stage: "failed", error_code: "RENDER_ERROR", error_message: message.slice(0, 500) });
      appendTaskEvent({ taskId: item.jobId, eventType: "failed", stage: "failed", message: message.slice(0, 200) });
      try { fs.rmSync(workingDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

export function startRender(input: StartRenderInput): RenderJobRow {
  const db = getDatabase();

  // 幂等提交：同 run+stage+idempotencyKey 已有关联任务时直接返回，不重复创建。
  if (input.workflow) {
    const existing = findIdempotentRenderJob(clipProjectId(input.clipId), input.workflow);
    if (existing) return existing;
  }

  const clip = getClipById(input.clipId);
  if (!clip) throw new Error(`片段不存在: ${input.clipId}`);

  if (input.workflow) {
    // 先校验工作流上下文（run/stage 存在且同项目），失败时不得创建任何任务。
    resolveWorkflowRenderContext(clip.project_id, input.workflow);
  }

  if (clip.status === "rendering") throw new Error("该片段正在渲染中");

  const asset = getAssetById(clip.asset_id);
  if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);
  if (asset.availability_status !== "available") throw new Error(`素材不可用: ${asset.availability_status}`);

  const project = getProjectById(clip.project_id);
  if (!project) throw new Error(`项目不存在: ${clip.project_id}`);

  const outputDir = input.outputDir || path.join(project.root_path, "renders");
  fs.mkdirSync(outputDir, { recursive: true });

  const width = asset.width ?? 1280;
  const height = asset.height ?? 720;
  const fps = asset.fps ?? 30;
  assertDiskSpace(
    outputDir,
    estimateRenderBytes({
      width,
      height,
      fps,
      durationMs: clip.end_ms - clip.start_ms,
      segmentCount: 1,
    })
  );

  const baseName = (clip.name || `clip_${clip.id.slice(0, 8)}`).replace(/[/\\:*?"<>|]/g, "_");
  let outputPath = path.join(outputDir, `${baseName}.mp4`);
  let counter = 1;
  while (fs.existsSync(outputPath)) {
    outputPath = path.join(outputDir, `${baseName}_${counter}.mp4`);
    counter++;
  }

  const jobId = newTaskId();
  const ffmpegCmd = `ffmpeg -ss ${(clip.start_ms / 1000).toFixed(3)} -i "${asset.source_path}" -t ${((clip.end_ms - clip.start_ms) / 1000).toFixed(3)} ...`;
  const workflowContext = input.workflow ? resolveWorkflowRenderContext(clip.project_id, input.workflow) : null;

  // render job、clip 状态、workflow 关联与首个事件在同一事务中落库。
  inImmediateTransaction(db, () => {
    db.prepare(
      `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, ffmpeg_command)
       VALUES (?, ?, ?, ?, '{}', 'queued', 'queued', ?)`
    ).run(jobId, clip.id, clip.project_id, outputPath, ffmpegCmd);

    if (workflowContext) {
      linkRenderJobInTransaction(db, {
        projectId: clip.project_id,
        context: { ...workflowContext, idempotencyKey: input.workflow?.idempotencyKey },
        renderJobId: jobId,
      });
    }

    db.prepare("UPDATE clips SET status = 'rendering', updated_at = datetime('now') WHERE id = ? AND status IN ('derived','paused','render_failed','cancelled')").run(clip.id);
    appendTaskEvent({ taskId: jobId, eventType: "queued", stage: "queued", message: "渲染任务已排队" });
  });

  const controller = new AbortController();
  activeRenders.set(jobId, controller);

  executeRender(jobId, clip.id, asset.source_path, outputPath, clip.start_ms, clip.end_ms, !!asset.has_audio, controller.signal).catch((err) => {
    log.error(`渲染任务异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  });

  return getRenderJobById(jobId)!;
}

/** 读取 clip 所属项目（用于幂等预检，clip 不存在时返回占位符让后续校验报错）。 */
function clipProjectId(clipId: string): string {
  try {
    const clip = getClipById(clipId);
    return clip?.project_id ?? "";
  } catch {
    return "";
  }
}

async function executeRender(
  jobId: string,
  clipId: string,
  inputPath: string,
  outputPath: string,
  startMs: number,
  endMs: number,
  hasAudio: boolean,
  signal: AbortSignal
): Promise<void> {
  const db = getDatabase();
  const partialPath = outputPath + ".partial";

  const updateJob = (fields: JobFieldPatch) => updateJobFields(jobId, fields);
  const transitionJob = (from: string | string[], fields: JobFieldPatch & { status: string }) =>
    transitionJobRow(jobId, from, fields);

  try {
    transitionJob("running", { status: "running", progress_stage: "rendering", progress_percent: 0 });
    appendTaskEvent({ taskId: jobId, eventType: "started", stage: "rendering", progress: 0, message: "FFmpeg 启动" });

    await ffmpegRenderClip({
      inputPath,
      outputPath: partialPath,
      startMs,
      endMs,
      hasAudio,
      signal,
      onProgress: (pct) => {
        updateJob({ progress_percent: Math.round(pct * 10) / 10 });
      },
      onStderr: (line) => {
        appendTaskEvent({ taskId: jobId, eventType: "stderr", stage: "rendering", message: line.slice(0, 200) });
      },
    });

    fs.renameSync(partialPath, outputPath);
    transitionJob("running", { status: "qa_checking", progress_stage: "qa", progress_percent: 100 });
    appendTaskEvent({ taskId: jobId, eventType: "render_done", stage: "qa", progress: 100, message: "渲染完成，开始 QA" });

    const qaResult: QaResult = await runQaChecks({
      outputPath,
      expectedDurationMs: endMs - startMs,
      requiresAudio: hasAudio,
    });

    const qaId = randomUUID();
    db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES (?, ?, ?, ?)").run(
      qaId, jobId, qaResult.overallStatus, JSON.stringify(qaResult.checks)
    );

    const finalStatus = qaResult.overallStatus === "failed" ? "qa_failed" : "completed";
    transitionJob(["running", "qa_checking"], { status: finalStatus, progress_stage: "done", checkpoint_ref: null });
    db.prepare("UPDATE clips SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'rendering'").run(
      finalStatus === "completed" ? "rendered" : "render_failed", clipId
    );
    appendTaskEvent({
      taskId: jobId, eventType: "completed", stage: "done", progress: 100,
      message: `QA 结果: ${qaResult.overallStatus}`, payloadSafe: { qaId, outputPath }
    });
  } catch (err) {
    try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* ignore */ }

    const message = err instanceof Error ? err.message : String(err);
    let clipStatus = "render_failed";
    if (message === "FFMPEG_CANCELLED") {
      const row = db.prepare("SELECT pause_requested FROM render_jobs WHERE id = ?").get(jobId) as { pause_requested: number } | undefined;
      if (row?.pause_requested) {
        transitionJob(["running", "qa_checking"], { status: "paused", progress_stage: "paused", error_code: null, error_message: null });
        appendTaskEvent({ taskId: jobId, eventType: "paused", stage: "paused", message: "渲染已暂停，继续时将重新执行当前片段" });
        clipStatus = "paused";
      } else {
        transitionJob(["running", "qa_checking"], { status: "cancelled", progress_stage: "cancelled", error_code: "CANCELLED", error_message: "用户取消" });
        appendTaskEvent({ taskId: jobId, eventType: "cancelled", stage: "cancelled", message: "渲染被取消" });
        clipStatus = "cancelled";
      }
    } else {
      transitionJob(["running", "qa_checking"], { status: "failed", progress_stage: "failed", error_code: "RENDER_ERROR", error_message: message.slice(0, 500) });
      appendTaskEvent({ taskId: jobId, eventType: "failed", stage: "failed", message: message.slice(0, 200) });
    }
    db.prepare("UPDATE clips SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'rendering'").run(clipStatus, clipId);
  } finally {
    activeRenders.delete(jobId);
  }
}

export function cancelRender(jobId: string): boolean {
  const db = getDatabase();
  const job = getRenderJobById(jobId);
  if (!job) return false;
  if (job.status === "qa_checking") {
    throw new Error("QA 校验阶段不可取消，请等待校验完成。");
  }

  const setClipStatus = (status: string) => {
    if (!job.variant_id) {
      db.prepare("UPDATE clips SET status = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('rendering','paused')").run(status, job.clip_id);
    }
  };

  const queuedIndex = pendingQueue.findIndex((item) => item.jobId === jobId);
  if (queuedIndex >= 0) {
    pendingQueue.splice(queuedIndex, 1);
    db.prepare(
      "UPDATE render_jobs SET status = 'cancelled', progress_stage = 'cancelled', error_code = 'CANCELLED', error_message = '用户取消', updated_at = datetime('now') WHERE id = ? AND status = 'queued'"
    ).run(jobId);
    setClipStatus("cancelled");
    appendTaskEvent({ taskId: jobId, eventType: "cancelled", stage: "cancelled", message: "排队任务已取消" });
    return true;
  }

  if (job.status === "queued") {
    db.prepare(
      "UPDATE render_jobs SET status = 'cancelled', progress_stage = 'cancelled', error_code = 'CANCELLED', error_message = '用户取消', updated_at = datetime('now') WHERE id = ? AND status = 'queued'"
    ).run(jobId);
    setClipStatus("cancelled");
    appendTaskEvent({ taskId: jobId, eventType: "cancelled", stage: "cancelled", message: "排队任务已取消" });
    return true;
  }

  const controller = activeRenders.get(jobId);
  if (controller) {
    db.prepare("UPDATE render_jobs SET pause_requested = 0, updated_at = datetime('now') WHERE id = ?").run(jobId);
    controller.abort();
    return true;
  }

  if (job.status === "paused") {
    db.prepare(
      "UPDATE render_jobs SET status = 'cancelled', progress_stage = 'cancelled', pause_requested = 0, error_code = 'CANCELLED', error_message = '用户取消', checkpoint_ref = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'paused'"
    ).run(jobId);
    setClipStatus("cancelled");
    appendTaskEvent({ taskId: jobId, eventType: "cancelled", stage: "cancelled", message: "已取消暂停的任务" });
    try { fs.rmSync(job.output_path + ".segments", { recursive: true, force: true }); } catch { /* ignore */ }
    return true;
  }
  return false;
}

export function pauseRender(jobId: string): boolean {
  const db = getDatabase();
  const job = getRenderJobById(jobId);
  if (!job) throw new Error(`渲染任务不存在: ${jobId}`);
  if (job.status === "paused") return true;
  if (job.status === "qa_checking") {
    throw new Error("QA 校验阶段不可暂停，请等待校验完成。");
  }
  if (!["queued", "running"].includes(job.status)) {
    throw new Error(`当前状态不可暂停: ${job.status}`);
  }

  const setClipStatus = (status: string) => {
    if (!job.variant_id) {
      db.prepare("UPDATE clips SET status = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('rendering','paused')").run(status, job.clip_id);
    }
  };

  const queuedIndex = pendingQueue.findIndex((item) => item.jobId === jobId);
  if (queuedIndex >= 0) {
    pendingQueue.splice(queuedIndex, 1);
    db.prepare(
      "UPDATE render_jobs SET status = 'paused', progress_stage = 'paused', pause_requested = 1, updated_at = datetime('now') WHERE id = ? AND status = 'queued'"
    ).run(jobId);
    setClipStatus("paused");
    appendTaskEvent({ taskId: jobId, eventType: "paused", stage: "paused", message: "排队任务已暂停" });
    return true;
  }

  if (job.status === "queued") {
    db.prepare(
      "UPDATE render_jobs SET status = 'paused', progress_stage = 'paused', pause_requested = 1, updated_at = datetime('now') WHERE id = ? AND status = 'queued'"
    ).run(jobId);
    setClipStatus("paused");
    appendTaskEvent({ taskId: jobId, eventType: "paused", stage: "paused", message: "排队任务已暂停" });
    return true;
  }

  const controller = activeRenders.get(jobId);
  if (!controller) {
    db.prepare(
      "UPDATE render_jobs SET status = 'paused', progress_stage = 'paused', pause_requested = 1, updated_at = datetime('now') WHERE id = ? AND status IN ('queued','running')"
    ).run(jobId);
    setClipStatus("paused");
    appendTaskEvent({ taskId: jobId, eventType: "paused", stage: "paused", message: "任务已标记暂停" });
    return true;
  }

  db.prepare(
    "UPDATE render_jobs SET pause_requested = 1, progress_stage = 'pause_requested', updated_at = datetime('now') WHERE id = ?"
  ).run(jobId);
  appendTaskEvent({ taskId: jobId, eventType: "pause_requested", stage: "pause_requested", message: "正在暂停：已完成片段会保留，继续时重做当前片段" });
  controller.abort();
  return true;
}

export function resumeRender(jobId: string): RenderJobRow {
  const db = getDatabase();
  const job = getRenderJobById(jobId);
  if (!job) throw new Error(`渲染任务不存在: ${jobId}`);
  if (job.status !== "paused") throw new Error(`当前状态不可继续: ${job.status}`);

  let variantItem: QueueItem | null = null;
  let clip: ReturnType<typeof getClipById> | undefined;
  let asset: ReturnType<typeof getAssetById> | undefined;

  if (job.variant_id && job.batch_id) {
    const batch = db.prepare("SELECT * FROM batches WHERE id = ?").get(job.batch_id) as
      | { aspect_ratio: string; render_preset: string }
      | undefined;
    if (!batch) throw new Error("方案或批次已不存在");
    const segments = resolveSegments(job.variant_id);
    if (segments.length === 0) throw new Error("方案或批次已不存在");
    assertVariantEvidenceReady(segments.map((segment) => segment.evidenceStatus));
    variantItem = buildQueueItem(job.id, job.clip_id, job.output_path, segments, resolvePreset(batch, segments[0]));
    try {
      const checkpoint = JSON.parse(job.checkpoint_ref || "{}") as { completedSegments?: number };
      variantItem.resumeCompleted = Math.min(segments.length, Math.max(0, checkpoint.completedSegments ?? 0));
    } catch {
      variantItem.resumeCompleted = 0;
    }
  } else {
    clip = getClipById(job.clip_id);
    if (!clip) throw new Error(`关联片段不存在: ${job.clip_id}`);
    asset = getAssetById(clip.asset_id);
    if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);
    if (asset.availability_status !== "available") throw new Error(`素材不可用: ${asset.availability_status}`);
  }

  const previousOutput = quarantineRenderArtifacts(job.output_path);
  db.prepare(
    "UPDATE render_jobs SET status = 'queued', progress_stage = 'queued', pause_requested = 0, error_code = NULL, error_message = NULL, updated_at = datetime('now') WHERE id = ? AND status IN ('paused','pause_requested')"
  ).run(jobId);
  appendTaskEvent({
    taskId: jobId,
    eventType: "resumed",
    stage: "queued",
    message: previousOutput ? `任务继续，旧输出已保留为 ${path.basename(previousOutput)}` : "任务继续",
    payloadSafe: previousOutput ? { previousOutput: path.basename(previousOutput) } : undefined,
  });

  if (variantItem) {
    enqueueRender(variantItem);
    return getRenderJobById(jobId)!;
  }

  if (!clip || !asset) throw new Error("恢复任务状态异常，请重试");
  db.prepare("UPDATE clips SET status = 'rendering', updated_at = datetime('now') WHERE id = ? AND status IN ('derived','paused','render_failed','cancelled')").run(clip.id);
  const controller = new AbortController();
  activeRenders.set(jobId, controller);
  executeRender(jobId, clip.id, asset.source_path, job.output_path, clip.start_ms, clip.end_ms, !!asset.has_audio, controller.signal).catch((err) => {
    log.error(`渲染继续异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  });
  return getRenderJobById(jobId)!;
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

  const previousOutput = quarantineRenderArtifacts(job.output_path);
  invalidateApprovals(jobId, "渲染任务重试，原批准失效");
  db.prepare(
    "UPDATE render_jobs SET status = 'queued', progress_stage = 'queued', progress_percent = 0, error_code = NULL, error_message = NULL, updated_at = datetime('now') WHERE id = ? AND status IN ('failed','qa_failed','cancelled')"
  ).run(jobId);
  appendTaskEvent({
    taskId: jobId,
    eventType: "retrying",
    stage: "queued",
    message: previousOutput ? `任务重试，旧输出已保留为 ${path.basename(previousOutput)}` : "任务重试",
    payloadSafe: previousOutput ? { previousOutput: path.basename(previousOutput) } : undefined,
  });

  if (job.variant_id && job.batch_id) {
    const batch = db.prepare("SELECT * FROM batches WHERE id = ?").get(job.batch_id) as
      | { aspect_ratio: string; render_preset: string }
      | undefined;
    const segments = resolveSegments(job.variant_id);
    if (!batch || segments.length === 0) throw new Error("方案或批次已不存在");
    assertVariantEvidenceReady(segments.map((segment) => segment.evidenceStatus));
    enqueueRender(buildQueueItem(job.id, job.clip_id, job.output_path, segments, resolvePreset(batch, segments[0])));
    return getRenderJobById(jobId)!;
  }

  const clip = getClipById(job.clip_id);
  if (!clip) throw new Error(`关联片段不存在: ${job.clip_id}`);
  const asset = getAssetById(clip.asset_id);
  if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);
  db.prepare("UPDATE clips SET status = 'rendering', updated_at = datetime('now') WHERE id = ? AND status IN ('derived','paused','render_failed','cancelled')").run(clip.id);

  const controller = new AbortController();
  activeRenders.set(jobId, controller);
  executeRender(jobId, clip.id, asset.source_path, job.output_path, clip.start_ms, clip.end_ms, !!asset.has_audio, controller.signal).catch((err) => {
    log.error(`渲染重试异常: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  });

  return getRenderJobById(jobId)!;
}
