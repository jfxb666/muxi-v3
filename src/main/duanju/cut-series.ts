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
  type ProgressEventDto,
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
import {
  getAppSettings,
  getRawApiKey,
  loadPlanSession,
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
  computeDramaFingerprint,
  loadCachedAudioIndex,
  loadCachedSubtitles,
  saveCachedAudioIndex,
  saveCachedSubtitles,
} from "./analysis-cache";
import { buildDramaAudioIndex, buildSentenceAnchors } from "./audio-envelope";
import {
  buildRowFromAnchors,
  planWithCloudAi,
  planWithLocalRules,
  planWithVisionVideoAi,
  validateCutPlan,
} from "./cut-planner";
import { writeMultiTimelineJianyingDraft } from "./jianying-direct-writer";
import { exportDirectMp4Clips } from "./mp4-exporter";
import { hardenTemplateOverlay } from "./overlay-hardener";
import { extractDramaSubtitles } from "./subtitle-extractor";
import { createSampleDramaBundle, inspectDramaInputs, locateAtAbsSec } from "./timeline-probe";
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
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
    return true;
  }
  return false;
}

export function getEnvironmentStatus(appVersion = "0.4.0"): EnvironmentStatusDto {
  const ffmpegPath = resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath();
  const settings = getAppSettings();
  const vendor = AI_VENDOR_PRESETS.find((p) => p.id === settings.aiVendor);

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
    aiConfigured: settings.hasApiKey && settings.aiBaseUrl.length > 0 && settings.aiModel.length > 0,
    aiVendorLabel: vendor?.label ?? "自定义接口",
    aiModel: settings.aiModel,
    aiCapability: settings.aiModelCapability,
    aiVisionVerified: settings.aiVisionVerified,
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

export async function generateCutPlanSession(
  input: GeneratePlanInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<CutPlanSessionDto> {
  const signal = beginCancelableTask();
  const settings = getAppSettings();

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

  const apiKey = getRawApiKey();
  const aiConfigured =
    apiKey.length > 0 && settings.aiBaseUrl.length > 0 && settings.aiModel.length > 0;
  const effectiveMode = resolveEffectiveAnalysisMode({
    requestedMode: input.analysisMode,
    legacyUseAi: input.useAiEnhancement,
    aiConfigured,
    aiCapability: settings.aiModelCapability,
    aiVisionVerified: settings.aiVisionVerified,
  });
  const thinkingDepth = input.thinkingDepth ?? settings.defaultThinkingDepth ?? "deep";
  const visionQuality: VisionQualityMode =
    input.visionQuality ?? settings.defaultVisionQuality ?? "director";
  const pacingStrategy: PacingStrategy =
    input.pacingStrategy ?? settings.defaultPacingStrategy ?? "balanced";

  onProgress?.({
    stage: "probe",
    percent: 5,
    message: effectiveOutrosDir ? "正在盘点分集时长、分辨率与片尾…" : "正在盘点分集时长与分辨率…",
  });

  const inspection = await inspectDramaInputs({
    episodesDir: input.episodesDir,
    outrosDir: effectiveOutrosDir,
    signal,
  });
  const dramaFingerprint = computeDramaFingerprint(inspection.episodes);
  logDiagnostic("info", "plan.start", `开始排片：${inspection.dramaTitle}`, {
    episodes: inspection.episodes.length,
    clipCount,
    effectiveMode,
    visionQuality,
    pacingStrategy,
    dramaFingerprint,
  });

  let overlay: OverlayPreviewDto | null = null;
  if (effectiveTemplatePath) {
    onProgress?.({
      stage: "overlay",
      percent: 14,
      message: "正在检测模板灰边并做边缘 10px 透明加固…",
    });
    overlay = await hardenTemplateOverlay({
      templatePngPath: effectiveTemplatePath,
      canvasWidth: inspection.dominantWidth,
      canvasHeight: inspection.dominantHeight,
      sampleVideoPath: inspection.episodes[0]?.filePath ?? null,
      signal,
    });
  }

  // Vision-direct mode skips slow local OCR completely; non-vision modes reuse fingerprint OCR cache!
  let subtitleLines: Awaited<ReturnType<typeof extractDramaSubtitles>>["lines"] = [];
  let subtitleSource: CutPlanSessionDto["subtitleSource"] = "audio_only";
  let subtitlesCacheHit = false;

  if (effectiveMode === "vision_direct") {
    subtitleSource = "vision_direct";
    onProgress?.({
      stage: "audio",
      percent: 24,
      message: "视觉直看模式已跳过本地 OCR，正在读取/扫描 20ms RMS 人声静音锚点…",
    });
  } else {
    const cachedSubs = !input.skipOcr ? loadCachedSubtitles(dramaFingerprint) : null;
    if (cachedSubs) {
      subtitleLines = cachedSubs.lines;
      subtitleSource = cachedSubs.source;
      subtitlesCacheHit = true;
      onProgress?.({
        stage: "ocr",
        percent: 56,
        message: `⚡ 命中本地字幕缓存（${subtitleLines.length} 句），跳过重复 OCR`,
      });
    } else {
      onProgress?.({
        stage: "ocr",
        percent: 22,
        message: "正在离线提取画面烧录字幕…",
      });

      const subRes = await extractDramaSubtitles({
        episodes: inspection.episodes,
        skipOcr: Boolean(input.skipOcr),
        signal,
        onProgress: (pct, detail) => {
          onProgress?.({
            stage: "ocr",
            percent: 22 + Math.round(pct * 0.34),
            message: "正在离线识别画面台词时间轴…",
            detail,
          });
        },
      });
      subtitleLines = subRes.lines;
      subtitleSource = subRes.source;
      if (!input.skipOcr && subtitleLines.length > 0) {
        saveCachedSubtitles(dramaFingerprint, subRes.source, subtitleLines);
      }
    }

    onProgress?.({
      stage: "audio",
      percent: 58,
      message: "正在读取/扫描全剧 20ms RMS 人声包络与句尾静音…",
    });
  }

  const audioBasePct = effectiveMode === "vision_direct" ? 24 : 58;
  const audioSpanPct = effectiveMode === "vision_direct" ? 26 : 22;

  let audioCacheHit = false;
  let audioIndex = loadCachedAudioIndex(dramaFingerprint);
  if (audioIndex && audioIndex.length === inspection.episodes.length) {
    audioCacheHit = true;
    onProgress?.({
      stage: "audio",
      percent: audioBasePct + audioSpanPct,
      message: `⚡ 命中本地人声包络缓存（${audioIndex.length} 集），秒级跳过音频扫描`,
    });
  } else {
    audioIndex = await buildDramaAudioIndex({
      episodes: inspection.episodes,
      signal,
      onProgress: (pct, detail) => {
        onProgress?.({
          stage: "audio",
          percent: audioBasePct + Math.round((pct / 100) * audioSpanPct),
          message: "正在计算人声能量包络与句间停顿…",
          detail,
        });
      },
    });
    saveCachedAudioIndex(dramaFingerprint, audioIndex);
  }

  const anchors = buildSentenceAnchors({
    episodes: inspection.episodes,
    audioIndex,
    subtitles: subtitleLines,
  });

  const plannerConfig = { clipCount, minDurationSec, maxDurationSec, pacingStrategy };
  let plannerUsed: "local_rules" | "cloud_ai" = "local_rules";
  let analysisModeUsed: "vision_direct" | "text_ai" | "local_offline" = "local_offline";
  let aiModelUsed: string | null = null;
  let aiSummary: string | null = null;
  let detectedDramaTitle: string | null = null;
  let reusedDirectorBatches = 0;
  let rows: CutRowDto[];

  if (effectiveMode === "vision_direct" && aiConfigured) {
    onProgress?.({
      stage: "plan",
      percent: 54,
      message:
        visionQuality === "director"
          ? `正在启用导演高清精看（分批分镜 + 断点续跑 + 二次切点画面复核），交由 ${settings.aiModel} 分析…`
          : `正在抽取全剧分镜并交由 ${settings.aiModel} 省流快速看片…`,
    });
    try {
      const visionRes = await planWithVisionVideoAi({
        baseUrl: settings.aiBaseUrl,
        apiKey,
        model: settings.aiModel,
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
          onProgress?.({
            stage: "plan",
            percent: 54 + Math.round((pct / 100) * 38),
            message:
              visionQuality === "director"
                ? "导演高清视觉精看（免 OCR）…"
                : "视觉大模型直看画面选点（免 OCR）…",
            detail,
          });
        },
      });
      rows = visionRes.rows;
      aiSummary = visionRes.aiSummary;
      detectedDramaTitle = visionRes.detectedDramaTitle ?? null;
      reusedDirectorBatches = visionRes.reusedDirectorBatches ?? 0;
      plannerUsed = "cloud_ai";
      analysisModeUsed = "vision_direct";
      aiModelUsed = settings.aiModel;
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      logDiagnostic("warn", "plan.vision_fallback", "视觉直看调用失败，已兜底本地排片", {
        error: err instanceof Error ? err.message : String(err),
      });
      rows = planWithLocalRules({
        episodes: inspection.episodes,
        outros: inspection.outros,
        anchors,
        totalDurationSec: inspection.totalDurationSec,
        config: plannerConfig,
      });
      plannerUsed = "local_rules";
      analysisModeUsed = "local_offline";
      subtitleSource = "audio_only";
      aiSummary = `视觉直看请求失败（${err instanceof Error ? err.message : String(err)}），已自动兜底为本地人声排片`;
    }
  } else if (effectiveMode === "text_ai" && aiConfigured) {
    onProgress?.({
      stage: "plan",
      percent: 82,
      message:
        thinkingDepth === "deep"
          ? `正在启动 ${settings.aiModel} 两阶段导演深度思考与质量评估…`
          : `正在通过 ${settings.aiModel} 快速剧情选点…`,
    });
    try {
      const aiRes = await planWithCloudAi({
        baseUrl: settings.aiBaseUrl,
        apiKey,
        model: settings.aiModel,
        dramaTitle: inspection.dramaTitle,
        episodes: inspection.episodes,
        outros: inspection.outros,
        anchors,
        totalDurationSec: inspection.totalDurationSec,
        config: plannerConfig,
        thinkingDepth,
        signal,
        onProgress: (detail) => {
          onProgress?.({
            stage: "plan",
            percent: 88,
            message: "AI 剧情深度思考与打分…",
            detail,
          });
        },
      });
      rows = aiRes.rows;
      aiSummary = aiRes.aiSummary;
      plannerUsed = "cloud_ai";
      analysisModeUsed = "text_ai";
      aiModelUsed = settings.aiModel;
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      rows = planWithLocalRules({
        episodes: inspection.episodes,
        outros: inspection.outros,
        anchors,
        totalDurationSec: inspection.totalDurationSec,
        config: plannerConfig,
      });
      plannerUsed = "local_rules";
      analysisModeUsed = "local_offline";
      aiSummary = `云端 AI 调用失败（${err instanceof Error ? err.message : String(err)}），已自动兜底为离线本地排片`;
    }
  } else {
    onProgress?.({
      stage: "plan",
      percent: 86,
      message: `正在按“高光开头 + 句尾静音戛然而止”离线求解 ${clipCount} 条排片…`,
    });
    rows = planWithLocalRules({
      episodes: inspection.episodes,
      outros: inspection.outros,
      anchors,
      totalDurationSec: inspection.totalDurationSec,
      config: plannerConfig,
    });
    plannerUsed = "local_rules";
    analysisModeUsed = "local_offline";
  }

  onProgress?.({
    stage: "plan",
    percent: 94,
    message: `正在抽取 ${rows.length} 条成片的开头/结尾画面缩略图…`,
  });
  rows = await populateRowThumbnails(rows, inspection.episodes, signal);

  const effectiveDramaTitle =
    detectedDramaTitle &&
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
    subtitleSource,
    inspection,
    overlay,
    anchors,
    rows,
    validation,
  };

  savePlanSession(session);
  logDiagnostic("info", "plan.done", `排片完成：${effectiveDramaTitle} (${rows.length} 条)`, {
    analysisModeUsed,
    audioCacheHit,
    subtitlesCacheHit,
    reusedDirectorBatches,
    passed: validation.passed,
  });
  onProgress?.({
    stage: "plan",
    percent: 100,
    message: `已完成 ${rows.length} 条成片排片与质量评分校验`,
  });
  activeAbortController = null;
  return session;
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
    startAnchor: startAnc,
    endAnchor: endAnc,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });
  updatedRow.openThumbDataUrl = row.openThumbDataUrl ?? null;
  updatedRow.endThumbDataUrl = row.endThumbDataUrl ?? null;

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
  return updatedSession;
}

export function updateSessionClipRow(input: UpdateClipRowInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const prev = session.rows[rowIdx];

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
 * 一键导出脱敏故障诊断包（自动剥离 API Key），便于真实用户反馈问题 10 秒定位。
 */
export function exportAppDiagnostics(
  targetDir?: string,
  appVersion = "0.4.0",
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
  });

  onProgress?.({
    stage: "draft",
    percent: 100,
    message: `剪映草稿已写入并完成 ${res.timelineCount} 条轨道自检`,
  });
  return res;
}

export async function exportSessionToMp4(
  input: ExportMp4InputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<ExportMp4ResultDto> {
  const signal = beginCancelableTask();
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
    return await exportDirectMp4Clips({
      outputDir: input.outputDir,
      dramaTitle: session.dramaTitle,
      canvasWidth: session.inspection.dominantWidth,
      canvasHeight: session.inspection.dominantHeight,
      fps: session.inspection.dominantFps,
      rows: selectedRows,
      episodes: session.inspection.episodes,
      outros: session.inspection.outros,
      hardenedOverlayPath: hardenedPath,
      signal,
      onProgress: (percent, detail) => {
        onProgress?.({
          stage: "mp4",
          percent,
          message: detail,
        });
      },
    });
  } finally {
    activeAbortController = null;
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
