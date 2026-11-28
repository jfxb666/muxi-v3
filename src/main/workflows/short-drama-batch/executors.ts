import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../../database/connection";
import { analyzeAsset, type AnalysisResult } from "../../ai/analysis-service";
import { isAutoRenderEligible } from "../../ai/evidence-logic";
import { ffprobeMedia, resolveFfmpegPath } from "../../media/ffmpeg";
import { ensureSceneEvidence, listEvidenceForAsset } from "../../services/evidence-service";
import { listStoryKnowledge } from "../../services/story-knowledge-service";
import { ensureTranscriptEvidence } from "../../services/transcription-service";
import * as assetService from "../../services/asset-service";
import * as projectService from "../../services/project-service";
import * as providerService from "../../services/provider-service";
import * as batchService from "../../services/batch-service";
import { DEFAULT_DEDUPE_THRESHOLD } from "../../services/variant-similarity";
import { listOutrosForVariants, listTemplatesForVariants } from "../../services/template-library-service";
import {
  computeWorkflowSourceFingerprint,
  computeWorkflowStageConfigHash,
  getWorkflowArtifactFilePath,
  writeWorkflowArtifact,
} from "../artifact-store";
import type { WorkflowArtifactInput, WorkflowValidationReport } from "../contracts";
import { createNativeJianyingDrafts, DEFAULT_MAX_NATIVE_COPY_BYTES, type NativeTimelineOutro, type NativeTimelineTemplate } from "./jianying-adapter";
import { registerWorkflowExecutor, type WorkflowExecutorContext, type WorkflowExecutorResult } from "../executor-registry-core";

const PRODUCER_VERSION = "muxi-short-drama-executors/0.2.0";
type AssetRow = ReturnType<typeof assetService.listAssets>[number];
type SourceInfo = { asset: AssetRow; relativePath: string; sizeBytes: number; mtimeMs: number; sourceFingerprint: string };

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("工作流阶段已取消");
}

async function collectSources(projectId: string, signal: AbortSignal): Promise<{ project: NonNullable<ReturnType<typeof projectService.getProjectById>>; sources: SourceInfo[]; fingerprint: string }> {
  const project = projectService.getProjectById(projectId);
  if (!project) throw new Error("工作流所属项目不存在");
  if (!project.rights_confirmed_at) throw new Error("项目素材授权记录已失效；请先重新确认项目授权再执行工作流");
  const assets = assetService.listAssets(projectId).filter((asset) => asset.availability_status === "available");
  const sources: SourceInfo[] = [];
  for (const asset of assets) {
    assertNotAborted(signal);
    const stat = await fs.promises.stat(asset.source_path);
    if (!stat.isFile()) continue;
    const relative = path.relative(project.root_path, asset.source_path).replace(/\\/g, "/");
    const relativePath = relative && !relative.startsWith("../") && relative !== ".." && !path.isAbsolute(relative)
      ? relative
      : `external/${asset.id}/${path.basename(asset.source_path)}`;
    const sourceFingerprint = computeWorkflowSourceFingerprint({
      sources: [{
        relativePath,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        ...(asset.content_hash ? { sha256: asset.content_hash } : {}),
      }],
      profileVersion: "short-drama-asset-source-v2",
    });
    sources.push({ asset, relativePath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs, sourceFingerprint });
  }
  if (sources.length === 0) throw new Error("项目没有可读取的本地视频素材；请先导入素材并检查目录权限");
  const fingerprint = computeWorkflowSourceFingerprint({
    sources: sources.map((source) => ({
      relativePath: source.relativePath,
      sizeBytes: source.sizeBytes,
      mtimeMs: source.mtimeMs,
      ...(source.asset.content_hash ? { sha256: source.asset.content_hash } : {}),
    })),
    profileVersion: "short-drama-source-v2",
  });
  return { project, sources, fingerprint };
}

function inputArtifacts(context: WorkflowExecutorContext, stageIds: string[]): WorkflowArtifactInput[] {
  return context.run.stages
    .filter((stage) => stageIds.includes(stage.id))
    .flatMap((stage) => stage.artifacts);
}

function assertSourceFingerprint(inputs: WorkflowArtifactInput[], currentFingerprint: string, stageId: string): void {
  const stale = inputs.filter((artifact) => artifact.sourceFingerprint && artifact.sourceFingerprint !== currentFingerprint);
  if (stale.length > 0) {
    throw new Error(`素材在工作流阶段「${stageId}」之间发生变化（${stale.map((item) => item.producerStageId + "/" + item.key).join("、")}）；请先失效该阶段及下游，再重新处理`);
  }
}

async function persistJson(
  context: WorkflowExecutorContext,
  key: string,
  value: unknown,
  mediaType: string,
  sourceFingerprint: string,
  inputs: WorkflowArtifactInput[],
  config: Record<string, unknown> = context.stage.config,
): Promise<WorkflowArtifactInput> {
  const stageConfigHash = computeWorkflowStageConfigHash({
    config,
    inputs: inputs.filter((item) => !!item.sha256).map((item) => ({ key: item.key, sha256: item.sha256! })),
  });
  return writeWorkflowArtifact({
    runId: context.run.id,
    stageId: context.stage.id,
    key,
    mediaType,
    data: Buffer.from(JSON.stringify(value, null, 2), "utf8"),
    sourceFingerprint,
    stageConfigHash,
    producerVersion: PRODUCER_VERSION,
    metadata: { workflowId: context.run.workflowId, stageId: context.stage.id, inputArtifactKeys: inputs.map((item) => item.key) },
  });
}

async function persistText(
  context: WorkflowExecutorContext,
  key: string,
  value: string,
  mediaType: string,
  sourceFingerprint: string,
  inputs: WorkflowArtifactInput[],
): Promise<WorkflowArtifactInput> {
  const stageConfigHash = computeWorkflowStageConfigHash({
    config: context.stage.config,
    inputs: inputs.filter((item) => !!item.sha256).map((item) => ({ key: item.key, sha256: item.sha256! })),
  });
  return writeWorkflowArtifact({
    runId: context.run.id,
    stageId: context.stage.id,
    key,
    mediaType,
    data: Buffer.from(value, "utf8"),
    sourceFingerprint,
    stageConfigHash,
    producerVersion: PRODUCER_VERSION,
    metadata: { workflowId: context.run.workflowId, stageId: context.stage.id, inputArtifactKeys: inputs.map((item) => item.key) },
  });
}

function validation(validator: string, summary: string, checks: WorkflowValidationReport["checks"]): WorkflowValidationReport {
  return { status: checks.length > 0 && checks.every((item) => item.passed) ? "PASS" : "FAIL", validator, version: PRODUCER_VERSION, checkedAt: new Date().toISOString(), checks, summary };
}

function formatSrtTime(ms: number): string {
  const value = Math.max(0, Math.floor(ms));
  const hours = Math.floor(value / 3_600_000);
  const minutes = Math.floor((value % 3_600_000) / 60_000);
  const seconds = Math.floor((value % 60_000) / 1000);
  const millis = value % 1000;
  return `${String(hours).padStart(2,"0")}:${String(minutes).padStart(2,"0")}:${String(seconds).padStart(2,"0")},${String(millis).padStart(3,"0")}`;
}

async function runFfmpegSilenceDetection(
  filePath: string,
  signal: AbortSignal,
  noiseDb: number,
  minDuration: number,
  durationMs: number | null,
): Promise<Array<{ startMs: number; endMs: number; durationMs: number }>> {
  assertNotAborted(signal);
  const args = ["-hide_banner", "-nostats", "-i", filePath, "-vn", "-af", `silencedetect=noise=${noiseDb}dB:d=${minDuration}`, "-f", "null", "-"];
  const events: Array<{ type: "start" | "end"; seconds: number }> = [];
  let stderrTail = "";
  let pendingLine = "";
  const pattern = /silence_(start|end):\\s*([0-9]+(?:\\.[0-9]+)?)/g;
  const parseLine = (line: string) => {
    for (const match of line.matchAll(pattern)) {
      events.push({ type: match[1] as "start" | "end", seconds: Number(match[2]) });
    }
  };
  await new Promise<void>((resolve, reject) => {
    const child = spawn(resolveFfmpegPath(), args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => { child.kill(); finish(new Error("工作流阶段已取消")); };
    signal.addEventListener("abort", abort, { once: true });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-4000);
      const lines = (pendingLine + text).split(/\r?\n/);
      pendingLine = lines.pop() || "";
      for (const line of lines) parseLine(line);
    });
    child.on("error", (error) => finish(new Error(`FFmpeg 音频分析启动失败：${error.message}`)));
    child.on("close", (code) => {
      if (pendingLine) parseLine(pendingLine);
      if (signal.aborted) finish(new Error("工作流阶段已取消"));
      else if (code !== 0) finish(new Error(`FFmpeg 音频分析退出码 ${code}：${stderrTail.slice(-800)}`));
      else finish();
    });
  });
  const pauses: Array<{ startMs: number; endMs: number; durationMs: number }> = [];
  let openStart: number | null = null;
  for (const event of events) {
    if (event.type === "start") {
      openStart = event.seconds;
    } else if (openStart !== null && event.seconds >= openStart) {
      const startMs = Math.round(openStart * 1000), endMs = Math.round(event.seconds * 1000);
      pauses.push({ startMs, endMs, durationMs: endMs - startMs });
      openStart = null;
    }
  }
  if (openStart !== null) {
    const startMs = Math.round(openStart * 1000);
    const endMs = durationMs !== null && durationMs > startMs ? durationMs : startMs;
    pauses.push({ startMs, endMs, durationMs: endMs - startMs });
  }
  return pauses;
}

async function executeInventory(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const { sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  const offsets = sources.map(({ asset, relativePath, sizeBytes }) => ({
    assetId: asset.id, relativePath, durationMs: asset.duration_ms, width: asset.width, height: asset.height,
    fps: asset.fps, hasAudio: asset.has_audio === 1, sizeBytes, contentHash: asset.content_hash,
  }));
  const artifact = await persistJson(context, "offsets", { schemaVersion: 1, projectId: context.run.projectId, assets: offsets }, "application/json", fingerprint, []);
  return { artifacts: [artifact], validation: validation("short-drama.inventory", "本地素材盘点完成", [
    { id: "available-assets", passed: offsets.length > 0, message: `已读取 ${offsets.length} 个可用视频素材` },
    { id: "timeline-metadata", passed: offsets.every((item) => item.durationMs !== null && item.durationMs > 0), message: "素材时长与时间轴元数据完整" },
  ]) };
}

async function executeSubtitleEvidence(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const { sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  const inputs = inputArtifacts(context, ["inventory"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const subtitleRows: Array<{ assetId: string; relativePath: string; startMs: number; endMs: number; text: string }> = [];
  let sceneCount = 0, audioAssetCount = 0, transcriptCount = 0;
  for (const source of sources) {
    assertNotAborted(context.signal);
    const scene = await ensureSceneEvidence(source.asset.id, { signal: context.signal });
    sceneCount += scene.sceneCount;
    if (source.asset.has_audio === 1) audioAssetCount++;
    const transcript = await ensureTranscriptEvidence(source.asset.id, { signal: context.signal });
    transcriptCount += transcript.segments.length;
    const rows = listEvidenceForAsset(source.asset.id, "transcript");
    for (const row of rows) subtitleRows.push({ assetId: source.asset.id, relativePath: source.relativePath, startMs: row.start_ms, endMs: row.end_ms, text: row.text });
  }
  if (audioAssetCount > 0 && transcriptCount === 0) throw new Error("已检测到音轨，但没有获得任何本地转写片段；请检查 Whisper 安装和素材音轨");
  const srt = subtitleRows.map((row, index) => `${index + 1}\n${formatSrtTime(row.startMs)} --> ${formatSrtTime(row.endMs)}\n[${row.relativePath}] ${row.text}\n`).join("\n");
  const tsv = ["asset_id\trelative_path\tstart_ms\tend_ms\ttext", ...subtitleRows.map((row) => [row.assetId,row.relativePath,row.startMs,row.endMs,row.text.replace(/[\t\r\n]+/g," ")].join("\t"))].join("\n");
  const artifacts = [
    await persistText(context, "subtitle_timeline", srt, "text/plain", fingerprint, inputs),
    await persistText(context, "subtitles_absolute", tsv, "text/tab-separated-values", fingerprint, inputs),
  ];
  return { artifacts, validation: validation("short-drama.subtitle-evidence", "本地场景与对白时间轴已生成", [
    { id: "scene-evidence", passed: sceneCount > 0, message: `已登记 ${sceneCount} 个本地场景区间` },
    { id: "transcript-coverage", passed: audioAssetCount === 0 || transcriptCount > 0, message: `含音轨素材 ${audioAssetCount} 个，转写片段 ${transcriptCount} 条` },
  ]) };
}

async function executeAudioIndex(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const { sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  const noiseDb = typeof context.stage.config.noiseDb === "number" ? Math.max(-80, Math.min(-10, context.stage.config.noiseDb)) : -35;
  const minDuration = typeof context.stage.config.minSilenceSeconds === "number" ? Math.max(0.1, Math.min(3, context.stage.config.minSilenceSeconds)) : 0.25;
  const inputs = inputArtifacts(context, ["inventory"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const pauses: Array<{ assetId: string; relativePath: string; startMs: number; endMs: number; durationMs: number }> = [];
  const scanned: Array<{ assetId: string; relativePath: string; hasAudio: boolean; pauseCount: number }> = [];
  for (const source of sources) {
    assertNotAborted(context.signal);
    const hasAudio = source.asset.has_audio === 1;
    const found = hasAudio ? await runFfmpegSilenceDetection(source.asset.source_path, context.signal, noiseDb, minDuration, source.asset.duration_ms) : [];
    scanned.push({ assetId: source.asset.id, relativePath: source.relativePath, hasAudio, pauseCount: found.length });
    for (const item of found) pauses.push({ assetId: source.asset.id, relativePath: source.relativePath, ...item });
  }
  const config = { noiseDb, minSilenceSeconds: minDuration, detector: "ffmpeg-silencedetect" };
  const artifacts = [
    await persistJson(context, "audio_index_manifest", { schemaVersion: 1, ...config, assets: scanned }, "application/json", fingerprint, inputs, config),
    await persistJson(context, "pauses", { schemaVersion: 1, ...config, pauses }, "application/json", fingerprint, inputs, config),
  ];
  return { artifacts, validation: validation("short-drama.audio-index", "本地音轨停顿索引完成", [
    { id: "audio-scanned", passed: scanned.length > 0, message: `扫描 ${scanned.filter((item) => item.hasAudio).length} 个含音轨素材、${scanned.filter((item) => !item.hasAudio).length} 个无音轨素材` },
    { id: "pause-index", passed: pauses.every((item) => item.endMs >= item.startMs), message: `记录 ${pauses.length} 个静音区间；检测阈值 ${noiseDb} dB / ${minDuration}s` },
  ]) };
}

async function executeStoryUnderstanding(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const { sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  const role = providerService.getRoleStatus("story_analysis");
  const provider = providerService.getProviderForRole("story_analysis");
  if (!role?.ready || !provider) throw new Error(role?.reason || "未配置 story_analysis 模型角色；请先在设置中分配 Provider");
  const inputs = inputArtifacts(context, ["ocr"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const targetCount = typeof context.stage.config.targetCount === "number" ? Math.max(1, Math.min(20, Math.floor(context.stage.config.targetCount))) : 5;
  const analysisConfigHash = computeWorkflowStageConfigHash({
    config: context.stage.config,
    inputs: [],
    parameters: { providerId: provider.id, baseUrl: provider.baseUrl, model: provider.defaultModel, targetCount, promptVersion: "analysis-v4-story-graph-multimodal" },
  });
  const analysisRunIds: string[] = [];
  const summaries: Array<{ assetId: string; summary: string; candidatesCreated: number; evidencedCount: number; inferredCount: number; storyGraphCounts: AnalysisResult["storyGraphCounts"] | null; analysisRunId: string }> = [];
  for (const source of sources) {
    assertNotAborted(context.signal);
    const result = await analyzeAsset({
      projectId: context.run.projectId,
      assetId: source.asset.id,
      provider,
      targetCount,
      includeVisualEvidence: context.stage.config.includeVisualEvidence === true,
      workflowRunId: context.run.id,
      workflowSourceFingerprint: source.sourceFingerprint,
      workflowConfigHash: analysisConfigHash,
    });
    if (!result.ok) throw new Error(result.errorSummary || `素材剧情分析失败：${source.relativePath}`);
    if (!result.analysisRunId) throw new Error(`素材剧情分析未返回可追踪的 analysisRunId：${source.relativePath}`);
    analysisRunIds.push(result.analysisRunId);
    summaries.push({
      assetId: source.asset.id,
      summary: result.summary || "",
      candidatesCreated: result.candidatesCreated || 0,
      evidencedCount: result.evidencedCount || 0,
      inferredCount: result.inferredCount || 0,
      storyGraphCounts: result.storyGraphCounts ?? null,
      analysisRunId: result.analysisRunId,
    });
  }
  const placeholders = analysisRunIds.map(() => "?").join(",");
  const rows = getDatabase().prepare(
    `SELECT id,asset_id,start_ms,end_ms,reason,evidence_status,confidence,risk_flags,review_status,analysis_run_id
       FROM candidates
      WHERE project_id=? AND analysis_run_id IN (${placeholders})
      ORDER BY created_at ASC`
  ).all(context.run.projectId,...analysisRunIds) as Array<{
    id:string;asset_id:string;start_ms:number;end_ms:number;reason:string;evidence_status:string;
    confidence:string;risk_flags:string;review_status:string;analysis_run_id:string;
  }>;
  const candidates = rows.map((item) => ({
    id:item.id, assetId:item.asset_id, startMs:item.start_ms, endMs:item.end_ms, reason:item.reason,
    evidenceStatus:item.evidence_status, confidence:item.confidence,
    riskFlags:(()=>{try{return JSON.parse(item.risk_flags||"[]");}catch{return [];}})(),
    reviewStatus:item.review_status, analysisRunId:item.analysis_run_id,
  }));
  if (candidates.length === 0) throw new Error("剧情理解没有生成可复用的高光候选；请检查模型输出和素材对白证据");
  const storyConfig = { ...context.stage.config, providerId: provider.id, baseUrl: provider.baseUrl, model: provider.defaultModel, targetCount, promptVersion: "analysis-v4-story-graph-multimodal" };
  const knowledgeGraph = listStoryKnowledge(context.run.projectId);
  const artifacts = [
    await persistJson(context, "story_map", { schemaVersion:2, assets:summaries, knowledgeGraph }, "application/json", fingerprint, inputs, storyConfig),
    await persistJson(context, "hook_pool", { schemaVersion:1, candidates }, "application/json", fingerprint, inputs, storyConfig),
  ];
  return { artifacts, validation: validation("short-drama.story-understanding", "剧情理解与候选池已生成；候选仍需人工审核", [
    { id:"asset-analysis", passed:summaries.length>0, message:`完成 ${summaries.length} 个素材的剧情分析；已提取人物/实体 ${summaries.reduce((sum,item)=>sum+(item.storyGraphCounts?.entities??0),0)}、事件 ${summaries.reduce((sum,item)=>sum+(item.storyGraphCounts?.events??0),0)}；相同工作流来源和配置的重试会复用已完成分析` },
    { id:"hook-candidates", passed:candidates.length>0, message:`复用/生成 ${candidates.length} 条候选，其中 ${candidates.filter((item)=>item.evidenceStatus==="verified").length} 条具备可追溯证据；全部候选仍需审核` },
  ]) };
}

async function executeDurationSolver(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const { fingerprint } = await collectSources(context.run.projectId, context.signal);
  const inputs = inputArtifacts(context, ["story-understanding"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const batches = batchService.listBatches(context.run.projectId);
  const configuredBatchId = typeof context.stage.config.batchId === "string" ? context.stage.config.batchId : null;
  let selected = configuredBatchId ? batches.find((item) => item.id === configuredBatchId) : undefined;
  if (configuredBatchId && !selected) throw new Error("阶段配置的 batchId 不存在或不属于当前项目");
  if (!configuredBatchId) {
    // Stable identity makes retries idempotent. A source fingerprint change creates a fresh batch instead of reusing stale variants.
    const workflowBatchName = `MUXI-WF-${context.run.id.slice(0, 8)}-${fingerprint.slice(0, 8)}`;
    selected = batches.find((item) => item.name === workflowBatchName);
    if (!selected) {
      const targetCount = typeof context.stage.config.targetCount === "number" ? Math.max(1, Math.min(20, Math.floor(context.stage.config.targetCount))) : 10;
      const minCount = typeof context.stage.config.minCount === "number" ? Math.max(1, Math.min(targetCount, Math.floor(context.stage.config.minCount))) : 1;
      const maxCount = typeof context.stage.config.maxCount === "number" ? Math.max(targetCount, Math.min(20, Math.floor(context.stage.config.maxCount))) : targetCount;
      const durationMinSec = typeof context.stage.config.durationMinSec === "number" ? Math.max(5, Math.min(300, Math.floor(context.stage.config.durationMinSec))) : 30;
      const durationMaxSec = typeof context.stage.config.durationMaxSec === "number" ? Math.max(durationMinSec + 1, Math.min(600, Math.floor(context.stage.config.durationMaxSec))) : 60;
      const durationToleranceSec = typeof context.stage.config.durationToleranceSec === "number" ? Math.max(0, Math.min(600, Math.floor(context.stage.config.durationToleranceSec))) : 30;
      const dedupeThreshold = typeof context.stage.config.dedupeThreshold === "number" ? Math.max(0, Math.min(1, context.stage.config.dedupeThreshold)) : DEFAULT_DEDUPE_THRESHOLD;
      selected = batchService.createBatch({
        projectId: context.run.projectId,
        name: workflowBatchName,
        targetCount,
        minCount,
        maxCount,
        durationMinSec,
        durationMaxSec,
        durationToleranceSec,
        qualityThreshold: typeof context.stage.config.qualityThreshold === "string" ? context.stage.config.qualityThreshold : "medium",
        dedupeThreshold,
        strategy: typeof context.stage.config.strategy === "string" ? context.stage.config.strategy : "auto",
        platform: "generic",
        aspectRatio: "original",
      });
    }
  }
  if (!selected) throw new Error("无法为当前工作流确定批次");
  let variants = batchService.listVariants(selected.id);
  if (variants.length === 0) {
    const result = batchService.generateBatchPlan(selected.id, { onlyIfEmpty: true });
    if (!result.ok) throw new Error(result.errorSummary || "组合求解未生成可用方案");
    variants = batchService.listVariants(selected.id);
  }
  if (variants.length === 0) throw new Error("组合求解没有生成任何方案");
  const rows = variants.flatMap((variant) => batchService.listVariantSegments(variant.id).map((segment) => [
    selected!.id,variant.id,segment.order_index,segment.candidate_id,segment.asset_id,
    segment.effective_start_ms,segment.effective_end_ms,segment.role,
  ].join("\t")));
  const tsv = ["batch_id\tvariant_id\torder_index\tcandidate_id\tasset_id\tstart_ms\tend_ms\trole", ...rows].join("\n");
  const artifact = await persistText(context, "edit_plan", tsv, "text/tab-separated-values", fingerprint, inputs);
  return { artifacts:[artifact], validation:validation("short-drama.duration-solver", "确定性组合求解已生成方案", [
    { id:"batch-plan", passed:variants.length>0, message:`批次 ${selected.id} 生成/复用 ${variants.length} 条方案` },
    { id:"segments", passed:rows.length>0, message:`方案共包含 ${rows.length} 个时间线片段` },
    { id:"batch-isolated", passed:selected.name.startsWith("MUXI-WF-") || configuredBatchId === selected.id, message:"工作流批次与当前工作流来源可追踪，且不会覆盖已有方案" },
  ]) };
}

async function readArtifactText(context: WorkflowExecutorContext, stageId: string, key: string): Promise<string> {
  const artifact = context.run.stages.find((stage) => stage.id === stageId)?.artifacts.find((item) => item.key === key);
  if (!artifact?.sha256 || !artifact.uri) throw new Error(`缺少上游产物：${stageId}/${key}`);
  const filePath = await getWorkflowArtifactFilePath({ runId:context.run.id,stageId,key,uri:artifact.uri,sha256:artifact.sha256 });
  return fs.promises.readFile(filePath,"utf8");
}

async function executeAudioSnap(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const plan = await readArtifactText(context,"duration-solver","edit_plan");
  const pausesRaw = await readArtifactText(context,"audio-index","pauses");
  const pausesData = JSON.parse(pausesRaw) as { pauses:Array<{assetId:string;startMs:number;endMs:number}> };
  const { fingerprint } = await collectSources(context.run.projectId,context.signal);
  const inputs = inputArtifacts(context,["duration-solver","audio-index"]);
  assertSourceFingerprint(inputs,fingerprint,context.stage.id);
  const lines = plan.trim().split(/\r?\n/);
  const header = lines.shift();
  if (header !== "batch_id\tvariant_id\torder_index\tcandidate_id\tasset_id\tstart_ms\tend_ms\trole") throw new Error("组合计划格式不匹配，无法执行音频落点吸附");
  const output = [`${header}\tsnap_delta_ms\tsnap_applied`];
  let snappedCount = 0, maxAppliedDeltaMs = 0, outOfBounds = 0;
  for (const line of lines) {
    assertNotAborted(context.signal);
    const columns = line.split("\t");
    if (columns.length !== 8) throw new Error("组合计划包含格式错误的时间线行");
    const endMs = Number(columns[6]), assetId = columns[4], startMs = Number(columns[5]);
    const nearest = pausesData.pauses.filter((pause) => pause.assetId === assetId).map((pause) => pause.startMs)
      .filter((candidate) => candidate > startMs + 1000 && candidate <= endMs)
      .sort((a,b) => Math.abs(a-endMs)-Math.abs(b-endMs))[0];
    const delta = nearest === undefined ? 0 : nearest-endMs;
    const apply = nearest !== undefined && Math.abs(delta) <= 1200;
    if (apply) {
      if (Math.abs(delta) > 1200 || nearest <= startMs) outOfBounds++;
      maxAppliedDeltaMs = Math.max(maxAppliedDeltaMs, Math.abs(delta));
      columns[6] = String(nearest);
      snappedCount++;
    }
    output.push([...columns,String(apply?delta:0),String(apply)].join("\t"));
  }
  const artifact = await persistText(context,"snapped_plan",output.join("\n"),"text/tab-separated-values",fingerprint,inputs);
  return { artifacts:[artifact],validation:validation("short-drama.audio-snap","基于本地 FFmpeg 静音区间生成音频落点建议",[
    {id:"plan-rows",passed:output.length>1,message:`处理 ${output.length-1} 个时间线片段`},
    {id:"snap-bounds",passed:outOfBounds===0,message:`吸附 ${snappedCount} 个片段终点；实际最大偏移 ${maxAppliedDeltaMs}ms（上限 1200ms）；越界 ${outOfBounds} 处；未写回原方案`},
  ]) };
}

async function executeValidateIterate(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const textPlan = await readArtifactText(context,"audio-snap","snapped_plan");
  const lines = textPlan.trim().split(/\r?\n/), header = lines.shift();
  if (!header?.startsWith("batch_id\tvariant_id\torder_index")) throw new Error("音频落点计划格式无效");
  const grouped = new Map<string,Array<{candidateId:string;assetId:string;startMs:number;endMs:number;order:number}>>();
  for (const line of lines) {
    const c = line.split("\t");
    if (c.length !== 10) throw new Error("音频落点计划包含格式错误的行");
    const list = grouped.get(c[1]) || [];
    list.push({candidateId:c[3],assetId:c[4],startMs:Number(c[5]),endMs:Number(c[6]),order:Number(c[2])});
    grouped.set(c[1],list);
  }
  const db = getDatabase();
  const variants = Array.from(grouped.entries()).map(([variantId,segments]) => {
    const variant = db.prepare("SELECT v.id,b.duration_min_sec,b.duration_max_sec,b.duration_tolerance_sec FROM variants v JOIN batches b ON b.id=v.batch_id WHERE v.id=? AND b.project_id=?").get(variantId,context.run.projectId) as {id:string;duration_min_sec:number;duration_max_sec:number;duration_tolerance_sec:number}|undefined;
    const errors:string[]=[];
    if(!variant) errors.push("方案不存在或不属于当前项目");
    let total=0;
    const sourceSegments = batchService.listVariantSegments(variantId);
    if(sourceSegments.length!==segments.length) errors.push("计划片段数量与持久化方案不一致");
    // SPEC-09：中间整集段没有候选，只能按素材本身校验可用性与时间边界。
    type SegmentSource =
      | { continuous: true; duration_ms: number | null; availability_status: string }
      | { continuous: false; review_status: string; evidence_status: string; start_ms: number; end_ms: number; duration_ms: number | null; availability_status: string };
    const candidateRows = segments.map((segment): SegmentSource | undefined => {
      if (!segment.candidateId) {
        const asset = db.prepare("SELECT a.duration_ms,a.availability_status FROM assets a WHERE a.id=? AND a.project_id=?").get(segment.assetId, context.run.projectId) as { duration_ms: number | null; availability_status: string } | undefined;
        return asset ? { continuous: true, duration_ms: asset.duration_ms, availability_status: asset.availability_status } : undefined;
      }
      const row = db.prepare("SELECT c.review_status,c.evidence_status,c.start_ms,c.end_ms,a.duration_ms,a.availability_status FROM candidates c JOIN assets a ON a.id=c.asset_id WHERE c.id=? AND c.project_id=? AND c.asset_id=?").get(segment.candidateId, context.run.projectId, segment.assetId) as { review_status: string; evidence_status: string; start_ms: number; end_ms: number; duration_ms: number | null; availability_status: string } | undefined;
      return row ? { continuous: false, ...row } : undefined;
    });
    segments.forEach((segment,index) => {
      total += segment.endMs-segment.startMs;
      if(!Number.isFinite(segment.startMs)||!Number.isFinite(segment.endMs)||segment.endMs<=segment.startMs) errors.push(`片段 ${index+1} 时间码不是有效正数区间`);
      const sourceSegment=sourceSegments[index];
      if(!sourceSegment||sourceSegment.candidate_id!==segment.candidateId||sourceSegment.asset_id!==segment.assetId||sourceSegment.effective_start_ms!==segment.startMs||segment.endMs>sourceSegment.effective_end_ms) errors.push(`片段 ${index+1} 与原始方案不一致，或吸附后超出原候选边界`);
      const candidate = candidateRows[index];
      if(!candidate) errors.push(`片段 ${index+1} 的候选/素材关联无效`);
      else if(candidate.continuous) {
        if(candidate.availability_status!=="available") errors.push(`素材 ${segment.assetId.slice(0,8)} 当前不可用`);
        if(segment.startMs<0||segment.endMs<=segment.startMs||(candidate.duration_ms!==null&&segment.endMs>candidate.duration_ms)) errors.push(`片段 ${index+1} 时间范围无效或超出素材`);
      } else {
        if(candidate.review_status!=="approved") errors.push(`候选 ${segment.candidateId.slice(0,8)} 尚未人工批准`);
        if(!isAutoRenderEligible(candidate.evidence_status)) errors.push(`候选 ${segment.candidateId.slice(0,8)} 缺少可追溯证据`);
        if(candidate.availability_status!=="available") errors.push(`素材 ${segment.assetId.slice(0,8)} 当前不可用`);
        if(segment.startMs<0||segment.endMs<=segment.startMs||(candidate.duration_ms!==null&&segment.endMs>candidate.duration_ms)) errors.push(`片段 ${index+1} 时间范围无效或超出素材`);
      }
      if(segment.candidateId && segments.slice(0,index).some((other)=>other.candidateId===segment.candidateId)) errors.push(`候选 ${segment.candidateId.slice(0,8)} 在同一方案中重复`);
      if(segments.slice(0,index).some((other)=>other.assetId===segment.assetId&&Math.min(other.endMs,segment.endMs)-Math.max(other.startMs,segment.startMs)>500)) errors.push(`片段 ${index+1} 与前序片段时间重叠`);
    });
    if(variant){
      // Same tolerance rule as variant-validator: only the upper bound is tolerated, the lower bound stays strict.
      const minMs=variant.duration_min_sec*1000;
      const maxMs=(variant.duration_max_sec+variant.duration_tolerance_sec)*1000;
      if(total<minMs||total>maxMs) errors.push(`方案总时长 ${(total/1000).toFixed(1)}s 不在 ${variant.duration_min_sec}-${variant.duration_max_sec}s（含 ${variant.duration_tolerance_sec}s 容差）范围`);
    }
    return {variantId,segmentCount:segments.length,totalDurationMs:total,errors,passed:errors.length===0};
  });
  const { fingerprint } = await collectSources(context.run.projectId,context.signal);
  const inputs = inputArtifacts(context,["audio-snap"]);
  assertSourceFingerprint(inputs,fingerprint,context.stage.id);
  const failed = variants.filter((item)=>!item.passed);
  const report = {schemaVersion:1,checkedAt:new Date().toISOString(),variantCount:variants.length,passedCount:variants.length-failed.length,failedCount:failed.length,variants};
  const artifact = await persistJson(context,"validation_report",report,"application/json",fingerprint,inputs);
  const reportValidation = validation("short-drama.plan-validation","独立校验音频落点计划",[
    {id:"variant-count",passed:variants.length>0,message:`校验 ${variants.length} 条方案`},
    {id:"variant-rules",passed:failed.length===0,message:failed.length===0?"所有方案通过候选审核、证据、素材可用性、时间边界和时长约束":failed.map((item)=>`${item.variantId.slice(0,8)}：${item.errors.join("；")}`).join(" | ").slice(0,900)},
  ]);
  if(reportValidation.status!=="PASS") throw new Error(reportValidation.summary);
  return {artifacts:[artifact],validation:reportValidation};
}

async function executeDraftBuild(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const plan = await readArtifactText(context, "audio-snap", "snapped_plan");
  const reportText = await readArtifactText(context, "validate-iterate", "validation_report");
  const report = JSON.parse(reportText) as { variantCount: number; passedCount: number; failedCount: number; variants: Array<{ variantId: string; passed: boolean }> };
  if (!report || report.failedCount !== 0 || report.passedCount !== report.variantCount || report.variantCount < 1 || !Array.isArray(report.variants) || !report.variants.every((variant) => variant.passed)) {
    throw new Error("独立方案校验报告不存在、未通过或没有可交付方案，已阻止生成时间线包");
  }
  const validatedVariantIds = new Set(report.variants.map((variant) => variant.variantId));
  const { project, sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  const inputs = inputArtifacts(context, ["audio-snap", "validate-iterate"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const lines = plan.trim().split(/\r?\n/);
  const header = lines.shift();
  if (header !== "batch_id\tvariant_id\torder_index\tcandidate_id\tasset_id\tstart_ms\tend_ms\trole\tsnap_delta_ms\tsnap_applied") {
    throw new Error("已校验时间线计划格式不匹配，无法生成交付包");
  }
  const byAsset = new Map(sources.map((source) => [source.asset.id, source]));
  const groups = new Map<string, Array<{ orderIndex: number; candidateId: string; assetId: string; sourcePath: string; relativePath: string; startMs: number; endMs: number; durationMs: number; role: string; snapDeltaMs: number; snapApplied: boolean; evidenceStatus: string }>>();
  const db = getDatabase();
  let batchId = "";
  for (const line of lines) {
    assertNotAborted(context.signal);
    const columns = line.split("\t");
    if (columns.length !== 10) throw new Error("时间线计划包含无效字段数");
    const [rowBatchId, variantId, orderText, candidateId, assetId, startText, endText, role, deltaText, appliedText] = columns;
    if (!validatedVariantIds.has(variantId)) throw new Error("方案未包含在通过校验的报告中：" + variantId);
    const source = byAsset.get(assetId);
    if (!source) throw new Error("时间线引用了当前项目中不可用的素材：" + assetId);
    const startMs = Number(startText), endMs = Number(endText), orderIndex = Number(orderText), snapDeltaMs = Number(deltaText);
    if (!Number.isSafeInteger(orderIndex) || orderIndex < 0 || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || startMs < 0 || (source.asset.duration_ms !== null && endMs > source.asset.duration_ms)) {
      throw new Error("时间线包含无效或越界的片段时间码");
    }
    // SPEC-09：中间整集段没有候选，按素材可用性放行；首尾段仍要求候选已批准且证据可用。
    const candidate = candidateId
      ? db.prepare("SELECT review_status,evidence_status,asset_id FROM candidates WHERE id=? AND project_id=?").get(candidateId, context.run.projectId) as { review_status: string; evidence_status: string; asset_id: string } | undefined
      : undefined;
    if (candidateId) {
      if (!candidate || candidate.asset_id !== assetId || candidate.review_status !== "approved" || !isAutoRenderEligible(candidate.evidence_status)) {
        throw new Error("候选审核状态或证据状态已变化，已阻止生成交付包：" + candidateId);
      }
    } else if (source.asset.availability_status !== "available") {
      throw new Error("连续成片的中间素材当前不可用，已阻止生成交付包：" + assetId);
    }
    const variant = db.prepare("SELECT v.id,v.title,v.strategy_type,v.hook,v.synopsis,b.id AS batch_id FROM variants v JOIN batches b ON b.id=v.batch_id WHERE v.id=? AND b.project_id=?").get(variantId, context.run.projectId) as { id: string; title: string; strategy_type: string; hook: string; synopsis: string; batch_id: string } | undefined;
    if (!variant || variant.batch_id !== rowBatchId) throw new Error("方案与批次的项目关联无效：" + variantId);
    if (batchId && batchId !== rowBatchId) throw new Error("单次交付包包含多个批次，已停止自动合并");
    batchId = rowBatchId;
    const group = groups.get(variantId) || [];
    group.push({
      orderIndex, candidateId, assetId, sourcePath: source.asset.source_path, relativePath: source.relativePath,
      startMs, endMs, durationMs: endMs - startMs, role,
      snapDeltaMs: Number.isFinite(snapDeltaMs) ? snapDeltaMs : 0, snapApplied: appliedText === "true",
      evidenceStatus: candidate?.evidence_status ?? "continuous",
    });
    groups.set(variantId, group);
  }
  if (groups.size !== report.variantCount) throw new Error("交付包方案数量与独立校验报告不一致");
  const variants = Array.from(groups.entries()).map(([variantId, segments]) => {
    const row = db.prepare("SELECT title,strategy_type,hook,synopsis FROM variants WHERE id=?").get(variantId) as { title: string; strategy_type: string; hook: string; synopsis: string } | undefined;
    if (!row) throw new Error("方案在生成交付包时已被删除：" + variantId);
    segments.sort((a, b) => a.orderIndex - b.orderIndex);
    const currentSegments = batchService.listVariantSegments(variantId);
    if (currentSegments.length !== segments.length || segments.some((segment, index) => {
      const current = currentSegments[index];
      const originalEnd = segment.snapApplied ? segment.endMs - segment.snapDeltaMs : segment.endMs;
      return !current || current.order_index !== segment.orderIndex || current.candidate_id !== segment.candidateId ||
        current.asset_id !== segment.assetId || current.effective_start_ms !== segment.startMs ||
        current.effective_end_ms !== originalEnd;
    })) {
      throw new Error("方案在校验后发生变化，已阻止生成过期时间线交付包：" + variantId);
    }
    return {
      id: variantId, title: row.title, strategy: row.strategy_type, hook: row.hook, synopsis: row.synopsis,
      totalDurationMs: segments.reduce((sum, segment) => sum + segment.durationMs, 0),
      segments,
    };
  });
  const manifest = {
    schemaVersion: 1,
    format: "muxi.timeline-manifest",
    producerVersion: PRODUCER_VERSION,
    project: { id: project.id, name: project.name },
    workflow: { runId: context.run.id, workflowId: context.run.workflowId, version: context.run.workflowVersion },
    sourceFingerprint: fingerprint,
    batchId,
    generatedAt: new Date().toISOString(),
    editorCompatibility: {
      nativeJianyingProject: false,
      note: "这是 MUXI 标准化多时间线交付包，不是剪映原生草稿文件；可供后续版本适配器或人工导入流程使用。",
    },
    variants,
  };
  const artifact = await persistJson(context, "draft_manifest", manifest, "application/json", fingerprint, inputs);
  return {
    artifacts: [artifact],
    validation: validation("short-drama.timeline-manifest", "已生成标准化 MUXI 多时间线交付包（非剪映原生草稿）", [
      { id: "validated-source", passed: report.failedCount === 0, message: "来源于已通过独立校验的时间线计划" },
      { id: "project-assets", passed: variants.every((variant) => variant.segments.every((segment) => byAsset.has(segment.assetId))), message: "所有片段均关联当前项目可用素材" },
      { id: "timeline-content", passed: variants.length > 0 && variants.every((variant) => variant.segments.length > 0), message: "交付包包含有效方案和时间线片段" },
    ]),
  };
}

async function executeJianyingExport(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const manifestText = await readArtifactText(context, "draft-build", "draft_manifest");
  const manifest = JSON.parse(manifestText) as {
    format: string;
    project: { id: string; name: string };
    sourceFingerprint: string;
    variants: Array<{
      id: string;
      title: string;
      segments: Array<{ assetId: string; sourcePath: string; startMs: number; endMs: number; durationMs: number }>;
    }>;
  };
  if (!manifest || manifest.format !== "muxi.timeline-manifest" || manifest.project?.id !== context.run.projectId ||
      typeof manifest.sourceFingerprint !== "string" || !Array.isArray(manifest.variants) || manifest.variants.length === 0 ||
      manifest.variants.some((variant) => !variant || typeof variant.id !== "string" || !Array.isArray(variant.segments) || variant.segments.length === 0)) {
    throw new Error("MUXI 多时间线包无效，已阻止生成剪映原生草稿");
  }
  const { sources, fingerprint } = await collectSources(context.run.projectId, context.signal);
  if (manifest.sourceFingerprint !== fingerprint) throw new Error("多时间线包的素材指纹与当前项目不一致，已阻止生成剪映原生草稿");
  const inputs = inputArtifacts(context, ["draft-build", "ocr"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const subtitleText = await readArtifactText(context, "ocr", "subtitles_absolute");
  const subtitleLines = subtitleText.trim().split(/\r?\n/);
  if (subtitleLines.shift() !== "asset_id\trelative_path\tstart_ms\tend_ms\ttext") {
    throw new Error("本地对白时间轴格式不匹配，已阻止剪映字幕生成");
  }
  const subtitlesByAsset = new Map<string, Array<{ startMs: number; endMs: number; text: string }>>();
  for (const line of subtitleLines) {
    const columns = line.split("\t");
    if (columns.length !== 5) throw new Error("本地对白时间轴包含无效字段");
    const [assetId, , startText, endText, text] = columns;
    const startMs = Number(startText), endMs = Number(endText);
    if (!assetId || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs) {
      throw new Error("本地对白时间轴包含无效时间码");
    }
    const rows = subtitlesByAsset.get(assetId) || [];
    rows.push({ startMs, endMs, text });
    subtitlesByAsset.set(assetId, rows);
  }
  const assets = new Map(sources.map((source) => [source.asset.id, source]));
  const variantIds = manifest.variants.map((variant) => variant.id);
  const outroAssignments = listOutrosForVariants(context.run.projectId, variantIds);
  const templateAssignments = listTemplatesForVariants(context.run.projectId, variantIds);
  const variants = manifest.variants.map((variant) => ({
    id: variant.id,
    title: variant.title,
    segments: variant.segments.map((segment) => {
      const source = assets.get(segment.assetId);
      if (!source || source.asset.source_path !== segment.sourcePath) {
        throw new Error("多时间线包引用的素材路径已变化，拒绝导出剪映工程：" + segment.assetId);
      }
      const captions = (subtitlesByAsset.get(segment.assetId) || [])
        .filter((caption) => caption.endMs > segment.startMs && caption.startMs < segment.endMs)
        .map((caption) => ({
          startMs: Math.max(caption.startMs, segment.startMs),
          endMs: Math.min(caption.endMs, segment.endMs),
          text: caption.text,
        }));
      return {
        sourcePath: source.asset.source_path,
        startMs: segment.startMs,
        endMs: segment.endMs,
        durationMs: segment.durationMs,
        captions,
        width: source.asset.width,
        height: source.asset.height,
        fps: source.asset.fps,
        fileSizeBytes: source.sizeBytes,
      };
    }),
    outro: undefined as NativeTimelineOutro | undefined,
    template: undefined as NativeTimelineTemplate | undefined,
  }));
  // Outro assets are resolved here rather than in the adapter: only this stage may touch the
  // project's asset records, and a broken outro must fail before any draft directory is written.
  const outroSkipped: string[] = [];
  for (const variant of variants) {
    const assignment = outroAssignments.get(variant.id);
    if (!assignment) continue;
    if (assignment.assetKind !== "video" && assignment.assetKind !== "image") {
      outroSkipped.push(`${variant.title}：片尾「${assignment.name}」是纯文本内容，尚未写入剪映草稿`);
      continue;
    }
    const assetPath = assignment.assetPath;
    if (!assetPath || !path.isAbsolute(assetPath)) throw new Error(`片尾「${assignment.name}」素材路径无效：${assetPath ?? "(空)"}`);
    const stat = await fs.promises.stat(assetPath).catch(() => null);
    if (!stat?.isFile()) throw new Error(`片尾「${assignment.name}」素材文件不存在：${assetPath}`);
    let durationMs = 3000;
    if (assignment.assetKind === "video") {
      const probe = await ffprobeMedia(assetPath);
      if (!probe.durationMs || probe.durationMs <= 0) throw new Error(`无法读取片尾视频时长：${assetPath}`);
      durationMs = Math.round(probe.durationMs);
    }
    variant.outro = { sourcePath: assetPath, kind: assignment.assetKind === "video" ? "video" : "image", durationMs };
  }
  for (const variant of variants) {
    const assignment = templateAssignments.get(variant.id);
    if (!assignment) continue;
    if (assignment.assetKind !== "video" && assignment.assetKind !== "image") {
      throw new Error(`模板「${assignment.name}」素材类型无效：${assignment.assetKind}`);
    }
    if (!path.isAbsolute(assignment.assetPath)) throw new Error(`模板「${assignment.name}」素材路径无效：${assignment.assetPath}`);
    const stat = await fs.promises.stat(assignment.assetPath).catch(() => null);
    if (!stat?.isFile()) throw new Error(`模板「${assignment.name}」素材文件不存在：${assignment.assetPath}`);
    if (assignment.assetKind === "image") {
      variant.template = { sourcePath: assignment.assetPath, kind: "image" };
      continue;
    }
    const probe = await ffprobeMedia(assignment.assetPath);
    if (!probe.durationMs || probe.durationMs <= 0) throw new Error(`无法读取模板视频时长：${assignment.assetPath}`);
    variant.template = { sourcePath: assignment.assetPath, kind: "video", durationMs: Math.round(probe.durationMs) };
  }

  const maxNativeCopyBytes = typeof context.stage.config.maxNativeDraftCopyBytes === "number"
    ? Math.max(0, Math.floor(context.stage.config.maxNativeDraftCopyBytes))
    : DEFAULT_MAX_NATIVE_COPY_BYTES;
  const result = await createNativeJianyingDrafts({
    projectId: context.run.projectId,
    projectName: manifest.project.name,
    workflowRunId: context.run.id,
    sourceFingerprint: fingerprint,
    variants,
    signal: context.signal,
    maxMediaCopyBytes: maxNativeCopyBytes,
  });
  if (result.drafts.length !== manifest.variants.length || result.drafts.some((draft) => !draft.draftPath || !draft.timelineFile)) {
    throw new Error("剪映原生草稿数量或时间线文件不完整");
  }
  if (result.multiTimeline.timelineCount !== manifest.variants.length || !result.multiTimeline.mainTimelineId) {
    throw new Error("剪映项目内的时间线数量与方案数量不一致");
  }
  const artifact = await persistJson(
    context,
    "jianying_projects",
    {
      schemaVersion: 2,
      format: "muxi.jianying-native-projects",
      projectId: context.run.projectId,
      workflowRunId: context.run.id,
      sourceFingerprint: fingerprint,
      adapter: "capcut-cli",
      adapterVersion: result.adapterVersion,
      estimatedMediaCopyBytes: result.estimatedMediaCopyBytes,
      generatedAt: new Date().toISOString(),
      // One draft holds every timeline: the editor's tab bar reads Timelines/<uuid>/.
      draft: {
        draftName: result.multiTimeline.draftName,
        draftPath: result.multiTimeline.draftPath,
        mainTimelineId: result.multiTimeline.mainTimelineId,
        timelineCount: result.multiTimeline.timelineCount,
      },
      timelineChecks: result.checks,
      drafts: result.drafts,
      outros: variants.filter((variant) => variant.outro).map((variant) => ({
        variantId: variant.id,
        sourcePath: variant.outro?.sourcePath,
        kind: variant.outro?.kind,
        durationMs: variant.outro?.durationMs,
      })),
      templates: variants.filter((variant) => variant.template).map((variant) => ({
        variantId: variant.id,
        sourcePath: variant.template?.sourcePath,
        kind: variant.template?.kind,
      })),
      safety: {
        forceWrite: false,
        note: "严格遵循 capcut-cli 的本机版本写入保护；不会使用 --force-write。桌面打开、播放和保存回读仍需人工验收。",
      },
    },
    "application/json",
    fingerprint,
    inputs,
  );
  return {
    artifacts: [artifact],
    validation: validation("short-drama.jianying-native-export", "本机剪映原生草稿已生成并通过结构检查；桌面导入仍待人工验收", [
      { id: "native-count", passed: result.drafts.length === manifest.variants.length, message: `为 ${result.drafts.length} 条方案各生成一条时间线` },
      {
        id: "multi-timeline",
        passed: result.multiTimeline.timelineCount === manifest.variants.length && result.checks.every((check) => check.passed),
        message: `同一剪映项目 ${result.multiTimeline.draftName} 内含 ${result.multiTimeline.timelineCount} 条时间线（主时间线 ${result.multiTimeline.mainTimelineId.slice(0, 8)}），结构自查 ${result.checks.filter((check) => check.passed).length}/${result.checks.length} 通过`,
      },
      { id: "lint", passed: result.drafts.every((draft) => draft.lintExitCode < 2), message: "所有草稿通过 capcut-cli lint（可能包含需人工处理的警告）" },
      { id: "version-guard", passed: result.drafts.every((draft) => draft.writeGuard !== "refuse"), message: "生成过程没有绕过剪映版本写入保护" },
      {
        id: "outro-track",
        passed: outroSkipped.length === 0,
        message: outroSkipped.length === 0
          ? `${variants.filter((variant) => variant.outro).length} 条方案已把片尾素材写入独立视频轨`
          : `以下片尾尚未写入草稿：${outroSkipped.join("；")}`,
      },
      {
        id: "template-track",
        passed: variants.every((variant) => variant.template || !templateAssignments.has(variant.id)),
        message: `${variants.filter((variant) => variant.template).length} 条方案已把模板素材铺满整条时间线（常驻叠加轨）`,
      },
    ]),
  };
}

async function executeDeliveryChecklist(context: WorkflowExecutorContext): Promise<WorkflowExecutorResult> {
  const manifestText = await readArtifactText(context, "draft-build", "draft_manifest");
  const nativeText = await readArtifactText(context, "jianying-export", "jianying_projects");
  const manifest = JSON.parse(manifestText) as {
    format: string;
    variants: Array<{ id: string; title: string; totalDurationMs: number; segments: Array<{ assetId: string; relativePath: string; startMs: number; endMs: number }> }>;
  };
  const native = JSON.parse(nativeText) as {
    format: string;
    adapterVersion: string;
    draft?: { draftName: string; draftPath: string; mainTimelineId: string; timelineCount: number };
    drafts: Array<{ variantId: string; draftPath: string; timelineFile: string; timelineId?: string; timelineName?: string; appVersion: string | null; supportStatus: string; lintExitCode: number; estimatedMediaCopyBytes: number; warnings: string[] }>;
  };
  if (manifest.format !== "muxi.timeline-manifest" || !Array.isArray(manifest.variants) || manifest.variants.length === 0 ||
      native.format !== "muxi.jianying-native-projects" || !Array.isArray(native.drafts) ||
      native.drafts.length !== manifest.variants.length) {
    throw new Error("多时间线包或剪映原生草稿清单无效，无法生成验收清单");
  }
  for (const draft of native.drafts) {
    if (draft.lintExitCode >= 2) throw new Error("剪映草稿存在 lint 错误，不能进入人工验收清单");
    const stat = await fs.promises.stat(draft.timelineFile).catch(() => null);
    if (!stat?.isFile()) throw new Error("剪映原生时间线文件缺失：" + draft.timelineFile);
  }
  const { fingerprint } = await collectSources(context.run.projectId, context.signal);
  const inputs = inputArtifacts(context, ["draft-build", "jianying-export"]);
  assertSourceFingerprint(inputs, fingerprint, context.stage.id);
  const checklist = {
    schemaVersion: 2,
    status: "awaiting_human_review",
    workflowRunId: context.run.id,
    generatedAt: new Date().toISOString(),
    summary: {
      variantCount: manifest.variants.length,
      segmentCount: manifest.variants.reduce((sum, variant) => sum + variant.segments.length, 0),
      totalTimelineDurationMs: manifest.variants.reduce((sum, variant) => sum + variant.totalDurationMs, 0),
      nativeJianyingDraftCount: new Set(native.drafts.map((draft) => draft.draftPath)).size,
      nativeTimelineCount: native.drafts.length,
      nativeDraftPath: native.draft?.draftPath ?? native.drafts[0]?.draftPath ?? null,
      adapterVersion: native.adapterVersion,
      estimatedMediaCopyBytes: native.drafts.reduce((sum, draft) => sum + draft.estimatedMediaCopyBytes, 0),
    },
    variants: manifest.variants.map((variant) => {
      const nativeDraft = native.drafts.find((draft) => draft.variantId === variant.id);
      if (!nativeDraft) throw new Error("剪映原生草稿未关联到方案：" + variant.id);
      return {
        id: variant.id,
        title: variant.title,
        totalDurationMs: variant.totalDurationMs,
        nativeDraftPath: nativeDraft.draftPath,
        nativeTimelineFile: nativeDraft.timelineFile,
        nativeTimelineId: nativeDraft.timelineId ?? null,
        nativeTimelineName: nativeDraft.timelineName ?? null,
        editorVersion: nativeDraft.appVersion,
        compatibilityStatus: nativeDraft.supportStatus,
        lintExitCode: nativeDraft.lintExitCode,
        warnings: nativeDraft.warnings,
        sources: variant.segments.map((segment) => ({
          assetId: segment.assetId,
          relativePath: segment.relativePath,
          startMs: segment.startMs,
          endMs: segment.endMs,
        })),
      };
    }),
    manualChecks: [
      { id: "open-projects", label: "逐个在本机剪映中打开生成的原生草稿，确认没有版本/加密/工程损坏提示", required: true },
      { id: "timeline-editable", label: "确认每条方案都能看到独立视频轨和可编辑片段，拖动/选择片段正常", required: true },
      { id: "source-media", label: "抽查工程内媒体路径、画面、分集和源时间码是否正确", required: true },
      { id: "audio-cuts", label: "试听每处音频落点，确认无截断、爆音或突兀静音", required: true },
      { id: "save-reopen", label: "在剪映保存后关闭并重新打开，确认轨道与媒体引用仍完整", required: true },
    ],
    note: "自动阶段已生成原生草稿文件并运行结构 lint，但没有自动启动剪映、模拟桌面打开或替用户完成播放/保存回读。该报告仍为待人工验收。",
  };
  const artifact = await persistJson(context, "delivery_report", checklist, "application/json", fingerprint, inputs);
  return {
    artifacts: [artifact],
    validation: validation("short-drama.delivery-checklist", "原生剪映草稿人工验收清单已生成，状态仍为待人工验收", [
      { id: "native-draft-linked", passed: native.drafts.length === manifest.variants.length, message: "每条组合方案都已关联一个本机原生剪映工程" },
      { id: "lint-clean", passed: native.drafts.every((draft) => draft.lintExitCode < 2), message: "所有原生工程通过结构 lint；仍需在桌面剪映中打开验证" },
      { id: "human-review-pending", passed: checklist.manualChecks.length === 5, message: "已生成五项桌面人工验收内容，未自动批准交付" },
    ]),
  };
}


export function registerShortDramaWorkflowExecutors(): Array<() => void> {
  const registrations = [
    { workflowId:"short-drama.batch-edit",stageId:"inventory",permission:"asset.read" as const,risk:"read_only" as const,execute:executeInventory },
    { workflowId:"short-drama.batch-edit",stageId:"ocr",permission:"media.process" as const,risk:"media_write" as const,execute:executeSubtitleEvidence },
    { workflowId:"short-drama.batch-edit",stageId:"audio-index",permission:"media.process" as const,risk:"media_write" as const,execute:executeAudioIndex },
    { workflowId:"short-drama.batch-edit",stageId:"story-understanding",permission:"network.call" as const,risk:"external" as const,execute:executeStoryUnderstanding },
    { workflowId:"short-drama.batch-edit",stageId:"duration-solver",permission:"artifact.write" as const,risk:"local_write" as const,execute:executeDurationSolver },
    { workflowId:"short-drama.batch-edit",stageId:"audio-snap",permission:"media.process" as const,risk:"media_write" as const,execute:executeAudioSnap },
    { workflowId:"short-drama.batch-edit",stageId:"validate-iterate",permission:"artifact.write" as const,risk:"local_write" as const,execute:executeValidateIterate },
    { workflowId:"short-drama.batch-edit",stageId:"draft-build",permission:"draft.write" as const,risk:"local_write" as const,execute:executeDraftBuild },
    { workflowId:"short-drama.batch-edit",stageId:"jianying-export",permission:"draft.write" as const,risk:"local_write" as const,execute:executeJianyingExport },
    { workflowId:"short-drama.batch-edit",stageId:"human-review",permission:"artifact.write" as const,risk:"local_write" as const,execute:executeDeliveryChecklist },
  ];
  return registrations.map((registration) => registerWorkflowExecutor(registration));
}
