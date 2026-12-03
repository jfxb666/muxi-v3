import { randomUUID } from "node:crypto";
import { getProjectById } from "../services/project-service";
import { listAssets } from "../services/asset-service";
import { startProjectScan, getScanRun, latestScanRun, cancelProjectScan } from "../services/scan-service";
import { ensureSceneEvidence } from "../services/evidence-service";
import { ensureTranscriptEvidence } from "../services/transcription-service";
import { getWhisperStatus } from "../media/whisper";
import { getPersistedAgentRun, insertAgentRun, listPersistedAgentRuns, listAllPersistedAgentRuns, persistAgentRunEvent, pruneAgentRuns, setAgentRunScanId } from "./agent-run-store";
import { getEvidenceWatermark, recordRunAction } from "./agent-action-journal";

export type AgentRunTool = "scan_project" | "prepare_local_evidence";
export type AgentRunStatus = "queued" | "running" | "completed" | "completed_with_errors" | "cancelled" | "failed";
export interface AgentRunEvent {
  id: string;
  at: string;
  type: "info" | "progress" | "warning" | "success" | "error";
  message: string;
  progress?: number;
}
export interface AgentRunSnapshot {
  id: string;
  projectId: string;
  tool: AgentRunTool;
  status: AgentRunStatus;
  progress: number;
  currentStep: string;
  createdAt: string;
  updatedAt: string;
  linkedScanId?: string;
  result?: Record<string, number>;
  error?: string;
  events: AgentRunEvent[];
}
interface ActiveRun extends AgentRunSnapshot {
  cancelRequested: boolean;
  scanId?: string;
  abortController: AbortController;
  /** 本次任务真正开始执行的时刻，用于界定"这次新写入了什么"。 */
  actionStartedAt: string;
  /** 证据类任务开始前的 rowid 水位；撤销时只删除水位之后的行。 */
  evidenceWatermark: number | null;
}

const runs = new Map<string, ActiveRun>();
const MAX_RUNS = 30;
const MAX_EVIDENCE_ASSETS = 500;

function addEvent(run: ActiveRun, type: AgentRunEvent["type"], message: string, progress?: number): void {
  const lastEvent = run.events[run.events.length - 1];
  if (lastEvent && lastEvent.type === type && lastEvent.message === message && lastEvent.progress === progress) return;
  run.events.push({ id: randomUUID(), at: new Date().toISOString(), type, message, progress });
  if (run.events.length > 200) run.events.splice(0, run.events.length - 200);
  run.updatedAt = new Date().toISOString();
  if (progress !== undefined) run.progress = Math.max(0, Math.min(100, progress));
  run.currentStep = message;
  persistAgentRunEvent(run, run.events[run.events.length - 1]);
}

function snapshot(run: ActiveRun): AgentRunSnapshot {
  const {
    cancelRequested: _cancelRequested, scanId: _scanId, abortController: _abortController,
    actionStartedAt: _actionStartedAt, evidenceWatermark: _evidenceWatermark, ...safe
  } = run;
  return { ...safe, events: [...safe.events] };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getAgentRun(runId: string): AgentRunSnapshot | null {
  const run = runs.get(runId);
  return run ? snapshot(run) : getPersistedAgentRun(runId);
}

export function listAgentRuns(projectId: string): AgentRunSnapshot[] {
  return listPersistedAgentRuns(projectId, MAX_RUNS);
}
export function listAllAgentRuns(): AgentRunSnapshot[] {
  return listAllPersistedAgentRuns(50);
}

export function startAgentRun(input: { projectId: string; tool: AgentRunTool; approved: true }): AgentRunSnapshot {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error("项目不存在");
  if (!project.rights_confirmed_at) throw new Error("项目尚未确认素材版权或使用授权，不能启动本地处理");
  const active = listPersistedAgentRuns(input.projectId, MAX_RUNS).find((run) => ["queued", "running"].includes(run.status));
  if (active) throw new Error("当前项目已有 Agent 任务正在执行，请先等待或取消");

  if (input.tool === "scan_project") {
    const existingScan = latestScanRun(input.projectId);
    if (existingScan && ["queued", "running"].includes(existingScan.status)) {
      throw new Error("当前项目已有扫描任务正在执行，请先等待或在任务中心停止");
    }
  } else {
    const availableAssets = listAssets(input.projectId).filter((asset) => asset.availability_status === "available").length;
    if (availableAssets === 0) throw new Error("当前没有可用素材，请先扫描或导入视频");
    if (availableAssets > MAX_EVIDENCE_ASSETS) {
      throw new Error(`当前有 ${availableAssets} 个可用视频，单次 Agent 本地分析上限为 ${MAX_EVIDENCE_ASSETS} 个；请先分批处理`);
    }
  }

  const run: ActiveRun = {
    id: randomUUID(),
    projectId: input.projectId,
    tool: input.tool,
    status: "queued",
    progress: 0,
    currentStep: "任务已排队",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    events: [],
    cancelRequested: false,
    abortController: new AbortController(),
    actionStartedAt: new Date().toISOString(),
    evidenceWatermark: null,
  };
  runs.set(run.id, run);
  insertAgentRun(run);
  pruneAgentRuns(input.projectId, MAX_RUNS);
  addEvent(run, "info", "任务已通过用户确认，准备执行");
  setImmediate(() => {
    void executeRun(run).catch((error) => {
      run.status = "failed";
      run.error = error instanceof Error ? error.message.slice(0, 500) : "Agent 任务执行失败";
      addEvent(run, "error", run.error);
    }).finally(() => {
      // 记账必须在任务结束后做：只有真正写入过本机数据，才留下可撤销的台账。
      try {
        recordRunAction({
          projectId: run.projectId,
          runId: run.id,
          tool: run.tool,
          startedAt: run.actionStartedAt,
          scanId: run.scanId ?? null,
          evidenceWatermark: run.evidenceWatermark,
          result: run.result,
        });
      } catch {
        /* 台账写入失败不改变任务结论 */
      }
      if (["completed", "completed_with_errors", "cancelled", "failed"].includes(run.status)) runs.delete(run.id);
    });
  });
  return snapshot(run);
}

export function cancelAgentRun(runId: string): AgentRunSnapshot {
  const run = runs.get(runId);
  if (!run) {
    const persisted = getPersistedAgentRun(runId);
    if (persisted && ["completed", "completed_with_errors", "cancelled", "failed"].includes(persisted.status)) return persisted;
    throw new Error("Agent 任务当前不在执行中或不存在");
  }
  if (["completed", "completed_with_errors", "cancelled", "failed"].includes(run.status)) return snapshot(run);
  run.cancelRequested = true;
  run.abortController.abort();
  if (run.scanId) {
    try { cancelProjectScan(run.scanId); } catch { /* scan may already have finished */ }
  }
  addEvent(run, "warning", "已请求停止：正在取消当前本地进程；扫描任务会在当前文件处理完成后停止");
  return snapshot(run);
}

async function executeRun(run: ActiveRun): Promise<void> {
  if (run.cancelRequested) {
    run.status = "cancelled";
    addEvent(run, "warning", "任务在启动前已取消", 100);
    return;
  }
  run.status = "running";
  run.actionStartedAt = new Date().toISOString();
  addEvent(run, "info", "Agent 开始执行任务", 1);

  if (run.tool === "prepare_local_evidence") {
    // 先记录水位，之后所有新增证据行都可以精确对应到这次任务。
    run.evidenceWatermark = getEvidenceWatermark(run.projectId);
  }

  if (run.tool === "scan_project") {
    addEvent(run, "progress", "正在启动项目增量扫描", 5);
    const existingScan = latestScanRun(run.projectId);
    if (existingScan && ["queued", "running"].includes(existingScan.status)) {
      throw new Error("当前项目已有其他扫描任务正在执行；为避免接管或误取消该任务，请先在任务中心处理它");
    }
    const scan = startProjectScan({ projectId: run.projectId, mode: "incremental" });
    run.scanId = scan.id;
    run.linkedScanId = scan.id;
    setAgentRunScanId(run.id, scan.id);
    if (run.cancelRequested) {
      try { cancelProjectScan(scan.id); } catch { /* scan may have finished */ }
    }
    while (true) {
      const latest = getScanRun(scan.id);
      if (!latest) throw new Error("扫描任务状态丢失");
      const ratio = latest.discovered_count > 0
        ? Math.round((latest.processed_count / latest.discovered_count) * 90)
        : latest.status === "queued" ? 5 : 15;
      addEvent(run, "progress", `本地扫描处理中：已处理 ${latest.processed_count} / ${latest.discovered_count} 个视频`, Math.min(95, 5 + ratio));
      if (["completed", "completed_with_errors", "cancelled", "failed"].includes(latest.status)) {
        run.result = {
          discovered: latest.discovered_count,
          imported: latest.imported_count,
          updated: latest.updated_count,
          skipped: latest.skipped_count,
          failed: latest.failed_count,
        };
        run.status = latest.status === "completed" ? "completed"
          : latest.status === "completed_with_errors" ? "completed_with_errors"
          : latest.status === "cancelled" ? "cancelled" : "failed";
        if (latest.status === "failed") run.error = latest.error_message || "项目扫描失败";
        addEvent(run, run.status === "completed" ? "success" : run.status === "cancelled" ? "warning" : "error",
          `扫描结束：发现 ${latest.discovered_count}，新增 ${latest.imported_count}，更新 ${latest.updated_count}，跳过 ${latest.skipped_count}，失败 ${latest.failed_count}`, 100);
        return;
      }
      if (run.cancelRequested) {
        try { cancelProjectScan(scan.id); } catch { /* task may have ended */ }
      }
      await delay(500);
    }
  }

  const assets = listAssets(run.projectId).filter((asset) => asset.availability_status === "available");
  if (assets.length === 0) throw new Error("当前没有可用素材，请先扫描或导入视频");
  if (assets.length > MAX_EVIDENCE_ASSETS) {
    throw new Error(`当前有 ${assets.length} 个可用视频，单次 Agent 本地分析上限为 ${MAX_EVIDENCE_ASSETS} 个；请先分批处理`);
  }
  const asrReady = getWhisperStatus().ready;
  let sceneDone = 0;
  let sceneFallback = 0;
  let sceneFrameWarnings = 0;
  let transcriptDone = 0;
  let transcriptCached = 0;
  let failed = 0;
  let skipped = 0;
  let skippedNoAudio = 0;
  let skippedAsrUnavailable = 0;
  let transcriptNoSegments = 0;
  addEvent(run, "info", `已读取 ${assets.length} 个可用视频；所有处理均在本机完成`, 2);

  for (let index = 0; index < assets.length; index += 1) {
    if (run.cancelRequested) {
      run.status = "cancelled";
      run.result = { sceneDone, sceneFallback, sceneFrameWarnings, transcriptDone, transcriptCached, transcriptNoSegments, skippedNoAudio, skippedAsrUnavailable, failed, skipped, total: assets.length };
      addEvent(run, "warning", `任务已停止：完成 ${index} / ${assets.length} 个视频`, Math.round(index / assets.length * 100));
      return;
    }
    const asset = assets[index];
    const progress = Math.round(index / assets.length * 95);
    addEvent(run, "progress", `正在本地处理第 ${index + 1} / ${assets.length} 个视频`, progress);
    try {
      const scene = await ensureSceneEvidence(asset.id, { signal: run.abortController.signal });
      if (scene.sceneCount > 0) sceneDone += 1;
      else failed += 1;
      if (scene.fallback) sceneFallback += 1;
      sceneFrameWarnings += scene.frameWarnings || 0;
    } catch {
      if (run.cancelRequested) break;
      failed += 1;
    }
    if (run.cancelRequested) continue;
    if (asrReady && asset.has_audio) {
      try {
        const transcript = await ensureTranscriptEvidence(asset.id, { signal: run.abortController.signal });
        if (transcript.warning) {
          skipped += 1;
          transcriptNoSegments += 1;
        }
        else if (transcript.cached) transcriptCached += 1;
        else transcriptDone += 1;
      } catch {
        if (run.cancelRequested) break;
        failed += 1;
      }
    } else if (!asrReady && asset.has_audio) {
      skipped += 1;
      skippedAsrUnavailable += 1;
    } else if (!asset.has_audio) {
      skipped += 1;
      skippedNoAudio += 1;
    }
  }

  run.result = { sceneDone, sceneFallback, sceneFrameWarnings, transcriptDone, transcriptCached, failed, skipped, total: assets.length };
  const hasWarnings = failed > 0 || sceneFallback > 0 || sceneFrameWarnings > 0;
  run.status = run.cancelRequested ? "cancelled" : hasWarnings ? "completed_with_errors" : "completed";
  addEvent(run, run.cancelRequested ? "warning" : hasWarnings ? "warning" : "success",
    run.cancelRequested
      ? `任务已停止：场景证据就绪 ${sceneDone} 个（检测回退 ${sceneFallback} 个，关键帧失败 ${sceneFrameWarnings} 张），新转写 ${transcriptDone} 个，缓存转写 ${transcriptCached} 个，跳过 ${skipped} 个，失败 ${failed} 个`
      : `本地处理结束：场景证据就绪 ${sceneDone} 个（回退结果 ${sceneFallback} 个），新转写 ${transcriptDone} 个，缓存转写 ${transcriptCached} 个，跳过 ${skipped} 个，失败 ${failed} 个。素材内容未上传云端`, 100);
}
