import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AI_VENDOR_PRESETS,
  type AiCapabilityKind,
  type AnalysisExecutionMeta,
  type AnalysisMode,
  type ClipRowActionInputDto,
  type CutPlanSessionDto,
  type CutRowDto,
  type EnvironmentStatusDto,
  type EpisodeItemDto,
  type ExportDeliveryBundleResultDto,
  type ExportDiagnosticsResultDto,
  type ExportJianyingDraftInputDto,
  type ExportJianyingDraftResultDto,
  type ExportMp4InputDto,
  type ExportMp4ResultDto,
  type FetchAiModelsInputDto,
  type FetchAiModelsResultDto,
  type GeneratePlanInputDto,
  type JianyingStatusDto,
  type NudgeClipInputDto,
  type OverlayPreviewDto,
  type PacingStrategy,
  type PreviewClipAudioInputDto,
  type PreviewClipAudioResultDto,
  type PreviewClipFrameInputDto,
  type PreviewClipFrameResultDto,
  type PreviewClipVideoResultDto,
  type ProgressEventDto,
  type RunLedgerDto,
  type SeriesBatchFolderItemDto,
  type UpdateClipRowInputDto,
  type VisionQualityMode,
} from "../../shared/duanju-ipc";
import {
  checkBinaryExecutable,
  closeJianyingProcess,
  detectJianyingExecutablePath,
  isJianyingRunning,
  resolveFfmpegPath,
  resolveFfprobePath,
  resolveWhisperPaths,
  resolveWinOcrScriptPath,
} from "../media/bundled-paths";
import { runFfmpegBuffer } from "../media/ffmpeg";
import {
  getAppSettings,
  getRawApiKey,
  listPublishedFingerprints,
  loadPlanSession,
  recordPublishedFingerprints,
  resolveDataDir,
  saveAppSettings,
  savePlanSession,
} from "../storage/app-store";
import { exportDiagnosticBundle, logDiagnostic } from "../storage/diagnostic-log";
import { aiProbeEndpoint } from "./ai-gateway";
import {
  classifyAiModel,
  fetchAvailableAiModels,
  probeModelVisionSupport,
} from "./ai-models";
import {
  getActiveAiRuntimeSummary,
  getAiProviderRegistry,
  resolveAiRouteCandidates,
} from "./ai-provider-registry";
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
  buildRowFromAnchors,
  planWithCloudAi,
  planWithLocalRules,
  planWithVisionVideoAi,
  validateCutPlan,
  verifyAndEnrichRationales,
} from "./cut-planner";
import { exportSessionDeliveryBundle } from "./delivery-bundle";
import { writeMultiTimelineJianyingDraft } from "./jianying-direct-writer";
import { type AsyncSemaphore, sharedJobManager } from "./job-manager";
import { exportDirectMp4Clips } from "./mp4-exporter";
import { hardenTemplateOverlay } from "./overlay-hardener";
import { appendUserMutationDiff, loadRunLedger, RunLedgerBuilder } from "./run-ledger";
import { extractDramaSubtitles } from "./subtitle-extractor";
import { createSampleDramaBundle, expandContinuousRangeToClips, inspectDramaInputs, locateAtAbsSec } from "./timeline-probe";
import { clampUserVolumeOffsetDb } from "./mashup-policy";
import {
  extractAudioSnippetDataUrl,
  extractFrameThumbDataUrl,
  extractHdFrameDataUrl,
} from "./vision-storyboard";

/**
 * 单一深模块（cutSeries）：隐藏盘点、OCR/视觉分镜直看、20ms RMS 人声卡点、
 * 导演级双阶段思考、模板像素去黑边与剪映直写/进程联动全部细节。
 */

let activeAbortController: AbortController | null = null;

function beginCancelableTask(): AbortSignal {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  activeAbortController = new AbortController();
  return activeAbortController.signal;
}

export function cancelActiveDuanjuTask(): boolean {
  return sharedJobManager.cancelLatestRunning();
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
    targetDir: input.targetDir,
    includeContactSheets: input.includeContactSheets ?? true,
  });
}

export function getEnvironmentStatus(appVersion = "1.1.0"): EnvironmentStatusDto {
  const ffmpegPath = resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath();
  const settings = getAppSettings();
  const rtAi = getActiveAiRuntimeSummary();
  const reg = getAiProviderRegistry();

  return {
    appVersion,
    ffmpegAvailable: checkBinaryExecutable(ffmpegPath),
    ffmpegPath,
    ffprobeAvailable: checkBinaryExecutable(ffprobePath),
    ffprobePath,
    ocrAvailable: resolveWinOcrScriptPath() !== null,
    whisperAvailable: resolveWhisperPaths() !== null,
    detectedDraftsRoot: settings.draftsRoot,
    jianyingRunning: isJianyingRunning(),
    jianyingExePath: detectJianyingExecutablePath(),
    aiConfigured: rtAi.configured,
    aiVendorLabel: rtAi.providerName,
    aiModel: rtAi.model,
    aiCapability: rtAi.capability,
    aiVisionVerified: rtAi.visionVerified,
    activeProviderId: rtAi.providerId,
    activeProviderName: rtAi.providerName,
    totalConfiguredProviders: rtAi.totalConfiguredProviders,
    totalEnabledModels: rtAi.totalEnabledModels,
    localMagpieDetected: reg.localMagpieDetected,
  };
}

export function refreshJianyingAppStatus(): JianyingStatusDto {
  return {
    running: isJianyingRunning(),
    executablePath: detectJianyingExecutablePath(),
  };
}

export async function closeJianyingApp(): Promise<{
  ok: boolean;
  running: boolean;
  message: string;
}> {
  return closeJianyingProcess();
}

export function launchJianyingApp(): { ok: boolean; message: string } {
  const exePath = detectJianyingExecutablePath();
  if (!exePath || !fs.existsSync(exePath)) {
    return { ok: false, message: "未在本机自动探测到 JianyingPro.exe，请手动打开剪映专业版" };
  }
  try {
    const child = spawn(exePath, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();
    return { ok: true, message: "正在启动剪映专业版，请稍候片刻在首页点击新草稿…" };
  } catch (err) {
    return {
      ok: false,
      message: `启动剪映失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function createDemoDrama(targetDir?: string): Promise<{
  episodesDir: string;
  templatePngPath: string;
  outrosDir: string;
}> {
  const root = targetDir ? path.resolve(targetDir) : path.join(os.tmpdir(), "muxi-sample-drama");
  return createSampleDramaBundle(root);
}

export async function previewTemplateOverlay(input: {
  templatePngPath: string;
  sampleVideoPath?: string | null;
}): Promise<OverlayPreviewDto> {
  return hardenTemplateOverlay({
    templatePngPath: input.templatePngPath,
    sampleVideoPath: input.sampleVideoPath,
  });
}

function isGenericDateFolderTitle(title: string): boolean {
  const t = title.trim();
  if (t.length <= 3) return true;
  return /^(\d{1,2}月\d{1,2}日|\d{4,8}|\d{1,2}[-_.]\d{1,2}|新建文件夹|未命名|视频|素材|成片|原片|短剧|folder|video|drama|downloads|clip)/i.test(
    t,
  );
}

async function populateRowThumbnails(
  rows: CutRowDto[],
  episodes: EpisodeItemDto[],
  signal?: AbortSignal,
): Promise<CutRowDto[]> {
  const result = rows.map((r) => ({ ...r }));
  const concurrency = 4;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < result.length) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const idx = cursor++;
      const row = result[idx];
      const openSec = Math.min(row.endAbsSec, row.startAbsSec + 0.55);
      const endSec = Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
      const [openThumb, endThumb] = await Promise.all([
        extractFrameThumbDataUrl(episodes, openSec, signal),
        extractFrameThumbDataUrl(episodes, endSec, signal),
      ]);
      row.openThumbDataUrl = openThumb;
      row.endThumbDataUrl = endThumb;
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, result.length) }, () => worker()),
  );
  return result;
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
  let plannerUsed: "local_rules" | "cloud_ai" = "local_rules";
  let analysisModeUsed: "vision_direct" | "text_ai" | "local_offline" = "local_offline";
  let aiModelUsed: string | null = null;
  let aiSummary: string | null = null;
  let detectedDramaTitle: string | null = null;
  let directorReport: CutPlanSessionDto["directorReport"] = null;
  let reusedDirectorBatches = 0;
  let aiReadEpisodes = inspection.episodes.length;
  let fallbackRowNumbers: number[] = [];
  let rows: CutRowDto[];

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

  const avgOutro =
    inspection.outros.length > 0
      ? inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) / inspection.outros.length
      : 0;
  const footageShort = inspection.totalDurationSec + avgOutro < minDurationSec;
  const gateMinBody = footageShort
    ? Math.max(8, Math.round(inspection.totalDurationSec * 0.25 - avgOutro))
    : Math.max(12, Math.round(minDurationSec - avgOutro));
  const gateMaxBody = footageShort
    ? Math.max(gateMinBody + 6, Math.round(inspection.totalDurationSec * 0.85 - avgOutro))
    : Math.max(gateMinBody + 15, Math.round(maxDurationSec - avgOutro));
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
  const dateTag = new Date().toISOString().slice(5, 10).replace("-", "");
  const draftName =
    input.draftName?.trim() || `${dateTag}-${effectiveDramaTitle}-${rows.length}条`;

  const execution: AnalysisExecutionMeta =
    analysisModeUsed === "vision_direct" && aiModelUsed
      ? { mode: "vision_direct", model: aiModelUsed, visionQuality }
      : analysisModeUsed === "text_ai" && aiModelUsed
      ? { mode: "text_ai", model: aiModelUsed, thinkingDepth }
      : { mode: "local_offline" };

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
  if (ownedController) activeAbortController = null;
  return session;
}

/**
 * 短剧切片免重扫一键重新 AI 审核：
 * 复用原会话素材路径、片尾/模板开关与本地 v2 字幕/音频缓存，直接用当前选中的云端 AI 模型重新排片！
 */
export async function rerunSeriesAiReview(
  input: {
    sessionId: string;
    analysisMode?: "auto" | "vision_direct" | "text_ai";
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
      useAiEnhancement: true,
    },
    onProgress,
    lockedRows.length > 0 ? { lockedRows } : undefined,
  );
}

/**
 * 一键将某条成片的「开头句」或「结尾钩子句」切换为前一句 / 下一句，并自动重新吸附人声包络 + 重算全表校验。
 */
export function nudgeSessionClipSentence(input: NudgeClipInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请重新生成排片");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const row = session.rows[rowIdx];

  const anchors = session.anchors;
  const anchorById = new Map(anchors.map((a, idx) => [a.id, { anchor: a, idx }]));

  let startAnc =
    (row.startAnchorId ? anchorById.get(row.startAnchorId)?.anchor : undefined) ??
    anchors.find((a) => a.absStartSec >= row.startAbsSec) ??
    anchors[0];
  let endAnc =
    (row.endAnchorId ? anchorById.get(row.endAnchorId)?.anchor : undefined) ??
    [...anchors].reverse().find((a) => a.absEndSec <= row.endAbsSec) ??
    anchors[anchors.length - 1];

  if (input.target === "start") {
    const curIdx = anchors.findIndex((a) => a.id === startAnc.id);
    const nextIdx = Math.max(0, Math.min(anchors.length - 2, curIdx + input.direction));
    if (anchors[nextIdx].absStartSec < endAnc.absEndSec - 3) {
      startAnc = anchors[nextIdx];
    }
  } else {
    const curIdx = anchors.findIndex((a) => a.id === endAnc.id);
    let chosenIdx = Math.max(1, Math.min(anchors.length - 1, curIdx + input.direction));
    for (let step = 1; step <= 3; step++) {
      const candIdx = curIdx + input.direction * step;
      if (candIdx >= 1 && candIdx < anchors.length) {
        if (
          anchors[candIdx].absEndSec > startAnc.absStartSec + 5 &&
          anchors[candIdx].postSilenceSec >= 0.35
        ) {
          chosenIdx = candIdx;
          break;
        }
      }
    }
    if (anchors[chosenIdx].absEndSec > startAnc.absStartSec + 3) {
      endAnc = anchors[chosenIdx];
    }
  }

  const outro = row.outroId
    ? session.inspection.outros.find((o) => o.id === row.outroId) ?? null
    : null;

  const updatedRow = buildRowFromAnchors({
    no: row.no,
    title: row.title,
    origin: "user_edited",
    startAnchor: startAnc,
    endAnchor: endAnc,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });
  updatedRow.openThumbDataUrl = row.openThumbDataUrl ?? null;
  updatedRow.endThumbDataUrl = row.endThumbDataUrl ?? null;
  updatedRow.locked = row.locked;

  const nextRows = [...session.rows];
  nextRows[rowIdx] = updatedRow;

  const validation = validateCutPlan(
    nextRows,
    {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
    },
    session.inspection.totalDurationSec,
  );

  const updatedSession: CutPlanSessionDto = {
    ...session,
    rows: nextRows,
    validation,
  };
  savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_nudge",
    clipNo: row.no,
    field: input.target === "start" ? "startAnchor" : "endAnchor",
    beforeValue:
      input.target === "start"
        ? `${row.startAbsSec.toFixed(2)}s (「${row.openText.slice(0, 24)}」)`
        : `${row.endAbsSec.toFixed(2)}s (「${row.endText.slice(0, 24)}」)`,
    afterValue:
      input.target === "start"
        ? `${updatedRow.startAbsSec.toFixed(2)}s (「${updatedRow.openText.slice(0, 24)}」)`
        : `${updatedRow.endAbsSec.toFixed(2)}s (「${updatedRow.endText.slice(0, 24)}」)`,
    reason: `用户点击${input.target === "start" ? "开头" : "结尾"}${input.direction === -1 ? "前一句" : "后一句"}微调`,
  });
  return updatedSession;
}

export function updateSessionClipRow(input: UpdateClipRowInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const prev = session.rows[rowIdx];

  if (input.startAnchorId || input.endAnchorId) {
    const startAnc =
      (input.startAnchorId
        ? session.anchors.find((a) => a.id === input.startAnchorId)
        : undefined) ??
      (prev.startAnchorId
        ? session.anchors.find((a) => a.id === prev.startAnchorId)
        : undefined) ??
      session.anchors[0];
    const endAnc =
      (input.endAnchorId
        ? session.anchors.find((a) => a.id === input.endAnchorId)
        : undefined) ??
      (prev.endAnchorId
        ? session.anchors.find((a) => a.id === prev.endAnchorId)
        : undefined) ??
      session.anchors[session.anchors.length - 1];
    if (startAnc && endAnc && endAnc.absEndSec > startAnc.absStartSec + 3) {
      const outroId = input.outroId !== undefined ? input.outroId : prev.outroId;
      const outro = outroId
        ? session.inspection.outros.find((o) => o.id === outroId) ?? null
        : null;
      const rebuilt = buildRowFromAnchors({
        no: prev.no,
        title: input.title ?? prev.title,
        origin: "user_edited",
        startAnchor: startAnc,
        endAnchor: endAnc,
        allAnchors: session.anchors,
        episodes: session.inspection.episodes,
        outro,
      });
      rebuilt.openThumbDataUrl = prev.openThumbDataUrl ?? null;
      rebuilt.endThumbDataUrl = prev.endThumbDataUrl ?? null;
      rebuilt.locked = prev.locked;
      const nextRows = [...session.rows];
      nextRows[rowIdx] = rebuilt;
      const enriched = verifyAndEnrichRationales({
        rows: nextRows,
        anchors: session.anchors,
        episodes: session.inspection.episodes,
      });
      const validation = validateCutPlan(
        enriched.rows,
        {
          clipCount: session.clipCountTarget,
          minDurationSec: session.minDurationSec,
          maxDurationSec: session.maxDurationSec,
        },
        session.inspection.totalDurationSec,
      );
      const updatedSession: CutPlanSessionDto = {
        ...session,
        rows: enriched.rows,
        validation,
      };
      savePlanSession(updatedSession);
      appendUserMutationDiff(updatedSession, {
        round: "user_edit",
        clipNo: prev.no,
        field: input.startAnchorId ? "startAnchor" : "endAnchor",
        beforeValue: `${prev.startAbsSec.toFixed(2)}s (「${prev.openText.slice(0, 24)}」)`,
        afterValue: `${rebuilt.startAbsSec.toFixed(2)}s (「${rebuilt.openText.slice(0, 24)}」)`,
        reason: "用户从落选对比池一键切换锚点",
      });
      return updatedSession;
    }
  }

  const startAbsSec = input.startAbsSec !== undefined ? input.startAbsSec : prev.startAbsSec;
  const endAbsSec =
    input.endAbsSec !== undefined
      ? Math.max(startAbsSec + 1, input.endAbsSec)
      : Math.max(startAbsSec + 1, prev.endAbsSec);

  const outroId = input.outroId !== undefined ? input.outroId : prev.outroId;
  const outro = outroId
    ? session.inspection.outros.find((o) => o.id === outroId) ?? null
    : null;

  const startLoc = locateAtAbsSec(session.inspection.episodes, startAbsSec);
  const endLoc = locateAtAbsSec(session.inspection.episodes, endAbsSec);
  const bodyDurationSec = Math.round((endAbsSec - startAbsSec) * 100) / 100;
  const outroDurationSec = outro ? Math.round(outro.durationSec * 100) / 100 : 0;

  const nextRow = {
    ...prev,
    title: input.title !== undefined ? input.title : prev.title,
    startAbsSec: Math.round(startAbsSec * 100) / 100,
    endAbsSec: Math.round(endAbsSec * 100) / 100,
    bodyDurationSec,
    outroId: outro?.id ?? null,
    outroFileName: outro?.fileName ?? null,
    outroDurationSec,
    totalDurationSec: Math.round((bodyDurationSec + outroDurationSec) * 100) / 100,
    startEpisodeNum: startLoc.episode.episodeNum,
    startLocalSec: startLoc.localSec,
    endEpisodeNum: endLoc.episode.episodeNum,
    endLocalSec: endLoc.localSec,
    openText: input.openText !== undefined ? input.openText : prev.openText,
    endText: input.endText !== undefined ? input.endText : prev.endText,
    audioGainDb:
      input.audioGainDb !== undefined
        ? clampUserVolumeOffsetDb(input.audioGainDb)
        : prev.audioGainDb,
  };

  const nextRows = [...session.rows];
  nextRows[rowIdx] = nextRow;

  const validation = validateCutPlan(
    nextRows,
    {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
    },
    session.inspection.totalDurationSec,
  );

  const updatedSession: CutPlanSessionDto = {
    ...session,
    rows: nextRows,
    validation,
  };
  savePlanSession(updatedSession);
  return updatedSession;
}

/**
 * 异步刷新单条成片的开头/结尾缩略图（供 IPC 在微调切点后自动调用，保持 nudge/update 同步兼容）。
 */
export async function refreshSessionClipThumbnails(
  sessionId: string,
  clipNo: number,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话");
  const idx = session.rows.findIndex((r) => r.no === clipNo);
  if (idx === -1) return session;
  const row = session.rows[idx];
  const openSec = Math.min(row.endAbsSec, row.startAbsSec + 0.55);
  const endSec = Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
  const [openThumb, endThumb] = await Promise.all([
    extractFrameThumbDataUrl(session.inspection.episodes, openSec),
    extractFrameThumbDataUrl(session.inspection.episodes, endSec),
  ]);
  const nextRows = [...session.rows];
  nextRows[idx] = { ...row, openThumbDataUrl: openThumb, endThumbDataUrl: endThumb };
  const updated: CutPlanSessionDto = { ...session, rows: nextRows };
  savePlanSession(updated);
  return updated;
}

/**
 * 一键「以同款爆款开头衍生不同悬念结尾」（严格守住同开头复用 ≤ 2 次 & 结尾全局唯一红线）。
 */
export async function spawnSessionClipVariant(
  input: ClipRowActionInputDto,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");

  const sourceRow = session.rows.find((r) => r.no === input.clipNo);
  if (!sourceRow) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const sameOpenCount = session.rows.filter(
    (r) =>
      r.openText === sourceRow.openText ||
      (sourceRow.startAnchorId && r.startAnchorId === sourceRow.startAnchorId),
  ).length;
  if (sameOpenCount >= 2) {
    throw new Error("该高光开头已复用达上限（最多 2 条），请选择其他爆款开头衍生");
  }

  const anchors = session.anchors;
  const startAnchor =
    (sourceRow.startAnchorId
      ? anchors.find((a) => a.id === sourceRow.startAnchorId)
      : undefined) ??
    anchors.find((a) => Math.abs(a.absStartSec - sourceRow.startAbsSec) <= 1.2) ??
    anchors.find((a) => a.absStartSec >= sourceRow.startAbsSec) ??
    anchors[0];
  if (!startAnchor) throw new Error("当前会话缺少人声锚点，无法衍生变体");

  const usedEndIds = new Set(session.rows.map((r) => r.endAnchorId).filter(Boolean));
  const usedEndTexts = new Set(session.rows.map((r) => r.endText));
  const avgOutro =
    session.inspection.outros.length > 0
      ? session.inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) /
        session.inspection.outros.length
      : 0;
  const totalSec = session.inspection.totalDurationSec;
  const footageShort = totalSec + avgOutro < session.minDurationSec;
  const minBody = footageShort
    ? Math.max(8, totalSec * 0.25 - avgOutro)
    : Math.max(15, session.minDurationSec - avgOutro);
  const maxBody = footageShort
    ? Math.max(minBody + 8, totalSec * 0.85 - avgOutro)
    : Math.max(minBody + 15, session.maxDurationSec - avgOutro);

  const pickBestEnd = (lo: number, hi: number) => {
    let best: { anchor: (typeof anchors)[number]; score: number } | null = null;
    for (const cand of anchors) {
      if (cand.absEndSec <= startAnchor.absStartSec + 5) continue;
      if (usedEndIds.has(cand.id) || usedEndTexts.has(cand.text)) continue;
      const bodyDur = cand.absEndSec + 0.38 - startAnchor.absStartSec;
      if (bodyDur < lo || bodyDur > hi) continue;
      const diffFromSource = Math.abs(bodyDur - sourceRow.bodyDurationSec);
      const silenceBonus = cand.postSilenceSec >= 0.35 ? 45 : -25;
      const staggerBonus = diffFromSource >= 18 ? 22 : diffFromSource >= 8 ? 10 : -15;
      const score = cand.cliffhangerScore + silenceBonus + staggerBonus;
      if (!best || score > best.score) {
        best = { anchor: cand, score };
      }
    }
    return best?.anchor ?? null;
  };

  const chosenEnd =
    pickBestEnd(minBody, maxBody) ??
    pickBestEnd(Math.max(8, minBody - 25), maxBody + 35);
  if (!chosenEnd) {
    throw new Error("该开头之后暂无可用的全新悬念结尾（剩余时长不足或候选结尾已用完）");
  }

  const outro =
    session.inspection.outros.length > 0
      ? session.inspection.outros[session.rows.length % session.inspection.outros.length]
      : null;

  const variantRow = buildRowFromAnchors({
    no: session.rows.length + 1,
    title: `${sourceRow.title.slice(0, 12)}·变体`,
    origin: "user_edited",
    openTextOverride: sourceRow.openText,
    openScore: sourceRow.openScore,
    openReason: sourceRow.openReason ? `${sourceRow.openReason}（同开头变体）` : "同款爆款开头复用变体",
    startAnchor,
    endAnchor: chosenEnd,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });

  const openSec = Math.min(variantRow.endAbsSec, variantRow.startAbsSec + 0.55);
  const endSec = Math.max(variantRow.startAbsSec + 0.25, variantRow.endAbsSec - 0.85);
  const [openThumb, endThumb] = await Promise.all([
    extractFrameThumbDataUrl(session.inspection.episodes, openSec),
    extractFrameThumbDataUrl(session.inspection.episodes, endSec),
  ]);
  variantRow.openThumbDataUrl = openThumb ?? sourceRow.openThumbDataUrl ?? null;
  variantRow.endThumbDataUrl = endThumb;

  const nextRows = [...session.rows, variantRow]
    .sort((a, b) => a.startAbsSec - b.startAbsSec || a.endAbsSec - b.endAbsSec)
    .map((r, idx) => ({ ...r, no: idx + 1 }));

  const validation = validateCutPlan(
    nextRows,
    {
      clipCount: nextRows.length,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
    },
    session.inspection.totalDurationSec,
  );

  const updatedSession: CutPlanSessionDto = {
    ...session,
    clipCountTarget: nextRows.length,
    rows: nextRows,
    validation,
  };
  savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_spawn_variant",
    clipNo: variantRow.no,
    field: "spawn",
    beforeValue: `复用 #${sourceRow.no} 开头`,
    afterValue: `${variantRow.startAbsSec.toFixed(2)}–${variantRow.endAbsSec.toFixed(2)}s`,
    reason: "用户点击衍生同开头不同悬念结尾变体",
  });
  return updatedSession;
}

/**
 * 删除单条不满意的成片方案并自动重新编号与校验。
 */
export function deleteSessionClipRow(input: ClipRowActionInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  if (session.rows.length <= 1) {
    throw new Error("至少需要保留 1 条成片，无法全部删除");
  }
  const filtered = session.rows.filter((r) => r.no !== input.clipNo);
  if (filtered.length === session.rows.length) {
    throw new Error(`找不到第 ${input.clipNo} 条成片`);
  }
  const nextRows = filtered.map((r, idx) => ({ ...r, no: idx + 1 }));
  const validation = validateCutPlan(
    nextRows,
    {
      clipCount: nextRows.length,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
    },
    session.inspection.totalDurationSec,
  );
  const updatedSession: CutPlanSessionDto = {
    ...session,
    clipCountTarget: nextRows.length,
    rows: nextRows,
    validation,
  };
  savePlanSession(updatedSession);
  return updatedSession;
}

/**
 * 瞬间抽取单条成片的开头 4.2s 或结尾 4.8s 戛然而止原声音频，供 Step 2 一键试听验收。
 */
export async function previewSessionClipAudio(
  input: PreviewClipAudioInputDto,
): Promise<PreviewClipAudioResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const snippet = await extractAudioSnippetDataUrl({
    episodes: session.inspection.episodes,
    startAbsSec: row.startAbsSec,
    endAbsSec: row.endAbsSec,
    part: input.part,
  });

  return {
    audioDataUrl: snippet.audioDataUrl,
    durationSec: snippet.durationSec,
    label:
      input.part === "open"
        ? `第 ${row.no} 条开头原声 (${snippet.durationSec.toFixed(1)}s)`
        : `第 ${row.no} 条结尾戛然而止 (${snippet.durationSec.toFixed(1)}s)`,
  };
}

/**
 * 一键「换个悬念结尾」：保持当前开头不变，直接挑选下一个最高分、全局未用且静音 ≥0.35s 的全新结尾并刷新缩略图。
 */
export async function swapSessionClipEnding(
  input: ClipRowActionInputDto,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const row = session.rows[rowIdx];

  const anchors = session.anchors;
  const startAnchor =
    (row.startAnchorId ? anchors.find((a) => a.id === row.startAnchorId) : undefined) ??
    anchors.find((a) => Math.abs(a.absStartSec - row.startAbsSec) <= 1.2) ??
    anchors[0];
  if (!startAnchor) throw new Error("缺少起始锚点，无法切换结尾");

  const usedEndIds = new Set(session.rows.map((r) => r.endAnchorId).filter(Boolean));
  const usedEndTexts = new Set(session.rows.map((r) => r.endText));
  const avgOutro =
    session.inspection.outros.length > 0
      ? session.inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) /
        session.inspection.outros.length
      : 0;
  const totalSec = session.inspection.totalDurationSec;
  const footageShort = totalSec + avgOutro < session.minDurationSec;
  const minBody = footageShort
    ? Math.max(8, totalSec * 0.25 - avgOutro)
    : Math.max(15, session.minDurationSec - avgOutro);
  const maxBody = footageShort
    ? Math.max(minBody + 8, totalSec * 0.85 - avgOutro)
    : Math.max(minBody + 15, session.maxDurationSec - avgOutro);

  const pickNextEnd = (lo: number, hi: number) => {
    const candidates = anchors
      .filter((cand) => {
        if (cand.absEndSec <= startAnchor.absStartSec + 5) return false;
        if (cand.id === row.endAnchorId || cand.text === row.endText) return false;
        if (usedEndIds.has(cand.id) || usedEndTexts.has(cand.text)) return false;
        const dur = cand.absEndSec + 0.38 - startAnchor.absStartSec;
        return dur >= lo && dur <= hi;
      })
      .sort((a, b) => {
        const cleanA = a.postSilenceSec >= 0.35 ? 40 : -20;
        const cleanB = b.postSilenceSec >= 0.35 ? 40 : -20;
        const distBonusA = Math.abs(a.absEndSec - row.endAbsSec) >= 6 ? 12 : 0;
        const distBonusB = Math.abs(b.absEndSec - row.endAbsSec) >= 6 ? 12 : 0;
        return b.cliffhangerScore + cleanB + distBonusB - (a.cliffhangerScore + cleanA + distBonusA);
      });
    return candidates[0] ?? null;
  };

  const nextEnd =
    pickNextEnd(minBody, maxBody) ??
    pickNextEnd(Math.max(8, minBody - 25), maxBody + 35);
  if (!nextEnd) {
    throw new Error("当前时长范围内暂无其他未使用的悬念结尾，可使用「前一句 / 后一句」微调");
  }

  const outro = row.outroId
    ? session.inspection.outros.find((o) => o.id === row.outroId) ?? null
    : null;
  const updatedRow = buildRowFromAnchors({
    no: row.no,
    title: row.title,
    origin: "user_edited",
    openTextOverride: row.openText,
    openScore: row.openScore,
    openReason: row.openReason,
    startAnchor,
    endAnchor: nextEnd,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });

  const endSec = Math.max(updatedRow.startAbsSec + 0.25, updatedRow.endAbsSec - 0.85);
  updatedRow.openThumbDataUrl = row.openThumbDataUrl ?? null;
  updatedRow.endThumbDataUrl = await extractFrameThumbDataUrl(session.inspection.episodes, endSec);

  const nextRows = [...session.rows];
  nextRows[rowIdx] = updatedRow;

  const validation = validateCutPlan(
    nextRows,
    {
      clipCount: nextRows.length,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
    },
    session.inspection.totalDurationSec,
  );
  const updatedSession: CutPlanSessionDto = {
    ...session,
    rows: nextRows,
    validation,
  };
  savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_swap_ending",
    clipNo: row.no,
    field: "endAnchor",
    beforeValue: `${row.endAbsSec.toFixed(2)}s (「${row.endText.slice(0, 24)}」)`,
    afterValue: `${updatedRow.endAbsSec.toFixed(2)}s (「${updatedRow.endText.slice(0, 24)}」)`,
    reason: "用户点击「换个结尾」切换为更高分安全静音结尾",
  });
  return updatedSession;
}

/**
 * 为 Step 2 高清放大审片弹窗抽取 540×960 清晰原帧，便于肉眼核对中英烧录字幕与画面冲击力。
 */
export async function previewSessionClipFrame(
  input: PreviewClipFrameInputDto,
): Promise<PreviewClipFrameResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const targetSec =
    input.part === "open"
      ? Math.min(row.endAbsSec, row.startAbsSec + 0.55)
      : Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
  const hd = await extractHdFrameDataUrl(session.inspection.episodes, targetSec);

  return {
    imageDataUrl: hd.imageDataUrl,
    episodeNum: hd.episodeNum,
    localSec: hd.localSec,
    absSec: hd.absSec,
    quote: input.part === "open" ? row.openText : row.endText,
    label:
      input.part === "open"
        ? `第 ${row.no} 条 · 高光开头原帧`
        : `第 ${row.no} 条 · 悬念结尾原帧`,
  };
}

/**
 * 扫描多部原片短剧的总目录，自动识别包含 >=2 集视频文件的短剧子目录与目录内候选模板 PNG。
 */
export function scanSeriesBatchRoot(rootDir: string): SeriesBatchFolderItemDto[] {
  const resolved = path.resolve(rootDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return [];
  }

  const videoRe = /\.(mp4|mov|mkv)$/i;
  const out: SeriesBatchFolderItemDto[] = [];
  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subPath = path.join(resolved, entry.name);
    try {
      const files = fs.readdirSync(subPath, { withFileTypes: true }).filter((f) => f.isFile());
      const videoCount = files.filter((f) => videoRe.test(f.name)).length;
      if (videoCount < 2) continue;
      const png = files.find((f) => /\.png$/i.test(f.name));
      out.push({
        folderPath: subPath,
        dramaTitle: entry.name,
        episodeCount: videoCount,
        detectedTemplatePng: png ? path.join(subPath, png.name) : null,
      });
    } catch {
      // skip unreadable subfolders
    }
  }
  return out.sort((a, b) => a.dramaTitle.localeCompare(b.dramaTitle, "zh-CN", { numeric: true }));
}

/**
 * 为原片短剧切片 Step 2 提供 5 秒真实音画试看（开头前 5s 或结尾后 5s），480p fragmented MP4 秒级返回。
 */
export async function previewSessionClipVideo(input: {
  sessionId: string;
  clipNo: number;
  part: "open" | "end";
}): Promise<PreviewClipVideoResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const winStart =
    input.part === "open"
      ? row.startAbsSec
      : Math.max(row.startAbsSec, row.endAbsSec - 5.0);
  const winEnd =
    input.part === "open"
      ? Math.min(row.endAbsSec, row.startAbsSec + 5.0)
      : row.endAbsSec;

  const slices = expandContinuousRangeToClips(session.inspection.episodes, winStart, winEnd);
  if (slices.length === 0) {
    throw new Error("无法定位该条片段的预览区间");
  }

  const epByNum = new Map(session.inspection.episodes.map((e) => [e.episodeNum, e]));
  const isPortrait = session.inspection.dominantHeight >= session.inspection.dominantWidth;
  const previewW = isPortrait ? 360 : 640;
  const previewH = isPortrait ? 640 : 360;

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  let inIdx = 0;

  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i];
    const ep = epByNum.get(sl.episodeNum);
    const hasAudio = ep ? ep.hasAudio : true;
    const vidIdx = inIdx++;
    inputArgs.push(
      "-ss", Math.max(0, sl.sourceStartSec).toFixed(3),
      "-t", Math.max(0.2, sl.durationSec).toFixed(3),
      "-i", sl.filePath,
    );
    let audIdx = vidIdx;
    if (!hasAudio) {
      audIdx = inIdx++;
      inputArgs.push(
        "-f", "lavfi",
        "-t", Math.max(0.2, sl.durationSec).toFixed(3),
        "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      );
    }

    filterParts.push(
      `[${vidIdx}:v]scale=${previewW}:${previewH}:force_original_aspect_ratio=decrease,pad=${previewW}:${previewH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,setpts=PTS-STARTPTS[v${i}]`,
    );
    const gainDb = clampUserVolumeOffsetDb(row.audioGainDb ?? 0);
    const gainFilter =
      Math.abs(gainDb) >= 0.1
        ? `,volume=${gainDb.toFixed(1)}dB,alimiter=limit=0.89:attack=5:release=50`
        : "";
    filterParts.push(
      `[${audIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${gainFilter},asetpts=PTS-STARTPTS[a${i}]`,
    );
    concatInputs.push(`[v${i}][a${i}]`);
  }

  if (slices.length > 1) {
    filterParts.push(`${concatInputs.join("")}concat=n=${slices.length}:v=1:a=1[vout][aout]`);
  } else {
    filterParts.push(`[v0]copy[vout]`, `[a0]acopy[aout]`);
  }

  const mp4Buf = await runFfmpegBuffer([
    "-v", "error",
    ...inputArgs,
    "-filter_complex", filterParts.join(";"),
    "-map", "[vout]",
    "-map", "[aout]",
    "-c:v", "libx264",
    "-profile:v", "baseline",
    "-level", "3.1",
    "-preset", "ultrafast",
    "-crf", "28",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "96k",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4",
    "pipe:1",
  ]);

  const totalDur = slices.reduce((acc, s) => acc + s.durationSec, 0);
  return {
    videoDataUrl: `data:video/mp4;base64,${mp4Buf.toString("base64")}`,
    durationSec: Math.round(totalDur * 100) / 100,
    label:
      input.part === "open"
        ? `第 ${row.no} 条 · 高光开头 5 秒音画试看`
        : `第 ${row.no} 条 · 悬念收尾 5 秒音画试看`,
    width: previewW,
    height: previewH,
  };
}

/**
 * 一键导出脱敏故障诊断包（自动剥离 API Key），便于真实用户反馈问题 10 秒定位。
 */
export function exportAppDiagnostics(
  targetDir?: string,
  appVersion = "1.1.0",
): ExportDiagnosticsResultDto {
  const env = getEnvironmentStatus(appVersion);
  const settings = getAppSettings();
  logDiagnostic("info", "diagnostics.export", "用户导出脱敏诊断日志包");
  return exportDiagnosticBundle({ targetDir, env, settings });
}

export async function exportSessionToJianyingDraft(
  input: ExportJianyingDraftInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<ExportJianyingDraftResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");

  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const draftName = input.draftName?.trim() || session.draftName;

  onProgress?.({
    stage: "draft",
    percent: 25,
    message: `正在生成 ${session.rows.length} 条多时间线明文剪映草稿…`,
  });

  let hardenedPath = session.overlay?.hardenedPngPath ?? null;
  if (session.templatePngPath && (!hardenedPath || !fs.existsSync(hardenedPath))) {
    const refreshed = await hardenTemplateOverlay({
      templatePngPath: session.templatePngPath,
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
      sampleVideoPath: session.inspection.episodes[0]?.filePath ?? null,
    });
    hardenedPath = refreshed.hardenedPngPath;
  }

  const res = await writeMultiTimelineJianyingDraft({
    draftsRoot,
    draftName,
    canvasWidth: session.inspection.dominantWidth,
    canvasHeight: session.inspection.dominantHeight,
    fps: session.inspection.dominantFps,
    rows: session.rows,
    episodes: session.inspection.episodes,
    outros: session.inspection.outros,
    hardenedOverlaySourcePath: hardenedPath,
    includeSubtitleTrack: Boolean(input.includeSubtitleTrack),
    anchors: session.anchors,
  });

  try {
    recordPublishedFingerprints(
      session.dramaTitle,
      "series",
      session.rows.map((r) => ({
        hookSig: `ep${r.startEpisodeNum}@${Math.round(r.startLocalSec)}:${r.openText.slice(0, 20)}`,
        endSig: `ep${r.endEpisodeNum}@${Math.round(r.endLocalSec)}:${r.endText.slice(0, 20)}`,
      })),
    );
  } catch {
    // non-fatal fingerprint record
  }

  // Never pollute JianYing draftsRoot with a sibling audit folder (keeps JianYing list & E2E clean!)
  let auditBundleDir: string | null = null;
  let auditFiles: string[] = [];
  const wantAudit =
    input.includeAuditBundle !== undefined
      ? input.includeAuditBundle
      : settings.exportAuditBundleByDefault;
  if (wantAudit) {
    try {
      const safeName = draftName.replace(/[<>:"/\\|?*]/g, "_").trim() || session.sessionId;
      const targetAuditDir =
        input.auditOutputDir?.trim() || path.join(resolveDataDir(), "deliverables", safeName);
      const bundleRes = await exportSessionDeliveryBundle({
        session,
        targetDir: targetAuditDir,
        includeContactSheets: true,
      });
      auditBundleDir = bundleRes.bundleDir;
      auditFiles = bundleRes.files;
    } catch (err) {
      logDiagnostic("warn", "export.audit_bundle_failed", "剪映草稿已写出，但审计交付包生成失败", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  onProgress?.({
    stage: "draft",
    percent: 100,
    message: `剪映草稿已写入并完成 ${res.timelineCount} 条轨道自检`,
  });
  return { ...res, auditBundleDir, auditFiles };
}

export async function exportSessionToMp4(
  input: ExportMp4InputDto,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: { signal?: AbortSignal; mediaPool?: AsyncSemaphore; jobId?: string },
): Promise<ExportMp4ResultDto> {
  const signal = runtime?.signal ?? beginCancelableTask();
  const ownedController = !runtime?.signal;
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, signal) : fn();
  const settings = getAppSettings();
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");

  const selectedRows =
    input.clipNumbers && input.clipNumbers.length > 0
      ? session.rows.filter((r) => input.clipNumbers!.includes(r.no))
      : session.rows;

  if (selectedRows.length === 0) {
    throw new Error("没有选中任何要导出的成片");
  }

  let hardenedPath = session.overlay?.hardenedPngPath ?? null;
  if (session.templatePngPath && (!hardenedPath || !fs.existsSync(hardenedPath))) {
    const refreshed = await hardenTemplateOverlay({
      templatePngPath: session.templatePngPath,
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
    });
    hardenedPath = refreshed.hardenedPngPath;
  }

  try {
    const res = await runMedia(() =>
      exportDirectMp4Clips({
        outputDir: input.outputDir,
        dramaTitle: session.dramaTitle,
        canvasWidth: session.inspection.dominantWidth,
        canvasHeight: session.inspection.dominantHeight,
        fps: session.inspection.dominantFps,
        rows: selectedRows,
        episodes: session.inspection.episodes,
        outros: session.inspection.outros,
        hardenedOverlayPath: hardenedPath,
        fileNamingTemplate: input.fileNamingTemplate || settings.fileNamingTemplate,
        signal,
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

    let auditBundleDir: string | null = null;
    let auditFiles: string[] = [];
    const wantAudit =
      input.includeAuditBundle !== undefined
        ? input.includeAuditBundle
        : settings.exportAuditBundleByDefault && !input.clipNumbers?.length;
    if (wantAudit) {
      try {
        const safeName = session.draftName.replace(/[<>:"/\\|?*]/g, "_").trim() || session.sessionId;
        const targetAuditDir = path.join(path.resolve(input.outputDir), `${safeName}-交付审计包`);
        const bundleRes = await exportSessionDeliveryBundle({
          session,
          targetDir: targetAuditDir,
          includeContactSheets: true,
          signal,
        });
        auditBundleDir = bundleRes.bundleDir;
        auditFiles = bundleRes.files;
      } catch {
        // Non-fatal
      }
    }
    return { ...res, auditBundleDir, auditFiles };
  } finally {
    if (ownedController) activeAbortController = null;
  }
}

export async function fetchAiModelList(
  input?: FetchAiModelsInputDto,
): Promise<FetchAiModelsResultDto> {
  const settings = getAppSettings();
  const targetProfile = input?.vendor
    ? settings.vendorProfiles.find((p) => p.vendor === input.vendor)
    : undefined;
  const baseUrl = input?.baseUrl?.trim() || targetProfile?.baseUrl || settings.aiBaseUrl;
  const apiKey = input?.apiKey?.trim() || getRawApiKey(input?.vendor);
  return fetchAvailableAiModels({ baseUrl, apiKey });
}

export async function testAiProviderConnection(): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  visionSupported?: boolean | null;
  capability?: AiCapabilityKind;
}> {
  const settings = getAppSettings();
  const apiKey = getRawApiKey();
  if (!apiKey) {
    return { ok: false, latencyMs: 0, message: "尚未填写 API Key（不填也可使用离线本地排片）" };
  }
  if (!settings.aiBaseUrl || !settings.aiModel) {
    return { ok: false, latencyMs: 0, message: "请填写接口地址与模型名称" };
  }

  const modelInfo = classifyAiModel(settings.aiModel);
  const started = Date.now();
  try {
    const resp = await aiProbeEndpoint({
      url: `${settings.aiBaseUrl.replace(/\/+$/, "")}/chat/completions`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: settings.aiModel,
        max_tokens: 12,
        messages: [{ role: "user", content: "回复OK" }],
      }),
      timeoutMs: 20_000,
      maxRetries: 0,
    });
    const latencyMs = resp.latencyMs;
    if (!resp.ok) {
      return {
        ok: false,
        latencyMs,
        message: `连接失败 (HTTP ${resp.status}): ${resp.bodyText.slice(0, 120)}`,
      };
    }

    // Automatically probe whether this endpoint accepts image/vision frames!
    const probe = await probeModelVisionSupport({
      baseUrl: settings.aiBaseUrl,
      apiKey,
      model: settings.aiModel,
    });
    saveAppSettings({ aiVisionVerified: probe.visionSupported });

    return {
      ok: true,
      latencyMs,
      visionSupported: probe.visionSupported,
      capability: modelInfo.capability,
      message: probe.visionSupported
        ? `连接正常（${latencyMs}ms · ${settings.aiModel}）· 实测支持视觉画面直看（可跳过 OCR）`
        : `连接正常（${latencyMs}ms · ${settings.aiModel}）· 文本模式（将启用两阶段深度剧情思考）`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `请求异常: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
