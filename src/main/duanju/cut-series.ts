import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AiCapabilityKind,
  AnalysisExecutionMeta,
  AnalysisMode,
  CutPlanSessionDto,
  CutRowDto,
  ExportDeliveryBundleResultDto,
  ExportJianyingDraftInputDto,
  ExportJianyingDraftResultDto,
  ExportMp4InputDto,
  ExportMp4ResultDto,
  GeneratePlanInputDto,
  OutroItemDto,
  OverlayPreviewDto,
  PacingStrategy,
  ProgressEventDto,
  RunLedgerDto,
  VisionQualityMode,
} from "../../shared/duanju-ipc";
import { normalizeSeriesPackagingConfig, resolveSeriesDedupParams } from "../../shared/duanju-ipc";
import {
  getAppSettings,
  getRawApiKey,
  listPublishedFingerprints,
  loadPlanSession,
  recordPublishedFingerprints,
  resolveDataDir,
  savePlanSession,
} from "../storage/app-store";
import { logDiagnostic } from "../storage/diagnostic-log";
import { runWithAiTelemetry } from "./ai-telemetry";
import { getActiveAiRuntimeSummary, resolveAiRouteCandidates } from "./ai-provider-registry";
import {
  computeDramaFingerprint,
  loadCachedAudioIndex,
  loadCachedSubtitles,
  saveCachedAudioIndex,
  saveCachedSubtitles,
} from "./analysis-cache";
import { buildDramaAudioIndex, buildSentenceAnchors } from "./audio-envelope";
import { verifyAndRepairCutPlanAudioGate } from "./audio-gate-verifier";
import {
  assertNoBlockedClipsForExport,
  auditAndRepairSeriesRows,
  summarizeBatchHealth,
} from "./clip-quality-oracle";
import {
  planWithCloudAi,
  planWithLocalRules,
  planWithVisionVideoAi,
  validateCutPlan,
  verifyAndEnrichRationales,
} from "./cut-planner";
import { deliveryBaseName, exportSessionDeliveryBundle } from "./delivery-bundle";
import { exportAuditOnce, exportDraftOnce } from "./export-receipt";
import { sanitizeJianyingDraftName } from "./jianying-draft-verifier";
import { writeMultiTimelineJianyingDraft } from "./jianying-direct-writer";
import { type AsyncSemaphore, sharedJobManager } from "./job-manager";
import { exportDirectMp4Clips } from "./mp4-exporter";
import { buildOverlayCacheLocation, hardenTemplateOverlay } from "./overlay-hardener";
import { loadRunLedger, RunLedgerBuilder } from "./run-ledger";
import { populateRowThumbnails } from "./series-preview-media";
import { computeSeriesGateBounds } from "./series-row-mutations";
import { extractDramaSubtitles } from "./subtitle-extractor";
import { inspectDramaInputs } from "./timeline-probe";

export {
  closeJianyingApp,
  createDemoDrama,
  exportAppDiagnostics,
  fetchAiModelList,
  getEnvironmentStatus,
  launchJianyingApp,
  previewTemplateOverlay,
  refreshJianyingAppStatus,
  scanSeriesBatchRoot,
  testAiProviderConnection,
} from "./series-env-and-ai";
export {
  previewSessionClipAudio,
  previewSessionClipFrame,
  previewSessionClipVideo,
} from "./series-preview-media";
export {
  computeSeriesGateBounds,
  deleteSessionClipRow,
  getClipTranscriptWindow,
  jumpClipBoundaryToAnchor,
  nudgeSessionClipSentence,
  refreshSeriesRowsHealthForSession,
  refreshSessionClipThumbnails,
  repairAllSeriesRowsHealth,
  repairSeriesRowHealth,
  spawnSessionClipVariant,
  swapSessionClipEnding,
  updateSessionAnchorText,
  updateSessionClipRow,
  updateSessionPackaging,
} from "./series-row-mutations";

/**
 * 原片短剧切片主流程编排器（cutSeries）：
 * 串联排片主流程、重审、剪映草稿与 MP4 导出，并统一重导出环境/预览/微调三大子模块。
 */

let activeAbortController: AbortController | null = null;

function beginCancelableTask(): AbortSignal {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  activeAbortController = new AbortController();
  return activeAbortController.signal;
}

function endCancelableTask(signal: AbortSignal | undefined): void {
  if (signal && activeAbortController?.signal === signal) {
    activeAbortController = null;
  }
}

export function cancelActiveDuanjuTask(): boolean {
  // I5: 前台可取消任务（排片/MP4 导出）以模块级 activeAbortController 为准。
  // 仅取消当前前台任务，绝不误杀无关的后台 sharedJobManager 作业。
  if (activeAbortController) {
    const controller = activeAbortController;
    activeAbortController = null;
    controller.abort();
    return true;
  }
  // 无前台任务时保留既有单任务后台取消路径兼容。
  return sharedJobManager.cancelLatestRunning();
}

function resolveAuditTarget(targetDir: string, baseRoot?: string): string {
  const resolved = path.resolve(targetDir);
  const root = path.parse(resolved).root;
  if (baseRoot) {
    const relative = path.relative(baseRoot, resolved);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error(`审计包输出目录越界，已拒绝写入：${resolved}`);
    }
  }
  const systemDirs = [
    process.env.WINDIR, process.env.SystemRoot, process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"], process.env.ProgramData,
    ...(process.platform === "win32"
      ? ["Windows", "Program Files", "Program Files (x86)", "ProgramData", "System Volume Information", "$Recycle.Bin"]
          .map((name) => path.join(root, name))
      : ["/bin", "/boot", "/dev", "/etc", "/proc", "/sbin", "/sys", "/usr", "/System", "/Library"]),
  ];
  if (resolved === root || systemDirs.some((dir) => {
    if (!dir) return false;
    const relative = path.relative(dir, resolved);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
  })) {
    throw new Error(`审计包不能写入根目录或系统目录：${resolved}`);
  }
  // Check parents as well, including when the requested leaf does not exist yet.
  for (let dir = resolved; dir !== root; dir = path.dirname(dir)) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`审计包输出目录不能包含符号链接：${dir}`);
    }
  }
  return resolved;
}

function resolveSeriesAuditTarget(
  enabled: boolean,
  explicitDir: string | undefined,
  defaultRoot: string,
  defaultName: string,
): string | null {
  const selected = explicitDir?.trim();
  if (selected) {
    const target = resolveAuditTarget(selected);
    return enabled ? target : null;
  }
  return enabled ? resolveAuditTarget(path.join(defaultRoot, defaultName), defaultRoot) : null;
}

async function exportSeriesAuditAfterDelivery(
  session: CutPlanSessionDto,
  targetDir: string | null,
  delivered: "剪映草稿" | "MP4 成片",
  signal?: AbortSignal,
): Promise<{ auditBundleDir: string | null; auditFiles: string[] }> {
  if (!targetDir) return { auditBundleDir: null, auditFiles: [] };
  try {
    // 主产物写入可能耗时较长，写包前再核对一次，防止目录已被替换成链接。
    resolveAuditTarget(targetDir);
    const bundle = await exportAuditOnce({
      session,
      targetDir,
      draftName: session.draftName,
      write: () => exportSessionDeliveryBundle({ session, targetDir, includeContactSheets: true, signal }),
    });
    return { auditBundleDir: bundle.bundleDir, auditFiles: bundle.files };
  } catch (err) {
    logDiagnostic("warn", "export.audit_bundle_failed", `${delivered}已写出，但审计交付包生成失败`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return { auditBundleDir: null, auditFiles: [] };
  }
}

// Update only the export snapshot, so a refresh cannot overwrite concurrent edits.
async function resolveExportOverlay(session: CutPlanSessionDto, signal?: AbortSignal): Promise<string | null> {
  const { templatePngPath, inspection, overlay } = session;
  if (!templatePngPath) return overlay?.hardenedPngPath ?? null;
  const { dominantWidth: canvasWidth, dominantHeight: canvasHeight } = inspection;
  const { sourcePngPath, cacheKey, hardenedPngPath: cached } =
    buildOverlayCacheLocation(templatePngPath, canvasWidth, canvasHeight);
  if (overlay && fs.lstatSync(cached, { throwIfNoEntry: false })?.isFile()) {
    overlay.hardenedPngPath = cached;
    return cached;
  }
  const refreshed = await hardenTemplateOverlay({
    templatePngPath: sourcePngPath, canvasWidth, canvasHeight,
    sampleVideoPath: signal ? undefined : inspection.episodes[0]?.filePath,
    signal,
  });
  if (buildOverlayCacheLocation(sourcePngPath, canvasWidth, canvasHeight).cacheKey !== cacheKey) {
    throw new Error("模板在加固期间已变化，请重新导出");
  }
  if (overlay) overlay.hardenedPngPath = refreshed.hardenedPngPath;
  else session.overlay = refreshed;
  return refreshed.hardenedPngPath;
}

function buildSeriesPublishedFingerprint(row: CutRowDto): { hookSig: string; endSig: string } {
  return {
    hookSig: `ep${row.startEpisodeNum}@${Math.round(row.startLocalSec)}:${row.openText.slice(0, 20)}`,
    endSig: `ep${row.endEpisodeNum}@${Math.round(row.endLocalSec)}:${row.endText.slice(0, 20)}`,
  };
}

export function getSessionRunLedger(sessionId: string): RunLedgerDto | null {
  return loadRunLedger(sessionId);
}

export async function exportSessionAuditBundle(input: {
  sessionId: string;
  targetDir: string;
  includeContactSheets?: boolean;
}): Promise<ExportDeliveryBundleResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");
  return exportSessionDeliveryBundle({
    session,
    targetDir: resolveAuditTarget(input.targetDir),
    includeContactSheets: input.includeContactSheets ?? true,
  });
}

function isGenericDateFolderTitle(title: string): boolean {
  const t = title.trim();
  if (t.length <= 3) return true;
  return /^(\d{1,2}月\d{1,2}日|\d{4,8}|\d{1,2}[-_.]\d{1,2}|新建文件夹|未命名|视频|素材|成片|原片|短剧|folder|video|drama|downloads|clip)/i.test(
    t,
  );
}

function resolveEffectiveAnalysisMode(options: {
  requestedMode: AnalysisMode | undefined;
  legacyUseAi: boolean | undefined;
  aiConfigured: boolean;
  aiCapability: AiCapabilityKind;
  aiVisionVerified: boolean | null;
}): "vision_direct" | "text_ai" | "local_offline" {
  const { requestedMode, legacyUseAi, aiConfigured, aiCapability, aiVisionVerified } = options;

  const modelCanSee =
    aiVisionVerified === true ||
    (aiVisionVerified !== false &&
      (aiCapability === "video_native" || aiCapability === "vision_frames"));

  // Explicit mode chosen by user
  if (requestedMode === "local_offline") return "local_offline";
  if (requestedMode === "vision_direct") {
    return aiConfigured ? "vision_direct" : "local_offline";
  }
  if (requestedMode === "text_ai") {
    return aiConfigured ? "text_ai" : "local_offline";
  }
  if (requestedMode === "auto") {
    if (!aiConfigured) return "local_offline";
    return modelCanSee ? "vision_direct" : "text_ai";
  }

  // Backward compatibility when only legacy useAiEnhancement boolean is passed
  if (legacyUseAi && aiConfigured) {
    return modelCanSee ? "vision_direct" : "text_ai";
  }
  return "local_offline";
}

export interface GeneratePlanRuntimeOptions {
  jobId?: string;
  signal?: AbortSignal;
  aiPool?: AsyncSemaphore;
  mediaPool?: AsyncSemaphore;
  lockedRows?: CutRowDto[];
}

export async function generateCutPlanSession(
  input: GeneratePlanInputDto,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: GeneratePlanRuntimeOptions,
): Promise<CutPlanSessionDto> {
  const signal = runtime?.signal ?? beginCancelableTask();
  const ownedController = !runtime?.signal;
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, signal) : fn();
  const runAi = <T>(fn: () => Promise<T>) =>
    runtime?.aiPool ? runtime.aiPool.run(fn, signal) : fn();
  const emitProgress = (evt: ProgressEventDto) =>
    onProgress?.(runtime?.jobId ? { ...evt, jobId: runtime.jobId } : evt);

  try {
  const ledger = new RunLedgerBuilder(runtime?.jobId ?? input.jobId);
  const settings = getAppSettings();
  sharedJobManager.setLimits(settings.maxConcurrentAiJobs, settings.maxConcurrentMediaJobs);

  const clipCount = input.clipCount ?? settings.defaultClipCount ?? 15;
  const minDurationSec = input.minDurationSec ?? settings.defaultMinDurationSec ?? 180;
  const maxDurationSec = Math.max(
    minDurationSec + 10,
    input.maxDurationSec ?? settings.defaultMaxDurationSec ?? 300,
  );

  // Strict explicit opt-in switches: NEVER silently inject template or outros when turned off or empty!
  const enableTemplate =
    input.enableTemplate !== undefined
      ? input.enableTemplate
      : Boolean(input.templatePngPath && input.templatePngPath.trim().length > 0);
  const enableOutro =
    input.enableOutro !== undefined
      ? input.enableOutro
      : Boolean(input.outrosDir && input.outrosDir.trim().length > 0);

  const effectiveTemplatePath =
    enableTemplate && input.templatePngPath && input.templatePngPath.trim().length > 0
      ? input.templatePngPath.trim()
      : null;
  const effectiveOutrosDir =
    enableOutro && input.outrosDir && input.outrosDir.trim().length > 0
      ? input.outrosDir.trim()
      : null;
  const effectivePortraitOutros =
    enableOutro && settings.portraitOutrosDir?.trim() ? settings.portraitOutrosDir.trim() : null;
  const effectiveLandscapeOutros =
    enableOutro && settings.landscapeOutrosDir?.trim() ? settings.landscapeOutrosDir.trim() : null;

  const rtAi = getActiveAiRuntimeSummary();
  const visionCand = resolveAiRouteCandidates("vision")[0];
  const textCand = resolveAiRouteCandidates("text")[0];
  const legacyApiKey = getRawApiKey();
  const activeBaseUrl = rtAi.configured ? rtAi.baseUrl : settings.aiBaseUrl;
  const activeApiKey = rtAi.configured ? rtAi.apiKey : legacyApiKey;
  const activeModel = rtAi.configured ? rtAi.model : settings.aiModel;
  const aiConfigured =
    activeApiKey.length > 0 && activeBaseUrl.length > 0 && activeModel.length > 0;
  const effectiveMode = resolveEffectiveAnalysisMode({
    requestedMode: input.analysisMode,
    legacyUseAi: input.useAiEnhancement,
    aiConfigured,
    aiCapability: rtAi.configured ? rtAi.capability : settings.aiModelCapability,
    aiVisionVerified: rtAi.configured ? rtAi.visionVerified : settings.aiVisionVerified,
  });
  const activeVisionBaseUrl = visionCand?.baseUrl || activeBaseUrl;
  const activeVisionKey = visionCand?.apiKey || activeApiKey;
  const activeVisionModel = visionCand?.model || activeModel;
  const activeTextBaseUrl = textCand?.baseUrl || activeBaseUrl;
  const activeTextKey = textCand?.apiKey || activeApiKey;
  const activeTextModel = textCand?.model || activeModel;
  const thinkingDepth = input.thinkingDepth ?? settings.defaultThinkingDepth ?? "deep";
  const visionQuality: VisionQualityMode =
    input.visionQuality ?? settings.defaultVisionQuality ?? "director";
  const pacingStrategy: PacingStrategy =
    input.pacingStrategy ?? settings.defaultPacingStrategy ?? "balanced";

  emitProgress({
    stage: "probe",
    percent: 5,
    message: effectiveOutrosDir ? "正在盘点分集时长、分辨率与片尾…" : "正在盘点分集时长与分辨率…",
  });

  ledger.startStage("probe");
  const inspection = await runMedia(() =>
    inspectDramaInputs({
      episodesDir: input.episodesDir,
      outrosDir: effectiveOutrosDir,
      portraitOutrosDir: effectivePortraitOutros,
      landscapeOutrosDir: effectiveLandscapeOutros,
      signal,
    }),
  );
  const dramaFingerprint = computeDramaFingerprint(inspection.episodes);
  ledger.endStage(
    "probe",
    "done",
    `识别 ${inspection.episodes.length} 集（总长 ${(inspection.totalDurationSec / 60).toFixed(1)} 分），主流画幅 ${inspection.dominantWidth}×${inspection.dominantHeight}@${inspection.dominantFps}fps`,
    {
      episodes: inspection.episodes.length,
      totalDurationSec: inspection.totalDurationSec,
      missingEpisodes: inspection.missingEpisodes.length,
    },
  );
  ledger.patchCoverageAudit({ totalEpisodes: inspection.episodes.length });

  logDiagnostic("info", "plan.start", `开始排片：${inspection.dramaTitle}`, {
    episodes: inspection.episodes.length,
    clipCount,
    effectiveMode,
    visionQuality,
    pacingStrategy,
    dramaFingerprint,
    jobId: ledger.jobId,
  });

  let overlay: OverlayPreviewDto | null = null;
  if (effectiveTemplatePath) {
    ledger.startStage("overlay");
    emitProgress({
      stage: "overlay",
      percent: 14,
      message: "正在检测模板灰边并做边缘 10px 透明加固…",
    });
    overlay = await runMedia(() =>
      hardenTemplateOverlay({
        templatePngPath: effectiveTemplatePath,
        canvasWidth: inspection.dominantWidth,
        canvasHeight: inspection.dominantHeight,
        sampleVideoPath: inspection.episodes[0]?.filePath ?? null,
        signal,
      }),
    );
    ledger.endStage("overlay", "done", `模板加固完成（外圈 10px α=${overlay.outer10pxMaxAlpha}）`, {
      wasOpaqueBlackBg: overlay.wasOpaqueBlackBg,
    });
  }

  let subtitleLines: Awaited<ReturnType<typeof extractDramaSubtitles>>["lines"] = [];
  let subtitleSource: CutPlanSessionDto["subtitleSource"] = "audio_only";
  let subtitlesCacheHit = false;
  let subtitleLanguage: string | undefined;
  let subtitleEngineUsed = "none";
  let cjkNoiseFilteredCount = 0;

  if (effectiveMode === "vision_direct") {
    subtitleSource = "vision_direct";
    subtitleEngineUsed = "vision_direct_skip_ocr";
    ledger.startStage("ocr");
    ledger.endStage("ocr", "skipped_cache", "视觉直看模式已跳过本地 OCR");
    emitProgress({
      stage: "audio",
      percent: 24,
      message: "视觉直看模式已跳过本地 OCR，正在读取/扫描 20ms RMS 人声静音锚点…",
    });
  } else {
    const cachedSubs = !input.skipOcr ? loadCachedSubtitles(dramaFingerprint) : null;
    if (cachedSubs) {
      subtitleLines = cachedSubs.lines;
      subtitleSource = cachedSubs.source;
      subtitleLanguage = cachedSubs.detectedLanguage;
      subtitleEngineUsed = cachedSubs.engineUsed || cachedSubs.source;
      cjkNoiseFilteredCount = cachedSubs.cjkNoiseFilteredCount ?? 0;
      subtitlesCacheHit = true;
      ledger.startStage(cachedSubs.source === "whisper" ? "whisper" : "ocr");
      ledger.endStage(
        cachedSubs.source === "whisper" ? "whisper" : "ocr",
        "skipped_cache",
        `命中本地 v2 字幕缓存（${subtitleLines.length} 句）`,
        { lines: subtitleLines.length, source: subtitleSource },
      );
      emitProgress({
        stage: "ocr",
        percent: 56,
        message: `⚡ 命中本地字幕缓存（${subtitleLines.length} 句），跳过重复 OCR`,
      });
    } else {
      ledger.startStage("ocr");
      emitProgress({
        stage: "ocr",
        percent: 22,
        message: "正在探测语种并提取台词时间轴…",
      });

      const subRes = await runMedia(() =>
        extractDramaSubtitles({
          episodes: inspection.episodes,
          skipOcr: Boolean(input.skipOcr),
          signal,
          onProgress: (pct, detail) => {
            emitProgress({
              stage: "ocr",
              percent: 22 + Math.round(pct * 0.34),
              message: "正在提取全剧台词时间轴…",
              detail,
            });
          },
        }),
      );
      subtitleLines = subRes.lines;
      subtitleSource = subRes.source;
      subtitleLanguage = subRes.detectedLanguage;
      subtitleEngineUsed = subRes.engineUsed;
      cjkNoiseFilteredCount = subRes.cjkNoiseFilteredCount;
      ledger.endStage(
        subRes.source === "whisper" ? "whisper" : "ocr",
        "done",
        `${subRes.routeReason}；共产出 ${subRes.lines.length} 句（清洗假汉字噪点 ${subRes.cjkNoiseFilteredCount} 处）`,
        {
          lines: subRes.lines.length,
          engine: subRes.engineUsed,
          language: subRes.detectedLanguage || "unknown",
          noiseFiltered: subRes.cjkNoiseFilteredCount,
        },
      );
      if (!input.skipOcr && subtitleLines.length > 0) {
        saveCachedSubtitles(dramaFingerprint, subRes.source, subtitleLines, {
          detectedLanguage: subRes.detectedLanguage,
          engineUsed: subRes.engineUsed,
          cjkNoiseFilteredCount: subRes.cjkNoiseFilteredCount,
        });
      }
    }

    emitProgress({
      stage: "audio",
      percent: 58,
      message: "正在读取/扫描全剧 20ms RMS 人声包络与句尾静音…",
    });
  }
  ledger.patchCoverageAudit({
    cjkNoiseFilteredCount,
    subtitleLanguage,
    subtitleEngine: subtitleEngineUsed,
  });

  const audioBasePct = effectiveMode === "vision_direct" ? 24 : 58;
  const audioSpanPct = effectiveMode === "vision_direct" ? 26 : 22;

  let audioCacheHit = false;
  ledger.startStage("audio");
  let audioIndex = loadCachedAudioIndex(dramaFingerprint);
  if (audioIndex && audioIndex.length === inspection.episodes.length) {
    audioCacheHit = true;
    ledger.endStage("audio", "skipped_cache", `命中本地人声包络缓存（${audioIndex.length} 集）`);
    emitProgress({
      stage: "audio",
      percent: audioBasePct + audioSpanPct,
      message: `⚡ 命中本地人声包络缓存（${audioIndex.length} 集），秒级跳过音频扫描`,
    });
  } else {
    audioIndex = await runMedia(() =>
      buildDramaAudioIndex({
        episodes: inspection.episodes,
        signal,
        onProgress: (pct, detail) => {
          emitProgress({
            stage: "audio",
            percent: audioBasePct + Math.round((pct / 100) * audioSpanPct),
            message: "正在计算人声能量包络与句间停顿…",
            detail,
          });
        },
      }),
    );
    saveCachedAudioIndex(dramaFingerprint, audioIndex);
    const totalRuns = audioIndex.reduce((acc, a) => acc + a.runs.length, 0);
    ledger.endStage(
      "audio",
      "done",
      `已完成 ${audioIndex.length} 集 20ms RMS 包络扫描，识别 ${totalRuns} 个人声片段`,
      { totalRuns },
    );
  }

  const anchors = buildSentenceAnchors({
    episodes: inspection.episodes,
    audioIndex,
    subtitles: subtitleLines,
  });
  ledger.patchCoverageAudit({ totalAnchors: anchors.length });

  const lockedRows: CutRowDto[] = (runtime?.lockedRows ?? []).map((r) => ({ ...r, locked: true }));
  const lookupTitle = input.customDramaTitle?.trim() || inspection.dramaTitle;
  const avoidPublishedFingerprints = listPublishedFingerprints(lookupTitle).filter(
    (fp) => fp.workflowKind === "series",
  );
  const plannerConfig = {
    clipCount,
    minDurationSec,
    maxDurationSec,
    pacingStrategy,
    avoidPublishedFingerprints,
    lockedRows,
  };
  let plannerUsed = "local_rules" as "local_rules" | "cloud_ai";
  let analysisModeUsed = "local_offline" as "vision_direct" | "text_ai" | "local_offline";
  let aiModelUsed = null as string | null;
  let aiSummary = null as string | null;
  let detectedDramaTitle = null as string | null;
  let directorReport = null as CutPlanSessionDto["directorReport"];
  let reusedDirectorBatches = 0;
  let aiReadEpisodes = inspection.episodes.length;
  let fallbackRowNumbers: number[] = [];
  let rows: CutRowDto[] = [];

  const { telemetry: aiTelemetry } = await runWithAiTelemetry(async () => {
  if (lockedRows.length >= clipCount) {
    rows = [];
    aiSummary = `全部 ${clipCount} 条均已锁定保留，未重新生成`;
  } else if (effectiveMode === "vision_direct" && aiConfigured) {
    ledger.startStage("ai_pass1_chunks");
    emitProgress({
      stage: "plan",
      percent: 54,
      message:
        visionQuality === "director"
          ? `正在启用导演高清精看（分批分镜 + 断点续跑 + 二次切点画面复核），交由 ${settings.aiModel} 分析…`
          : `正在抽取全剧分镜并交由 ${settings.aiModel} 省流快速看片…`,
    });
    try {
      const visionRes = await runAi(() =>
        planWithVisionVideoAi({
          baseUrl: activeVisionBaseUrl,
          apiKey: activeVisionKey,
          model: activeVisionModel,
          dramaTitle: inspection.dramaTitle,
          dramaFingerprint,
          episodes: inspection.episodes,
          outros: inspection.outros,
          anchors,
          totalDurationSec: inspection.totalDurationSec,
          config: plannerConfig,
          visionQuality,
          signal,
          onProgress: (pct, detail) => {
            emitProgress({
              stage: "plan",
              percent: 54 + Math.round((pct / 100) * 32),
              message:
                visionQuality === "director"
                  ? "导演高清视觉精看（免 OCR）…"
                  : "视觉大模型直看画面选点（免 OCR）…",
              detail,
            });
          },
        }),
      );
      rows = visionRes.rows;
      aiSummary = visionRes.aiSummary;
      detectedDramaTitle = visionRes.detectedDramaTitle ?? null;
      directorReport = visionRes.directorReport ?? null;
      reusedDirectorBatches = visionRes.reusedDirectorBatches ?? 0;
      aiReadEpisodes = visionRes.aiReadEpisodes ?? inspection.episodes.length;
      fallbackRowNumbers = visionRes.fallbackRowNumbers ?? [];
      if (visionRes.diffs) ledger.addDiffs(visionRes.diffs);
      for (const w of visionRes.warnings ?? []) ledger.addWarning(w);
      plannerUsed = "cloud_ai";
      analysisModeUsed = "vision_direct";
      aiModelUsed = activeVisionModel;
      ledger.endStage(
        "ai_pass1_chunks",
        fallbackRowNumbers.length > 0 ? "fallback" : "done",
        `视觉直看完成：实读 ${aiReadEpisodes}/${inspection.episodes.length} 集，复用 ${reusedDirectorBatches} 批缓存，兜底 ${fallbackRowNumbers.length} 条`,
        { model: settings.aiModel, visionQuality, reusedBatches: reusedDirectorBatches },
      );
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      ledger.endStage("ai_pass1_chunks", "fallback", `视觉直看失败，已显式降级为本地排片：${errMsg}`);
      ledger.addWarning(`视觉直看失败已降级本地规则：${errMsg}`);
      logDiagnostic("warn", "plan.vision_fallback", "视觉直看调用失败，已兜底本地排片", {
        error: errMsg,
      });
      rows = planWithLocalRules({
        episodes: inspection.episodes,
        outros: inspection.outros,
        anchors,
        totalDurationSec: inspection.totalDurationSec,
        config: plannerConfig,
      }).map((r) => ({ ...r, origin: "local_fallback" }));
      fallbackRowNumbers = rows.map((r) => r.no);
      plannerUsed = "local_rules";
      analysisModeUsed = "local_offline";
      subtitleSource = "audio_only";
      aiSummary = `视觉直看请求失败（${errMsg}），已自动兜底为本地人声排片`;
    }
  } else if (effectiveMode === "text_ai" && aiConfigured) {
    ledger.startStage("ai_pass1_chunks");
    emitProgress({
      stage: "plan",
      percent: 82,
      message:
        thinkingDepth === "deep"
          ? `正在启动 ${settings.aiModel} 全剧分层通读与导演深度判词…`
          : `正在通过 ${settings.aiModel} 快速剧情选点…`,
    });
    try {
      const aiRes = await runAi(() =>
        planWithCloudAi({
          baseUrl: activeTextBaseUrl,
          apiKey: activeTextKey,
          model: activeTextModel,
          dramaTitle: inspection.dramaTitle,
          dramaFingerprint,
          episodes: inspection.episodes,
          outros: inspection.outros,
          anchors,
          subtitles: subtitleLines,
          subtitleSource,
          totalDurationSec: inspection.totalDurationSec,
          config: plannerConfig,
          thinkingDepth,
          signal,
          onProgress: (detail) => {
            emitProgress({
              stage: "plan",
              percent: 84,
              message: "AI 全剧分层通读与对比判词…",
              detail,
            });
          },
        }),
      );
      rows = aiRes.rows;
      aiSummary = aiRes.aiSummary;
      detectedDramaTitle = aiRes.detectedDramaTitle ?? null;
      directorReport = aiRes.directorReport ?? null;
      reusedDirectorBatches = aiRes.reusedDirectorBatches ?? 0;
      aiReadEpisodes = aiRes.aiReadEpisodes ?? inspection.episodes.length;
      fallbackRowNumbers = aiRes.fallbackRowNumbers ?? [];
      if (aiRes.diffs) ledger.addDiffs(aiRes.diffs);
      for (const w of aiRes.warnings ?? []) ledger.addWarning(w);
      plannerUsed = "cloud_ai";
      analysisModeUsed = "text_ai";
      aiModelUsed = activeTextModel;
      ledger.endStage(
        "ai_pass1_chunks",
        fallbackRowNumbers.length > 0 ? "fallback" : "done",
        `文本 AI 分层通读与精排完成：实读 ${aiReadEpisodes}/${inspection.episodes.length} 集，复用 ${reusedDirectorBatches} 批缓存，兜底 ${fallbackRowNumbers.length} 条`,
        {
          model: settings.aiModel,
          thinkingDepth,
          aiReadEpisodes,
          fallbackCount: fallbackRowNumbers.length,
        },
      );
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      ledger.endStage("ai_pass1_chunks", "fallback", `云端 AI 失败，已显式降级为本地排片：${errMsg}`);
      ledger.addWarning(`云端文本 AI 失败已降级本地规则：${errMsg}`);
      rows = planWithLocalRules({
        episodes: inspection.episodes,
        outros: inspection.outros,
        anchors,
        totalDurationSec: inspection.totalDurationSec,
        config: plannerConfig,
      }).map((r) => ({ ...r, origin: "local_fallback" }));
      fallbackRowNumbers = rows.map((r) => r.no);
      plannerUsed = "local_rules";
      analysisModeUsed = "local_offline";
      aiSummary = `云端 AI 调用失败（${errMsg}），已自动兜底为离线本地排片`;
    }
  } else {
    ledger.startStage("dp_pair");
    emitProgress({
      stage: "plan",
      percent: 84,
      message: `正在按“高光开头 + 句尾静音戛然而止”离线求解 ${clipCount} 条排片…`,
    });
    rows = planWithLocalRules({
      episodes: inspection.episodes,
      outros: inspection.outros,
      anchors,
      totalDurationSec: inspection.totalDurationSec,
      config: plannerConfig,
    }).map((r) => ({ ...r, origin: "local_fallback" }));
    fallbackRowNumbers = rows.map((r) => r.no);
    aiReadEpisodes = 0;
    plannerUsed = "local_rules";
    analysisModeUsed = "local_offline";
    ledger.endStage("dp_pair", "done", `离线本地规则已求解 ${rows.length} 条排片方案`, {
      clipCount: rows.length,
    });
  }
  });

  const avgOutro =
    inspection.outros.length > 0
      ? inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) / inspection.outros.length
      : 0;
  const footageShort = inspection.totalDurationSec + avgOutro < minDurationSec;
  const rawGateMinBody = Math.max(4, Math.round(minDurationSec - avgOutro));
  const rawGateMaxBody = Math.max(rawGateMinBody + 4, Math.round(maxDurationSec - avgOutro));
  const gateMinBody = footageShort
    ? Math.max(8, Math.round(inspection.totalDurationSec * 0.25 - avgOutro))
    : rawGateMinBody;
  const gateMaxBody = footageShort
    ? Math.max(gateMinBody + 6, Math.round(inspection.totalDurationSec * 0.85 - avgOutro))
    : rawGateMaxBody;
  const gateMinTotal = footageShort
    ? Math.max(8, Math.floor(inspection.totalDurationSec * 0.25))
    : minDurationSec;
  const gateMaxTotal = footageShort
    ? Math.ceil(inspection.totalDurationSec + avgOutro + 5)
    : maxDurationSec;

  ledger.startStage("audio_gate_04");
  emitProgress({
    stage: "plan",
    percent: 90,
    message: "正在执行独立 04 原片 PCM 音频与静音闸门复核（最多 3 轮自修）…",
  });
  const gateRes = await runMedia(() =>
    verifyAndRepairCutPlanAudioGate({
      rows,
      episodes: inspection.episodes,
      audioIndex,
      anchors,
      subtitles: subtitleLines,
      subtitleSource,
      minBody: gateMinBody,
      maxBody: gateMaxBody,
      minTotalSec: gateMinTotal,
      maxTotalSec: gateMaxTotal,
      maxRounds: 3,
      signal,
    }),
  );
  rows = gateRes.rows;
  const enrichedAfterGate = verifyAndEnrichRationales({
    rows,
    anchors,
    episodes: inspection.episodes,
  });
  rows = enrichedAfterGate.rows;
  ledger.addDiffs(gateRes.diffs);

  const oracleDiffs: import("../../shared/duanju-ipc").CutMutationDiffDto[] = [];
  const seriesOracle = await runMedia(() =>
    auditAndRepairSeriesRows({
      rows,
      episodes: inspection.episodes,
      audioIndex,
      minTotalSec: gateMinTotal,
      maxTotalSec: gateMaxTotal,
      diffs: oracleDiffs,
      checkVisualTail: true,
      signal,
    }),
  );
  rows = seriesOracle.rows;
  ledger.addDiffs(oracleDiffs);
  ledger.endStage(
    "audio_gate_04",
    gateRes.remainingViolations === 0 ? "done" : "fallback",
    `04 闸门共跑 ${gateRes.roundsRun} 轮：初检违规 ${gateRes.initialViolations} 项 → 终检残余 ${gateRes.remainingViolations} 项（自动修正 ${gateRes.diffs.length} 处）`,
    {
      rounds: gateRes.roundsRun,
      initialViolations: gateRes.initialViolations,
      remainingViolations: gateRes.remainingViolations,
      repairs: gateRes.diffs.length,
    },
  );
  ledger.patchCoverageAudit({
    aiReadEpisodes,
    fallbackRowNumbers,
    audioGateRounds: gateRes.roundsRun,
    audioGateViolationsLeft: gateRes.remainingViolations,
  });

  ledger.startStage("thumbs");
  emitProgress({
    stage: "plan",
    percent: 94,
    message: `正在抽取 ${rows.length} 条成片的开头/结尾画面缩略图…`,
  });
  rows = await runMedia(() => populateRowThumbnails(rows, inspection.episodes, signal));
  ledger.endStage("thumbs", "done", `已抽取 ${rows.length * 2} 张首尾封面缩略图`);

  if (lockedRows.length > 0) {
    rows = [...lockedRows, ...rows]
      .sort((a, b) => a.startAbsSec - b.startAbsSec || a.endAbsSec - b.endAbsSec)
      .map((r, idx) => ({ ...r, no: idx + 1 }));
  }

  let avoidedPublishedCount = 0;
  if (avoidPublishedFingerprints.length > 0) {
    const finalHookSigs = new Set(
      rows.map((r) => `ep${r.startEpisodeNum}@${Math.round(r.startLocalSec)}`),
    );
    const finalEndSigs = new Set(
      rows.map((r) => `ep${r.endEpisodeNum}@${Math.round(r.endLocalSec)}`),
    );
    for (const fp of avoidPublishedFingerprints) {
      const hPrefix = fp.hookSig.split(":")[0] || "";
      const ePrefix = fp.endSig.split(":")[0] || "";
      if ((hPrefix && !finalHookSigs.has(hPrefix)) || (ePrefix && !finalEndSigs.has(ePrefix))) {
        avoidedPublishedCount++;
      }
    }
  }

  const customTitle = input.customDramaTitle?.trim();
  const effectiveDramaTitle =
    customTitle && customTitle.length >= 1
      ? customTitle
      : detectedDramaTitle &&
        detectedDramaTitle.trim().length >= 2 &&
        isGenericDateFolderTitle(inspection.dramaTitle)
      ? detectedDramaTitle.trim()
      : inspection.dramaTitle;

  const validation = validateCutPlan(rows, plannerConfig, inspection.totalDurationSec);
  // Minor #9: 默认草稿名日期标签使用本地 MMDD（与 MP4/发布套件本地日期保持一致）。
  const now = new Date();
  const dateTag = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const draftName =
    input.draftName?.trim() || `${dateTag}-${effectiveDramaTitle}-${rows.length}条`;

  const execution: AnalysisExecutionMeta =
    analysisModeUsed === "vision_direct" && aiModelUsed
      ? { mode: "vision_direct", model: aiModelUsed, visionQuality }
      : analysisModeUsed === "text_ai" && aiModelUsed
      ? { mode: "text_ai", model: aiModelUsed, thinkingDepth }
      : { mode: "local_offline" };

  if (aiTelemetry.calls > 0) {
    ledger.setAiTelemetry(aiTelemetry);
  }

  const session: CutPlanSessionDto = {
    sessionId: `ses_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
    createdAt: new Date().toISOString(),
    dramaTitle: effectiveDramaTitle,
    episodesDir: inspection.episodesDir,
    templatePngPath: overlay?.sourcePngPath ?? null,
    outrosDir: inspection.outrosDir,
    draftName,
    clipCountTarget: clipCount,
    minDurationSec,
    maxDurationSec,
    plannerUsed,
    analysisModeUsed,
    execution,
    visionQualityUsed: analysisModeUsed === "vision_direct" ? visionQuality : undefined,
    pacingStrategyUsed: pacingStrategy,
    ...(input.packaging && { packaging: normalizeSeriesPackagingConfig(input.packaging) }),
    ...(input.scenarioPresetId && { scenarioPresetId: input.scenarioPresetId }),
    cacheHits: {
      audio: audioCacheHit,
      subtitles: subtitlesCacheHit,
      directorBatches: reusedDirectorBatches,
    },
    aiModelUsed,
    aiSummary,
    directorReport,
    subtitleSource,
    inspection,
    overlay,
    anchors,
    rows,
    avoidedPublishedCount,
    healthSummary: summarizeBatchHealth(rows),
    ...(aiTelemetry.calls > 0 ? { aiTelemetry } : {}),
    validation,
  };

  const { summary: ledgerSummary } = ledger.finalize(session);
  session.runLedgerSummary = ledgerSummary;
  savePlanSession(session);
  logDiagnostic("info", "plan.done", `排片完成：${effectiveDramaTitle} (${rows.length} 条)`, {
    sessionId: session.sessionId,
    analysisModeUsed,
    audioCacheHit,
    subtitlesCacheHit,
    reusedDirectorBatches,
    aiReadEpisodes,
    audioGateRounds: gateRes.roundsRun,
    audioGateViolationsLeft: gateRes.remainingViolations,
    fallbackCount: fallbackRowNumbers.length,
    passed: validation.passed,
  });
  emitProgress({
    stage: "plan",
    percent: 100,
    message: `已完成 ${rows.length} 条成片排片、04 音频复核与运行日志落盘`,
  });
  return session;
  } finally {
    if (ownedController) endCancelableTask(signal);
  }
}

/**
 * 短剧切片免重扫一键重新 AI 审核：
 * 复用原会话素材路径、片尾/模板开关与本地 v2 字幕/音频缓存，直接用当前选中的云端 AI 模型重新排片！
 */
export async function rerunSeriesAiReview(
  input: {
    sessionId: string;
    analysisMode?: AnalysisMode;
    lockedRowNos?: number[];
  },
  onProgress?: (event: ProgressEventDto) => void,
): Promise<CutPlanSessionDto> {
  const existing = loadPlanSession(input.sessionId);
  if (!existing) {
    throw new Error("找不到要重新审核的短剧切片会话");
  }
  const lockedSet = new Set(input.lockedRowNos ?? []);
  const lockedRows =
    lockedSet.size > 0
      ? existing.rows.filter((r) => lockedSet.has(r.no)).map((r) => ({ ...r, locked: true }))
      : [];
  return generateCutPlanSession(
    {
      episodesDir: existing.episodesDir,
      templatePngPath: existing.templatePngPath,
      outrosDir: existing.outrosDir,
      enableTemplate: Boolean(existing.templatePngPath),
      enableOutro: Boolean(existing.outrosDir || existing.inspection.outros.length > 0),
      customDramaTitle: existing.dramaTitle,
      draftName: existing.draftName,
      clipCount: existing.clipCountTarget,
      minDurationSec: existing.minDurationSec,
      maxDurationSec: existing.maxDurationSec,
      analysisMode: input.analysisMode ?? "auto",
      visionQuality: existing.visionQualityUsed ?? "director",
      pacingStrategy: existing.pacingStrategyUsed ?? "balanced",
      packaging: existing.packaging,
      scenarioPresetId: existing.scenarioPresetId,
      useAiEnhancement: true,
    },
    onProgress,
    lockedRows.length > 0 ? { lockedRows } : undefined,
  );
}

type SeriesExportValidationIssue = {
  rowNos: number[];
  reason: string;
  suggestion: string;
};

function collectSeriesExportValidationIssues(
  session: CutPlanSessionDto,
  validationViolations: string[],
): SeriesExportValidationIssue[] {
  const rows = session.rows;
  const issues: SeriesExportValidationIssue[] = [];
  const addIssue = (rowNos: number[], reason: string, suggestion: string) => {
    const normalized = [...new Set(rowNos)].sort((a, b) => a - b);
    const key = `${normalized.join(",")}|${reason}`;
    if (!issues.some((issue) => `${issue.rowNos.join(",")}|${issue.reason}` === key)) {
      issues.push({ rowNos: normalized, reason, suggestion });
    }
  };

  const byOpenText = new Map<string, CutRowDto[]>();
  const byEndText = new Map<string, CutRowDto[]>();
  const byStartAnchorId = new Map<string, CutRowDto[]>();
  const byEndAnchorId = new Map<string, CutRowDto[]>();
  for (const row of rows) {
    if (row.openText.trim()) {
      const group = byOpenText.get(row.openText) ?? [];
      group.push(row);
      byOpenText.set(row.openText, group);
    }
    if (row.endText.trim()) {
      const group = byEndText.get(row.endText) ?? [];
      group.push(row);
      byEndText.set(row.endText, group);
    }
    if (row.startAnchorId) {
      const group = byStartAnchorId.get(row.startAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      byStartAnchorId.set(row.startAnchorId, group);
    }
    if (row.endAnchorId) {
      const group = byEndAnchorId.get(row.endAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      byEndAnchorId.set(row.endAnchorId, group);
    }
  }

  for (const [openText, group] of byOpenText) {
    if (group.length > 2) {
      addIssue(
        group.map((row) => row.no),
        `开头「${openText.slice(0, 16)}」复用 ${group.length} 次，超过最多 2 次的整批红线`,
        "请返回审片修复：更换其中的开头锚点，使同一开头最多出现两次",
      );
    }
  }

  for (const [endText, group] of byEndText) {
    if (group.length < 2) continue;
    const anchorKeys = new Set(
      group.map((row) => row.endAnchorId || `time:${row.endAbsSec.toFixed(3)}`),
    );
    if (anchorKeys.size > 1) {
      addIssue(
        group.map((row) => row.no),
        `结尾文本「${endText.slice(0, 18)}」相同但结尾锚点不同`,
        "请返回审片修复：为冲突条目选择唯一的结尾锚点和结尾文本组合",
      );
    } else {
      addIssue(
        group.map((row) => row.no),
        `结尾钩子「${endText.slice(0, 18)}」重复，违反全局结尾唯一规则`,
        "请返回审片修复：更换其中一条的结尾锚点或结尾文本",
      );
    }
  }

  for (const [anchorId, group] of byStartAnchorId) {
    if (group.length > 2) {
      addIssue(
        group.map((row) => row.no),
        `开头锚点 ${anchorId} 复用 ${group.length} 次，超过最多 2 次的整批红线`,
        "请返回审片修复：更换其中的开头锚点，使同一开头最多出现两次",
      );
      continue;
    }
    if (group.length === 2) {
      const openTextSet = new Set(group.map((row) => row.openText.trim()));
      if (openTextSet.size > 1) {
        const titleSet = new Set(group.map((row) => row.title.trim()));
        const titleDetail = titleSet.size > 1 ? "且标题不同" : "";
        addIssue(
          group.map((row) => row.no),
          `开头锚点 ${anchorId} 重复使用且开头文本不一致${titleDetail}`,
          "请返回审片修复：为重复条目选择不同的开头锚点或统一同开头变体文本",
        );
      }
    }
  }

  for (const [anchorId, group] of byEndAnchorId) {
    if (group.length < 2) continue;
    addIssue(
      group.map((row) => row.no),
      `结尾锚点 ${anchorId} 重复使用，违反全局结尾唯一规则`,
      "请返回审片修复：为重复条目选择不同的结尾锚点",
    );
  }

  for (const violation of validationViolations) {
    const rowNos = new Set<number>();
    const rowPattern = /第\s*(\d+)(?:\s*[\/,]\s*(\d+))?\s*条/g;
    for (const match of violation.matchAll(rowPattern)) {
      rowNos.add(Number(match[1]));
      if (match[2]) rowNos.add(Number(match[2]));
    }
    if (rowNos.size === 0) {
      for (const row of rows) {
        if (
          (row.openText && violation.includes(row.openText.slice(0, 16))) ||
          (row.endText && violation.includes(row.endText.slice(0, 18)))
        ) {
          rowNos.add(row.no);
        }
      }
    }
    addIssue(
      rowNos.size > 0 ? [...rowNos] : rows.map((row) => row.no),
      violation,
      "返回审片修复该条目后重新执行整批校验",
    );
  }

  return issues;
}

/**
 * Export gate for original-footage series. Validation is always recomputed for the
 * complete session. A partial MP4 trial may proceed only when none of the selected
 * rows participates in a batch-wide conflict. Draft and full MP4 exports always
 * validate the complete batch.
 */
export function assertSeriesValidationForExport(
  session: CutPlanSessionDto,
  clipNos?: number[],
): void {
  const validation = validateCutPlan(
    session.rows,
    {
      clipCount: session.clipCountTarget || session.rows.length,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
      maxSameOpening: 2,
    },
    session.inspection.totalDurationSec,
  );
  const issues = collectSeriesExportValidationIssues(session, validation.violations);
  if (validation.passed && issues.length === 0) return;

  const targetNos = clipNos && clipNos.length > 0 ? new Set(clipNos) : null;
  const hitIssues = targetNos
    ? issues.filter((issue) => issue.rowNos.some((no) => targetNos.has(no)))
    : issues;
  if (targetNos && hitIssues.length === 0) return;

  const affectedRows = targetNos
    ? [...new Set(hitIssues.flatMap((issue) => issue.rowNos).filter((no) => targetNos.has(no)))]
    : [...new Set(issues.flatMap((issue) => issue.rowNos))];
  const renderedIssues = (targetNos ? hitIssues : issues).map(
    (issue) => `第 ${issue.rowNos.join("、")} 条：${issue.reason}。建议${issue.suggestion}`,
  );
  const fallback = validation.violations.length > 0 ? validation.violations.join("；") : "未通过整批唯一性规则";
  const scope = targetNos
    ? `所选 MP4 条 (第 ${affectedRows.join("、")} 条) 命中整批冲突`
    : "整批导出命中整批冲突";
  throw new Error(
    `原片整批校验未通过，已阻止导出。${scope}。${renderedIssues.join("；") || fallback}。请返回审片修复后重新执行整批校验。`,
  );
}

function seriesOutroName(row: CutRowDto, outro?: OutroItemDto): string {
  return path.basename(outro?.filePath || outro?.fileName || row.outroFileName || row.outroId || "未知片尾");
}

// 模板处理、等待写入和逐条渲染期间，片尾仍可能被移走。
function onSeriesOutroLost(row: CutRowDto, outro?: OutroItemDto): never {
  throw new Error(`第 ${row.no} 条指定的片尾文件已不可用（${seriesOutroName(row, outro)}），请返回审片重新定位片尾或关闭片尾后再导出`);
}

function assertSeriesOutrosAvailable(session: CutPlanSessionDto, rows: CutRowDto[]): void {
  const outroById = new Map(session.inspection.outros.map((outro) => [outro.id, outro]));
  const missing = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.outroId) continue;
    const outro = outroById.get(row.outroId);
    if (outro?.filePath && fs.statSync(outro.filePath, { throwIfNoEntry: false })?.isFile()) continue;
    const fileName = seriesOutroName(row, outro);
    const numbers = missing.get(fileName) ?? [];
    numbers.push(row.no);
    missing.set(fileName, numbers);
  }
  if (missing.size > 0) {
    const details = Array.from(missing, ([name, numbers]) =>
      `第 ${numbers.join("、")} 条指定的片尾文件不存在（${name}）`,
    );
    throw new Error(`${details.join("；")}，请返回审片重新定位片尾或关闭片尾后再导出`);
  }
}

export async function exportSessionToJianyingDraft(
  input: ExportJianyingDraftInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<ExportJianyingDraftResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");
  assertNoBlockedClipsForExport(session.rows);
  assertSeriesValidationForExport(session);
  assertSeriesOutrosAvailable(session, session.rows);

  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const draftName = input.draftName?.trim() || session.draftName;
  const targetAuditDir = resolveSeriesAuditTarget(
    input.includeAuditBundle ?? settings.exportAuditBundleByDefault,
    input.auditOutputDir,
    path.resolve(resolveDataDir(), "deliverables"),
    sanitizeJianyingDraftName(draftName, session.sessionId),
  );

  onProgress?.({
    stage: "draft",
    percent: 25,
    message: `正在生成 ${session.rows.length} 条多时间线明文剪映草稿…`,
  });

  const hardenedPath = await resolveExportOverlay(session);
  const res = await exportDraftOnce({
    draftsRoot,
    draftName,
    session,
    includeSubtitleTrack: input.includeSubtitleTrack,
    write: () => writeMultiTimelineJianyingDraft({
      draftsRoot,
      draftName,
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
      fps: session.inspection.dominantFps,
      rows: session.rows,
      episodes: session.inspection.episodes,
      outros: session.inspection.outros,
      onMissingOutro: onSeriesOutroLost,
      hardenedOverlaySourcePath: hardenedPath,
      includeSubtitleTrack: Boolean(input.includeSubtitleTrack),
      anchors: session.anchors,
    }),
  });

  if (!res.reused) {
    try {
      recordPublishedFingerprints(
        session.dramaTitle,
        "series",
        session.rows.map((r) => buildSeriesPublishedFingerprint(r)),
      );
    } catch {
      // non-fatal fingerprint record
    }
  }

  const audit = await exportSeriesAuditAfterDelivery(session, targetAuditDir, "剪映草稿");

  onProgress?.({
    stage: "draft",
    percent: 100,
    message: `剪映草稿已写入并完成 ${res.timelineCount} 条轨道自检`,
  });
  return { ...res, ...audit };
}

type SeriesMp4Input = ExportMp4InputDto & Pick<ExportJianyingDraftInputDto, "auditOutputDir">;

let foregroundMp4: { key: string; signal: AbortSignal; result: Promise<ExportMp4ResultDto> } | undefined;

export async function exportSessionToMp4(
  input: SeriesMp4Input,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: { signal?: AbortSignal; mediaPool?: AsyncSemaphore; jobId?: string },
): Promise<ExportMp4ResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");
  if (runtime?.signal) return renderSessionMp4(session, input, runtime.signal, onProgress, runtime);

  // A repeated foreground click must not abort the export it is trying to resume.
  const key = crypto.createHash("sha256").update(JSON.stringify([input, session])).digest("hex");
  if (foregroundMp4?.key === key && !foregroundMp4.signal.aborted) return foregroundMp4.result;
  const signal = beginCancelableTask();
  const result = renderSessionMp4(session, input, signal, onProgress, runtime);
  foregroundMp4 = { key, signal, result };
  try {
    return await result;
  } finally {
    if (foregroundMp4?.signal === signal) foregroundMp4 = undefined;
    endCancelableTask(signal);
  }
}

async function renderSessionMp4(
  session: CutPlanSessionDto,
  input: SeriesMp4Input,
  signal: AbortSignal,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: { mediaPool?: AsyncSemaphore; jobId?: string },
): Promise<ExportMp4ResultDto> {
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, signal) : fn();
  const settings = getAppSettings();

  const selectedRows =
    input.clipNumbers && input.clipNumbers.length > 0
      ? session.rows.filter((r) => input.clipNumbers!.includes(r.no))
      : session.rows;

  if (selectedRows.length === 0) {
    throw new Error("没有选中任何要导出的成片");
  }
  assertNoBlockedClipsForExport(session.rows, input.clipNumbers);
  // A partial MP4 trial is allowed only when its selected rows do not participate in a batch conflict.
  assertSeriesValidationForExport(session, input.clipNumbers);
  assertSeriesOutrosAvailable(session, selectedRows);

  const { dedupIntensity } = normalizeSeriesPackagingConfig(session.packaging);
  if (dedupIntensity !== "off") {
    const { minTotalSec, maxTotalSec } = computeSeriesGateBounds(session);
    for (const row of selectedRows) {
      const { speedRatio } = resolveSeriesDedupParams(dedupIntensity, row.no);
      const outro = session.inspection.outros.find((item) => item.id === row.outroId);
      const duration = (row.endAbsSec - row.startAbsSec) / speedRatio + (outro?.durationSec ?? 0);
      if (duration < minTotalSec || duration > maxTotalSec) {
        throw new Error(`第 ${row.no} 条变速后总时长 ${duration.toFixed(2)} 秒超出范围，请调整切点或减弱去重`);
      }
      if (row.postSpeechGapSec / speedRatio < 0.35) {
        throw new Error(`第 ${row.no} 条变速后句尾静音不足 0.35 秒，请调整切点或减弱去重`);
      }
    }
  }

  const targetAuditDir = resolveSeriesAuditTarget(
    input.includeAuditBundle ?? (settings.exportAuditBundleByDefault && !input.clipNumbers?.length),
    input.auditOutputDir,
    path.resolve(input.outputDir),
    `${deliveryBaseName(session)}-交付审计包`,
  );
  const hardenedPath = await resolveExportOverlay(session, signal);

  const res = await runMedia(() =>
    exportDirectMp4Clips({
      sessionId: session.sessionId,
      outputDir: input.outputDir,
      dramaTitle: session.dramaTitle,
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
      fps: session.inspection.dominantFps,
      rows: selectedRows,
      packaging: session.packaging,
      anchors: session.anchors,
      episodes: session.inspection.episodes,
      outros: session.inspection.outros,
      onMissingOutro: onSeriesOutroLost,
      templatePngPath: session.templatePngPath,
      hardenedOverlayPath: hardenedPath,
      fileNamingTemplate: input.fileNamingTemplate || settings.fileNamingTemplate,
      signal,
      onClipExported: (exported) => {
        // I8: 每条 MP4 成片成功落盘后立即登记发布指纹（与剪映草稿导出保持同一指纹格式），
        // 彻底避免批次中途失败时已导出成片漏登指纹。
        const row = selectedRows.find((r) => r.no === exported.clipNo);
        if (!row) return;
        try {
          recordPublishedFingerprints(session.dramaTitle, "series", [
            buildSeriesPublishedFingerprint(row),
          ]);
        } catch {
          // non-fatal fingerprint record
        }
      },
      onProgress: (percent, detail) => {
        onProgress?.({
          ...(runtime?.jobId ? { jobId: runtime.jobId } : {}),
          stage: "mp4",
          percent,
          message: detail,
        });
      },
    }),
  );

  const audit = await exportSeriesAuditAfterDelivery(session, targetAuditDir, "MP4 成片", signal);
  return { ...res, ...audit };
}
