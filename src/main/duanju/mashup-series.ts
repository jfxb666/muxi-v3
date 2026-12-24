import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AssetBankEntryDto,
  BatchExportCompletedInputDto,
  BatchExportCompletedResultDto,
  CutPlanSessionDto,
  EpisodeItemDto,
  ExportJianyingDraftInputDto,
  ExportJianyingDraftResultDto,
  ExportMp4InputDto,
  ExportMp4ResultDto,
  GenerateMashupPlanInputDto,
  MashupAiQualityMode,
  MashupClipDto,
  MashupDepthMode,
  MashupDurationMode,
  MashupOrientationMode,
  MashupOutroSelectionMode,
  MashupPlanSessionDto,
  MashupSplicePolicy,
  PreviewClipAudioResultDto,
  PreviewClipVideoResultDto,
  ProgressEventDto,
  RerunMashupAiInputDto,
  RunLedgerDto,
  RunLedgerSummaryDto,
} from "../../shared/duanju-ipc";
import { probeMedia, runFfmpegBuffer } from "../media/ffmpeg";
import {
  getAppSettings,
  listAssetBankEntries,
  listPublishedFingerprints,
  loadMashupSession,
  loadPlanSession,
  recordPublishedFingerprints,
  resolveDataDir,
  saveAssetBankEntries,
  saveMashupSession,
} from "../storage/app-store";
import { logDiagnostic, redactSensitiveText } from "../storage/diagnostic-log";
import {
  exportSessionToJianyingDraft,
  exportSessionToMp4,
} from "./cut-series";
import { writeMashupMultiTimelineJianyingDraft } from "./jianying-direct-writer";
import { type AsyncSemaphore, sharedJobManager } from "./job-manager";
import { computeDramaFingerprint, loadCachedSubtitles } from "./analysis-cache";
import { analyzeMashupSourcesDeep } from "./mashup-analyzer";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeOriginalityScore,
  computeWallClockDurationSec,
  planMashupClips,
  validateMashupPlan,
} from "./mashup-planner";
import { clampUserVolumeOffsetDb, rebalanceClipSegmentGains } from "./mashup-policy";
import {
  exportMashupMp4Clips,
  renderMashupTransitionPreviewMp4,
} from "./mashup-renderer";
import { extractAudioSnippetDataUrl, extractFrameThumbDataUrl } from "./vision-storyboard";
import { writeZipArchive } from "./zip-writer";

/**
 * 多源爆款混剪单一深模块门面（mashupSeries）：
 * 串联素材体检/去重/去黑边/跨源对齐 -> 三档深度策略规划与 04 PCM 闸门 ->
 * 运行日志 RunLedger 落盘 -> 剪映多时间线草稿 / MP4 双出口 + 交付审计包。
 */

export interface MashupRuntimeOptions {
  jobId?: string;
  signal?: AbortSignal;
  aiPool?: AsyncSemaphore;
  mediaPool?: AsyncSemaphore;
}

function getMashupRunLogPaths(sessionId: string): { jsonPath: string; mdPath: string } {
  const dir = path.join(resolveDataDir(), "run-logs");
  fs.mkdirSync(dir, { recursive: true });
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return {
    jsonPath: path.join(dir, `${safeId}.json`),
    mdPath: path.join(dir, `${safeId}.md`),
  };
}

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function buildMashupRunLedger(
  session: MashupPlanSessionDto,
  jobId: string,
  startedMs: number,
  stages: RunLedgerDto["stages"],
  diffs: RunLedgerDto["diffs"],
  warnings: string[],
): { ledger: RunLedgerDto; summary: RunLedgerSummaryDto } {
  const totalElapsedMs = Math.max(1, Date.now() - startedMs);
  const lines: string[] = [];
  lines.push(`# ${session.draftName} · 多源爆款混剪完整运行日志`);
  lines.push("");
  lines.push(
    `> 生成时间：${new Date().toISOString()}；会话 \`${session.sessionId}\`；任务 \`${jobId}\`；总耗时 **${(totalElapsedMs / 1000).toFixed(1)}s**`,
  );
  lines.push(`> 源目录：\`${session.sourcesDir}\`（${session.sources.length} 条原片，模式 \`${session.depthMode}\`，画幅策略 \`${session.orientationMode}\`）`);
  lines.push("");
  lines.push("## 一、结果总览");
  lines.push("");
  lines.push("| 项目 | 数值/结论 |");
  lines.push("|---|---|");
  lines.push(`| 剧名 / 混剪模式 | 《${session.dramaTitle}》 · 模式 \`${session.depthMode}\` · 导演档位 \`${session.aiQualityMode ?? "director_deep"}\` · 画幅 \`${session.orientationMode}\` |`);
  lines.push(`| 时长红线约束 | 模式 \`${session.durationMode ?? "strict_range"}\` · 下限 **≥${fmtMmSs(session.minDurationSec)}** · 目标上限 **${fmtMmSs(session.maxDurationSec)}**（允许顺延 +${session.softMaxOverrunSec ?? 20}s）· 违规 **${session.validation.durationViolations ?? 0}** 条 |`);
  lines.push(`| 成片产出 | **${session.clips.length} 条**（唯一组合 ${session.validation.uniqueCombos}/${session.clips.length} · 唯一结尾 ${session.validation.uniqueEndings ?? session.clips.length}/${session.clips.length}），内容导演均分 **${session.validation.avgDirectorQualityScore ?? 0}** · 原创度均分 **${session.validation.avgOriginalityScore}** |`);
  lines.push(`| 自动体检治理 | 剔除重复/低清副本 **${session.validation.duplicateSourcesSkipped}** 条 · 矫正黑边 **${session.validation.blackBarSourcesFixed}** 条 · 剥离同行片尾 **${session.validation.ctaStrippedCount}** 条 |`);
  lines.push(`| 音频与响度 | 04 原片 PCM 复核通过 **${session.validation.audioPassCount}/${session.clips.length}** · EBU R128 统一规范 **-13.0 LUFS / -1.0 dBTP** |`);
  lines.push(`| 规划器 | \`${session.plannerUsed}\`${session.aiModelUsed ? ` · 模型 \`${session.aiModelUsed}\`` : ""}${session.aiDegradedReason ? ` · ⚠ ${session.aiDegradedReason}` : ""} |`);
  lines.push("");

  if (session.directorReport) {
    lines.push("## 一·补、AI 导演全剧剧情拆解");
    lines.push("");
    lines.push(`- **核心卖点**：${session.directorReport.logline}`);
    if (session.directorReport.mainPlot) lines.push(`- **完整主线**：${session.directorReport.mainPlot}`);
    if (session.directorReport.characterConflicts.length > 0) {
      lines.push(`- **人物冲突**：${session.directorReport.characterConflicts.join("；")}`);
    }
    if (session.directorReport.storyEntryGroups.length > 0) {
      lines.push(
        `- **正片多入口分组**：${session.directorReport.storyEntryGroups.map((g) => `${g.label}(${g.sourceIds.join(",")})`).join(" | ")}`,
      );
    }
    lines.push("");
  }

  lines.push("## 二、源素材结构体检明细");
  lines.push("");
  lines.push("| 源 ID | 文件名 | 分辨率 | 画质 | 状态 | 前贴区间 | 剥离同行片尾 | 实测响度 |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const s of session.sources) {
    const st = s.isDuplicateOfId
      ? `⏭ 重复源 (=${s.isDuplicateOfId})`
      : s.activeCrop
      ? `✂ 去黑边 (${s.activeCrop.w}×${s.activeCrop.h})`
      : "✅ 正常";
    lines.push(
      `| ${s.id} | ${s.fileName.slice(0, 32)} | ${s.width}×${s.height} (${s.effectiveOrientation}) | ${s.qualityScore} (${s.qualityTier}) | ${st} | ${
        s.hasDistinctHook ? `0.0–${s.hookEndSec.toFixed(1)}s` : "无独立前贴"
      } | ${s.ctaDetected ? `-${(s.durationSec - s.ctaTrimStartSec).toFixed(1)}s` : "无"} | ${
        s.loudnessLufs !== null ? `${s.loudnessLufs} LUFS` : "-"
      } |`,
    );
  }
  lines.push("");

  lines.push("## 三、分阶段执行耗时");
  lines.push("");
  lines.push("| 阶段 | 状态 | 耗时 | 摘要 |");
  lines.push("|---|---|---|---|");
  for (const st of stages) {
    const icon = st.status === "done" ? "✅ 完成" : st.status === "skipped_cache" ? "⚡ 命中缓存" : "⚠ 降级";
    lines.push(`| ${st.stage} | ${icon} | ${(st.elapsedMs / 1000).toFixed(2)}s | ${st.summary} |`);
  }
  lines.push("");

  lines.push("## 四、每条混剪成片结构、去重配方与选点依据");
  lines.push("");
  for (const c of session.clips) {
    lines.push(`### 第 ${String(c.no).padStart(2, "0")} 条 · ${c.title}（${c.targetWidth}×${c.targetHeight} · ${fmtMmSs(c.totalDurationSec)} · 导演分 ${c.directorQuality?.totalScore ?? "-"} · 原创度 ${c.originality.totalScore} · 来源 \`${c.origin ?? "ai_director"}\`）`);
    lines.push("");
    const segStr = c.segments
      .map((s) => `[${s.role}] ${s.fileName.slice(0, 22)} (${s.trimStartSec.toFixed(1)}–${s.trimEndSec.toFixed(1)}s, gain ${s.gainDb >= 0 ? "+" : ""}${s.gainDb}dB)`)
      .join(" → ");
    lines.push(`- **拼接链路**：${segStr}`);
    lines.push(`- **前贴钩子**：${c.hookText || "-"}`);
    lines.push(`- **悬念收尾**：${c.endText || "-"}`);
    lines.push(
      `- **安全去重配方**：变速 \`${c.dedupRecipe.speedRatio.toFixed(3)}x\` · 字幕安全缩放 \`${Math.round(c.dedupRecipe.zoomRatio * 100)}%\` · 色域微调 (B=${c.dedupRecipe.eqBrightness}, C=${c.dedupRecipe.eqContrast}, S=${c.dedupRecipe.eqSaturation}) · 水平镜像 \`false\``,
    );
    if (c.whyThisCombo) lines.push(`- **组合依据**：${c.whyThisCombo}`);
    if (c.criticNote) lines.push(`- **Critic 质检**：${c.criticNote}`);
    for (const rej of c.rejectedComboNotes ?? []) {
      lines.push(`  - 淘汰对比：${rej.label} —— ${rej.whyWeaker}`);
    }
    lines.push(`- **音频复核**：${c.audioCheckOk ? "✓" : "⚠"} ${c.audioNote}`);
    lines.push("");
  }

  const markdownReport = redactSensitiveText(lines.join("\n"));
  const ledger: RunLedgerDto = {
    sessionId: session.sessionId,
    jobId,
    dramaTitle: session.dramaTitle,
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date().toISOString(),
    totalElapsedMs,
    stages,
    coverageAudit: {
      totalEpisodes: session.sources.length,
      aiReadEpisodes: session.plannerUsed === "cloud_ai" ? session.sources.length : 0,
      totalAnchors: session.splicePoints.length,
      cjkNoiseFilteredCount: 0,
      fallbackRowNumbers: [],
      audioGateRounds: 1,
      audioGateViolationsLeft: session.clips.filter((c) => !c.audioCheckOk).length,
      subtitleEngine: "mashup-align",
    },
    diffs,
    warnings: warnings.map((w) => redactSensitiveText(w)),
    markdownReport,
  };

  const paths = getMashupRunLogPaths(session.sessionId);
  fs.writeFileSync(paths.jsonPath, redactSensitiveText(JSON.stringify(ledger, null, 2)), "utf8");
  fs.writeFileSync(paths.mdPath, markdownReport, "utf8");

  const summary: RunLedgerSummaryDto = {
    totalElapsedMs,
    aiReadEpisodes: ledger.coverageAudit.aiReadEpisodes,
    totalEpisodes: session.sources.length,
    diffCount: diffs.length,
    fallbackRows: [],
    audioGateRounds: 1,
    audioGateViolationsLeft: ledger.coverageAudit.audioGateViolationsLeft,
  };
  return { ledger, summary };
}

async function populateMashupClipThumbnails(
  clips: MashupClipDto[],
  signal?: AbortSignal,
): Promise<MashupClipDto[]> {
  const out = clips.map((c) => ({ ...c }));
  for (const clip of out) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const first = clip.segments[0];
    const body = clip.segments.find((s) => s.role === "body") ?? first;
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro") ?? body;

    const toFakeEp = (s: MashupClipDto["segments"][number]): EpisodeItemDto => ({
      episodeNum: 1,
      fileName: s.fileName,
      filePath: s.filePath,
      durationSec: Math.max(s.trimEndSec + 1, 10),
      absStartSec: 0,
      width: s.sourceWidth,
      height: s.sourceHeight,
      fps: 30,
      hasAudio: true,
    });

    const [openThumb, spliceThumb, endThumb] = await Promise.all([
      first
        ? extractFrameThumbDataUrl([toFakeEp(first)], first.trimStartSec + Math.min(0.8, first.durationSec * 0.3), signal).catch(() => null)
        : Promise.resolve(null),
      body
        ? extractFrameThumbDataUrl([toFakeEp(body)], body.trimStartSec + Math.min(1.0, body.durationSec * 0.1), signal).catch(() => null)
        : Promise.resolve(null),
      lastBody
        ? extractFrameThumbDataUrl([toFakeEp(lastBody)], Math.max(lastBody.trimStartSec, lastBody.trimEndSec - 1.2), signal).catch(() => null)
        : Promise.resolve(null),
    ]);
    clip.openThumbDataUrl = openThumb;
    clip.spliceThumbDataUrl = spliceThumb;
    clip.endThumbDataUrl = endThumb;
  }
  return out;
}

export async function generateMashupPlanSession(
  input: GenerateMashupPlanInputDto,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: MashupRuntimeOptions,
): Promise<MashupPlanSessionDto> {
  const startedMs = Date.now();
  const jobId = runtime?.jobId ?? input.jobId ?? `mjob_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const signal = runtime?.signal;
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, signal) : fn();
  const runAi = <T>(fn: () => Promise<T>) =>
    runtime?.aiPool ? runtime.aiPool.run(fn, signal) : fn();
  const emit = (evt: ProgressEventDto) =>
    onProgress?.(runtime?.jobId ? { ...evt, jobId: runtime.jobId } : evt);

  const settings = getAppSettings();
  sharedJobManager.setLimits(settings.maxConcurrentAiJobs, settings.maxConcurrentMediaJobs);

  const depthMode: MashupDepthMode = input.depthMode ?? settings.mashupDefaultDepth ?? "deep_remix";
  const orientationMode: MashupOrientationMode =
    input.orientationMode ?? settings.mashupDefaultOrientation ?? "auto_group";
  const durationMode: MashupDurationMode = input.durationMode ?? "strict_range";
  const aiQualityMode: MashupAiQualityMode =
    input.useAiRanking === false ? "fast_rules" : input.aiQualityMode ?? "director_deep";
  const splicePolicy: MashupSplicePolicy = input.splicePolicy ?? "smart_compatible";
  const clipCount = input.clipCount ?? 12;
  const minDurationSec = input.minDurationSec ?? 120;
  const maxDurationSec = Math.max(minDurationSec + 30, input.maxDurationSec ?? 240);
  const softMaxOverrunSec = input.softMaxOverrunSec ?? 20;
  const hasAnyOutroPath = Boolean(
    input.outrosDir?.trim() || input.portraitOutrosDir?.trim() || input.landscapeOutrosDir?.trim(),
  );
  const enableOutro = input.enableOutro !== undefined ? input.enableOutro : hasAnyOutroPath;
  const outroSelectionMode: MashupOutroSelectionMode = input.outroSelectionMode ?? "auto";
  const effectiveOutrosDir = enableOutro && input.outrosDir?.trim() ? input.outrosDir.trim() : null;
  const effectivePortraitOutrosDir =
    enableOutro && input.portraitOutrosDir?.trim() ? input.portraitOutrosDir.trim() : null;
  const effectiveLandscapeOutrosDir =
    enableOutro && input.landscapeOutrosDir?.trim() ? input.landscapeOutrosDir.trim() : null;

  const stages: RunLedgerDto["stages"] = [];
  const tAnalyze = Date.now();
  const analysis = await runMedia(() =>
    analyzeMashupSourcesDeep({
      sourcesDir: input.sourcesDir,
      outrosDir: effectiveOutrosDir,
      portraitOutrosDir: effectivePortraitOutrosDir,
      landscapeOutrosDir: effectiveLandscapeOutrosDir,
      enableOutro,
      skipWhisper: Boolean(input.skipWhisper),
      signal,
      onProgress: (percent, message, detail) => {
        emit({ stage: percent < 30 ? "probe" : percent < 70 ? "ocr" : "audio", percent: Math.round(percent * 0.70), message, detail });
      },
    }),
  );
  stages.push({
    stage: "probe",
    status: analysis.cacheHits.audio && analysis.cacheHits.subtitles ? "skipped_cache" : "done",
    elapsedMs: Date.now() - tAnalyze,
    summary: `双轨体检 ${analysis.sources.length} 条原片（内容去重 ${analysis.inspection.duplicateCount} / 黑边 ${analysis.inspection.blackBarCount} / 兼容对齐点 ${analysis.splicePoints.filter((s) => s.compatible).length}/${analysis.splicePoints.length}）`,
  });

  const bankEntries = listAssetBankEntries();
  const extraHooks = input.extraHookAssetIds?.length
    ? bankEntries.filter((e) => e.kind === "hook" && input.extraHookAssetIds!.includes(e.id))
    : [];

  const effectiveDramaTitle = input.customDramaTitle?.trim() || analysis.inspection.dramaTitle;
  const avoidPublishedFingerprints = listPublishedFingerprints(effectiveDramaTitle).filter(
    (fp) => fp.workflowKind === "mashup",
  );

  const tPlan = Date.now();
  emit({ stage: "plan", percent: 74, message: "AI 首席编剧与导演正在精读全源剧情、严控时长并终审…" });
  const planned = await runAi(() =>
    planMashupClips({
      dramaTitle: effectiveDramaTitle,
      sources: analysis.sources,
      splicePoints: analysis.splicePoints,
      outros: analysis.inspection.outros,
      extraHooks,
      audioIndex: analysis.audioIndex,
      subtitlesBySourceId: analysis.subtitlesBySourceId,
      clipCount,
      minDurationSec,
      maxDurationSec,
      softMaxOverrunSec,
      durationMode,
      targetDurationSec: input.targetDurationSec,
      durationToleranceSec: input.durationToleranceSec,
      depthMode,
      orientationMode,
      outroSelectionMode,
      aiQualityMode,
      splicePolicy,
      useAiRanking: input.useAiRanking !== false,
      enableTransitionWhoosh: input.enableTransitionWhoosh ?? depthMode !== "hook_swap",
      avoidPublishedFingerprints,
      onProgress: (pct, message, detail) => {
        emit({ stage: "plan", percent: pct, message, detail });
      },
      signal,
    }),
  );
  stages.push({
    stage: "dp_pair",
    status: planned.aiDegradedReason ? "fallback" : "done",
    elapsedMs: Date.now() - tPlan,
    summary: `生成 ${planned.clips.length} 条混剪（规划器 ${planned.plannerUsed}，唯一尾 ${planned.validation.uniqueEndings ?? planned.clips.length}/${planned.clips.length}，导演均分 ${planned.validation.avgDirectorQualityScore ?? 0}，原创度 ${planned.validation.avgOriginalityScore}，04 闸门 ${planned.audioGateRounds} 轮修正 ${planned.diffs.length} 处）`,
  });

  const tThumbs = Date.now();
  emit({ stage: "plan", percent: 94, message: `正在抽取 ${planned.clips.length} 条混剪成片的开头/拼接点/结尾缩略图…` });
  const clipsWithThumbs = await runMedia(() => populateMashupClipThumbnails(planned.clips, signal));
  stages.push({
    stage: "thumbs",
    status: "done",
    elapsedMs: Date.now() - tThumbs,
    summary: `已抽取 ${clipsWithThumbs.length * 3} 张节点缩略图`,
  });

  const isGenericTitle = /^(混剪剧目_|未命名混剪)/.test(effectiveDramaTitle);
  const finalDramaTitle =
    !input.customDramaTitle?.trim() && isGenericTitle && planned.detectedDramaTitle
      ? planned.detectedDramaTitle.slice(0, 24)
      : effectiveDramaTitle;

  const dateTag = new Date().toISOString().slice(5, 10).replace("-", "");
  const draftName =
    input.draftName?.trim() || `${finalDramaTitle}-${dateTag}-混剪${clipsWithThumbs.length}条`;

  const session: MashupPlanSessionDto = {
    sessionId: `msh_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
    workflowKind: "mashup",
    createdAt: new Date().toISOString(),
    dramaTitle: finalDramaTitle,
    sourcesDir: analysis.inspection.sourcesDir,
    outrosDir: analysis.inspection.outrosDir,
    portraitOutrosDir: effectivePortraitOutrosDir,
    landscapeOutrosDir: effectiveLandscapeOutrosDir,
    enableOutro,
    outroSelectionMode,
    draftName,
    depthMode,
    orientationMode,
    durationMode,
    targetDurationSec: input.targetDurationSec,
    durationToleranceSec: input.durationToleranceSec,
    softMaxOverrunSec,
    aiQualityMode,
    splicePolicy,
    targetClipCount: clipCount,
    minDurationSec,
    maxDurationSec,
    plannerUsed: planned.plannerUsed,
    aiModelUsed: planned.aiModelUsed,
    aiSummary: planned.aiSummary,
    aiDegradedReason: planned.aiDegradedReason,
    directorReport: planned.directorReport,
    sources: analysis.sources,
    splicePoints: analysis.splicePoints,
    outros: analysis.inspection.outros,
    clips: clipsWithThumbs,
    orientationGroups: planned.orientationGroups,
    avoidedPublishedCount: planned.avoidedPublishedCount,
    validation: planned.validation,
  };

  const { summary } = buildMashupRunLedger(session, jobId, startedMs, stages, planned.diffs, planned.warnings);
  session.runLedgerSummary = summary;
  saveMashupSession(session);
  logDiagnostic("info", "mashup.plan.done", `混剪规划完成：${effectiveDramaTitle} (${clipsWithThumbs.length} 条)`, {
    sessionId: session.sessionId,
    depthMode,
    orientationMode,
    avgOriginality: planned.validation.avgOriginalityScore,
  });

  emit({ stage: "plan", percent: 100, message: `已完成 ${clipsWithThumbs.length} 条混剪规划与 04 音频复核` });
  return session;
}

/**
 * 免重扫原片一键重新调用 AI 导演审核（直接复用本地双轨字幕与音频缓存，几秒内切换模型重审！）
 */
export async function rerunMashupAiReview(
  input: RerunMashupAiInputDto,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: MashupRuntimeOptions,
): Promise<MashupPlanSessionDto> {
  const existing = loadMashupSession(input.sessionId);
  if (!existing) {
    throw new Error("找不到要重新审核的混剪会话");
  }
  const startedMs = Date.now();
  const jobId = runtime?.jobId ?? `mrerun_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const signal = runtime?.signal;
  const emit = (evt: ProgressEventDto) =>
    onProgress?.(runtime?.jobId ? { ...evt, jobId: runtime.jobId } : evt);

  const aiQualityMode: MashupAiQualityMode =
    input.aiQualityMode ??
    (existing.aiQualityMode && existing.aiQualityMode !== "fast_rules"
      ? existing.aiQualityMode
      : "director_deep");
  const splicePolicy: MashupSplicePolicy = input.splicePolicy ?? existing.splicePolicy ?? "smart_compatible";
  const minDurationSec = input.minDurationSec ?? existing.minDurationSec;
  const maxDurationSec = Math.max(minDurationSec + 15, input.maxDurationSec ?? existing.maxDurationSec);
  const softMaxOverrunSec = input.softMaxOverrunSec ?? existing.softMaxOverrunSec ?? 20;
  const enableOutro = existing.enableOutro ?? existing.outros.length > 0;
  const outroSelectionMode: MashupOutroSelectionMode = existing.outroSelectionMode ?? "auto";

  const stages: RunLedgerDto["stages"] = [];
  const tCache = Date.now();
  emit({ stage: "ocr", percent: 20, message: "正在读取本地双轨字幕与音频缓存（无需重跑识别）…" });
  const analysis = await analyzeMashupSourcesDeep({
    sourcesDir: existing.sourcesDir,
    outrosDir: enableOutro ? existing.outrosDir : null,
    portraitOutrosDir: enableOutro ? existing.portraitOutrosDir : null,
    landscapeOutrosDir: enableOutro ? existing.landscapeOutrosDir : null,
    enableOutro,
    signal,
    onProgress: (percent, message, detail) => {
      emit({ stage: "audio", percent: 20 + Math.round(percent * 0.25), message, detail });
    },
  });
  stages.push({
    stage: "probe",
    status: analysis.cacheHits.audio && analysis.cacheHits.subtitles ? "skipped_cache" : "done",
    elapsedMs: Date.now() - tCache,
    summary: `复用原片缓存 ${analysis.sources.length} 源（音频缓存=${analysis.cacheHits.audio ? "命中" : "重建"}，字幕缓存=${analysis.cacheHits.subtitles ? "命中" : "重建"}）`,
  });

  const lockedSet = new Set(input.lockedClipNos ?? []);
  const lockedClips =
    lockedSet.size > 0
      ? existing.clips.filter((c) => lockedSet.has(c.no)).map((c) => ({ ...c, locked: true }))
      : [];
  const avoidPublishedFingerprints = listPublishedFingerprints(existing.dramaTitle).filter(
    (fp) => fp.workflowKind === "mashup",
  );

  const tPlan = Date.now();
  emit({
    stage: "plan",
    percent: 50,
    message:
      lockedClips.length > 0
        ? `已锁定保留 ${lockedClips.length} 条，正在为其余 ${Math.max(0, existing.targetClipCount - lockedClips.length)} 条重新执行 AI 导演编排…`
        : "正在使用当前 AI 模型重新执行首席编剧、严控时长求解与 Critic 终审…",
  });
  const planned = await planMashupClips({
    dramaTitle: existing.dramaTitle,
    sources: analysis.sources,
    splicePoints: analysis.splicePoints,
    outros: analysis.inspection.outros,
    audioIndex: analysis.audioIndex,
    subtitlesBySourceId: analysis.subtitlesBySourceId,
    clipCount: existing.targetClipCount,
    minDurationSec,
    maxDurationSec,
    softMaxOverrunSec,
    durationMode: existing.durationMode ?? "strict_range",
    targetDurationSec: existing.targetDurationSec,
    durationToleranceSec: existing.durationToleranceSec,
    depthMode: existing.depthMode,
    orientationMode: existing.orientationMode,
    outroSelectionMode,
    aiQualityMode,
    splicePolicy,
    useAiRanking: aiQualityMode !== "fast_rules",
    enableTransitionWhoosh: existing.clips[0]?.dedupRecipe.addTransitionWhoosh ?? existing.depthMode !== "hook_swap",
    avoidPublishedFingerprints,
    lockedClips,
    onProgress: (pct, message, detail) => {
      emit({ stage: "plan", percent: Math.max(50, Math.min(92, pct)), message, detail });
    },
    signal,
  });
  stages.push({
    stage: "dp_pair",
    status: planned.aiDegradedReason ? "fallback" : "done",
    elapsedMs: Date.now() - tPlan,
    summary: `重新 AI 审核产出 ${planned.clips.length} 条（锁定保留 ${lockedClips.length} 条，规划器 ${planned.plannerUsed}，导演均分 ${planned.validation.avgDirectorQualityScore ?? 0}，原创度 ${planned.validation.avgOriginalityScore}）`,
  });

  const tThumbs = Date.now();
  const needThumbClips = planned.clips.filter((c) => !c.locked || !c.openThumbDataUrl);
  emit({ stage: "plan", percent: 94, message: `正在刷新 ${needThumbClips.length} 条成片节点缩略图…` });
  const refreshedThumbs =
    needThumbClips.length > 0 ? await populateMashupClipThumbnails(needThumbClips, signal) : [];
  const thumbByNo = new Map(refreshedThumbs.map((c) => [c.no, c]));
  const clipsWithThumbs = planned.clips.map((c) => thumbByNo.get(c.no) ?? c);
  stages.push({
    stage: "thumbs",
    status: "done",
    elapsedMs: Date.now() - tThumbs,
    summary: `已刷新 ${refreshedThumbs.length * 3} 张节点缩略图`,
  });

  const updated: MashupPlanSessionDto = {
    ...existing,
    minDurationSec,
    maxDurationSec,
    softMaxOverrunSec,
    aiQualityMode,
    splicePolicy,
    enableOutro,
    outroSelectionMode,
    plannerUsed: planned.plannerUsed,
    aiModelUsed: planned.aiModelUsed,
    aiSummary: planned.aiSummary,
    aiDegradedReason: planned.aiDegradedReason,
    directorReport: planned.directorReport,
    sources: analysis.sources,
    splicePoints: analysis.splicePoints,
    outros: analysis.inspection.outros,
    clips: clipsWithThumbs,
    orientationGroups: planned.orientationGroups,
    avoidedPublishedCount: planned.avoidedPublishedCount,
    validation: planned.validation,
  };

  const { summary } = buildMashupRunLedger(updated, jobId, startedMs, stages, planned.diffs, planned.warnings);
  updated.runLedgerSummary = summary;
  saveMashupSession(updated);
  logDiagnostic("info", "mashup.rerun_ai.done", `重新 AI 审核完成：${updated.dramaTitle} (${updated.plannerUsed})`, {
    sessionId: updated.sessionId,
    aiModelUsed: updated.aiModelUsed,
    aiDegradedReason: updated.aiDegradedReason,
  });
  emit({ stage: "plan", percent: 100, message: updated.aiDegradedReason ? "重新审核完成（已记录降级原因）" : "云端 AI 导演重新审核完成！" });
  return updated;
}

export function updateMashupSourceBoundary(input: {
  sessionId: string;
  sourceId: string;
  hookEndSec?: number;
  ctaTrimStartSec?: number;
}): MashupPlanSessionDto {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const src = session.sources.find((s) => s.id === input.sourceId);
  if (!src) throw new Error(`找不到源素材 ${input.sourceId}`);

  if (input.hookEndSec !== undefined) {
    const clamped = Math.round(Math.max(0, Math.min(src.durationSec - 15, input.hookEndSec)) * 100) / 100;
    src.hookEndSec = clamped;
    src.hasDistinctHook = clamped >= 1.5;
    src.bodyStartSec = clamped;
  }
  if (input.ctaTrimStartSec !== undefined) {
    const clamped = Math.round(Math.max(src.bodyStartSec + 10, Math.min(src.durationSec, input.ctaTrimStartSec)) * 100) / 100;
    src.ctaTrimStartSec = clamped;
    src.bodyEndSec = clamped;
    src.ctaDetected = clamped < src.durationSec - 0.5;
  }
  src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec - src.bodyStartSec) * 100) / 100;

  // Update affected clip segments
  for (const clip of session.clips) {
    for (const seg of clip.segments) {
      if (seg.sourceId !== src.id) continue;
      if (seg.role === "hook" && seg.trimStartSec === 0 && src.hookEndSec >= 1.5) {
        seg.trimEndSec = src.hookEndSec;
        seg.durationSec = Math.round(Math.max(0.5, seg.trimEndSec - seg.trimStartSec) * 100) / 100;
        clip.hookDurationSec = seg.durationSec;
      } else if (seg.role === "body") {
        seg.trimStartSec = Math.max(src.bodyStartSec, Math.min(seg.trimStartSec, src.bodyEndSec - 5));
        seg.trimEndSec = Math.min(src.bodyEndSec, seg.trimEndSec);
        seg.durationSec = Math.round(Math.max(1, seg.trimEndSec - seg.trimStartSec) * 100) / 100;
      }
    }
    clip.totalDurationSec =
      Math.round(
        clip.segments.reduce(
          (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / clip.dedupRecipe.speedRatio),
          0,
        ) * 100,
      ) / 100;
  }

  session.validation = validateMashupPlan(session.clips, session.sources);
  saveMashupSession(session);
  return session;
}

export async function updateMashupClip(input: {
  sessionId: string;
  clipNo: number;
  title?: string;
  hookSourceId?: string;
  bodySourceId?: string;
  customEndSourceId?: string;
  customEndSec?: number;
  outroId?: string | null;
  depthMode?: MashupDepthMode;
  userVolumeGainDb?: number;
  hookTrimDeltaSec?: number;
  mineHookFromBody?: boolean;
  enableSmartFrameDrop?: boolean;
  enableFlashTransition?: boolean;
  enableHookTitleBanner?: boolean;
  hookTitleText?: string;
  hookTitleStyle?: "viral_yellow" | "alert_red" | "news_white" | "cinema_gold";
  bgmFilePath?: string | null;
  bgmVolumeDb?: number;
  voiceoverFilePath?: string | null;
  voiceoverText?: string;
  voiceoverVolumeDb?: number;
  deleteClip?: boolean;
}): Promise<MashupPlanSessionDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");

  const durBounds = {
    minDurationSec: session.minDurationSec,
    maxDurationSec: session.maxDurationSec,
    softMaxOverrunSec: session.softMaxOverrunSec ?? 20,
  };

  if (input.deleteClip) {
    session.clips = session.clips
      .filter((c) => c.no !== input.clipNo)
      .map((c, idx) => ({ ...c, no: idx + 1 }));
    session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
    saveMashupSession(session);
    return session;
  }

  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

  if (input.title !== undefined && input.title.trim()) {
    clip.title = input.title.trim();
  }
  if (input.hookSourceId) {
    const newHook = session.sources.find((s) => s.id === input.hookSourceId);
    if (newHook) {
      const hEnd = newHook.hasDistinctHook && newHook.hookEndSec >= 1.5 ? newHook.hookEndSec : Math.min(8, newHook.durationSec * 0.15);
      clip.hookSourceId = newHook.id;
      clip.hookText = newHook.hookText || newHook.fileName;
      clip.hookDurationSec = Math.round(hEnd * 100) / 100;
      clip.segments[0] = {
        role: "hook",
        sourceId: newHook.id,
        filePath: newHook.filePath,
        fileName: newHook.fileName,
        trimStartSec: 0,
        trimEndSec: clip.hookDurationSec,
        durationSec: clip.hookDurationSec,
        crop: newHook.activeCrop,
        sourceWidth: newHook.width,
        sourceHeight: newHook.height,
        gainDb: computeGainDbForSource(newHook.loudnessLufs),
      };
      clip.origin = "user_edited";
    }
  }
  if (input.bodySourceId) {
    const newBody = session.sources.find((s) => s.id === input.bodySourceId);
    if (newBody) {
      const hookSeg = clip.segments.find((s) => s.role === "hook");
      const outroSeg = clip.segments.find((s) => s.role === "outro");
      const maxBody = Math.max(25, session.maxDurationSec - (hookSeg?.durationSec ?? 0) - (outroSeg?.durationSec ?? 0));
      const bEnd = Math.min(newBody.bodyEndSec, newBody.bodyStartSec + maxBody);
      const bDur = Math.round(Math.max(10, bEnd - newBody.bodyStartSec) * 100) / 100;
      const nextSegs: MashupClipDto["segments"] = [];
      if (hookSeg) nextSegs.push(hookSeg);
      nextSegs.push({
        role: "body",
        sourceId: newBody.id,
        filePath: newBody.filePath,
        fileName: newBody.fileName,
        trimStartSec: newBody.bodyStartSec,
        trimEndSec: Math.round(bEnd * 100) / 100,
        durationSec: bDur,
        crop: newBody.activeCrop,
        sourceWidth: newBody.width,
        sourceHeight: newBody.height,
        gainDb: computeGainDbForSource(newBody.loudnessLufs),
      });
      if (outroSeg) nextSegs.push(outroSeg);
      clip.segments = nextSegs;
      clip.bodySourceIds = [newBody.id];
      clip.midSpliceCount = 0;
      clip.origin = "user_edited";
    }
  }
  if (input.customEndSec !== undefined) {
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    if (lastBody && (!input.customEndSourceId || lastBody.sourceId === input.customEndSourceId)) {
      const src = session.sources.find((s) => s.id === lastBody.sourceId);
      const maxE = src ? src.bodyEndSec : input.customEndSec;
      const clamped = Math.round(Math.max(lastBody.trimStartSec + 10, Math.min(maxE, input.customEndSec)) * 100) / 100;
      lastBody.trimEndSec = clamped;
      lastBody.durationSec = Math.round((clamped - lastBody.trimStartSec) * 100) / 100;
      const matchedCand = (clip.candidateEndings ?? []).find(
        (ce) => ce.sourceId === lastBody.sourceId && Math.abs(ce.endSec - clamped) < 0.8,
      );
      if (matchedCand) clip.endText = matchedCand.text;
      clip.origin = "user_edited";
    }
  }
  if (input.outroId !== undefined) {
    clip.segments = clip.segments.filter((s) => s.role !== "outro");
    if (input.outroId === null) {
      clip.outroId = null;
      clip.outroFileName = null;
    } else {
      const outro = session.outros.find((o) => o.id === input.outroId);
      if (outro) {
        clip.outroId = outro.id;
        clip.outroFileName = outro.fileName;
        clip.segments.push({
          role: "outro",
          sourceId: outro.id,
          filePath: outro.filePath,
          fileName: outro.fileName,
          trimStartSec: 0,
          trimEndSec: outro.durationSec,
          durationSec: outro.durationSec,
          crop: null,
          sourceWidth: outro.width,
          sourceHeight: outro.height,
          gainDb: 0,
        });
      }
    }
  }
  if (input.depthMode) {
    const prevRecipe = clip.dedupRecipe;
    clip.dedupRecipe = {
      ...buildDedupRecipe(clip.no, input.depthMode, input.depthMode !== "hook_swap"),
      enableSmartFrameDrop: prevRecipe.enableSmartFrameDrop,
      enableFlashTransition: prevRecipe.enableFlashTransition,
      enableHookTitleBanner: prevRecipe.enableHookTitleBanner,
      hookTitleText: prevRecipe.hookTitleText,
      hookTitleStyle: prevRecipe.hookTitleStyle,
    };
  }
  if (input.userVolumeGainDb !== undefined) {
    clip.userVolumeGainDb = clampUserVolumeOffsetDb(input.userVolumeGainDb);
  }
  if (input.hookTrimDeltaSec !== undefined && clip.segments[0]?.role === "hook") {
    const hSeg = clip.segments[0];
    const srcObj = session.sources.find((s) => s.id === hSeg.sourceId);
    const maxEnd = srcObj ? Math.max(hSeg.trimStartSec + 2.0, srcObj.durationSec - 1.0) : hSeg.trimEndSec + 2.0;
    const nextEnd = Math.round(
      Math.max(hSeg.trimStartSec + 2.0, Math.min(maxEnd, hSeg.trimEndSec + input.hookTrimDeltaSec)) * 100,
    ) / 100;
    hSeg.trimEndSec = nextEnd;
    hSeg.durationSec = Math.round(Math.max(1.5, hSeg.trimEndSec - hSeg.trimStartSec) * 100) / 100;
    clip.hookDurationSec = hSeg.durationSec;
    clip.origin = "user_edited";
  }
  if (input.mineHookFromBody) {
    // Mine a 5.5s high-climax flashback hook from 45%–78% of an alternative or primary body source
    const activeSources = session.sources.filter((s) => !s.isDuplicateOfId && s.usableBodySec >= 35);
    const candidateSource =
      activeSources.find((s) => s.id !== clip.bodySourceIds[0] && s.durationSec >= 50) ??
      activeSources.find((s) => s.id === clip.bodySourceIds[0]) ??
      activeSources[0];
    if (candidateSource) {
      const spanStart = candidateSource.bodyStartSec + candidateSource.usableBodySec * 0.45;
      const spanEnd = Math.min(
        candidateSource.bodyEndSec - 6.0,
        candidateSource.bodyStartSec + candidateSource.usableBodySec * 0.78,
      );
      const climaxStart = Math.round(
        Math.max(candidateSource.bodyStartSec + 8, spanStart + ((clip.no * 13) % Math.max(4, Math.floor(Math.max(5, spanEnd - spanStart))))) * 100,
      ) / 100;
      const climaxDur = 5.5;
      const climaxEnd = Math.round(Math.min(candidateSource.bodyEndSec - 0.5, climaxStart + climaxDur) * 100) / 100;
      clip.hookSourceId = candidateSource.id;
      clip.hookDurationSec = Math.round(Math.max(2.0, climaxEnd - climaxStart) * 100) / 100;
      clip.hookText = `【正片高潮倒叙 ${Math.floor(climaxStart / 60)}:${String(Math.round(climaxStart % 60)).padStart(2, "0")}】${clip.title}`;
      const minedSeg = {
        role: "hook" as const,
        sourceId: candidateSource.id,
        filePath: candidateSource.filePath,
        fileName: candidateSource.fileName,
        trimStartSec: climaxStart,
        trimEndSec: climaxEnd,
        durationSec: clip.hookDurationSec,
        crop: candidateSource.activeCrop,
        sourceWidth: candidateSource.width,
        sourceHeight: candidateSource.height,
        gainDb: computeGainDbForSource(candidateSource.loudnessLufs),
      };
      if (clip.segments[0]?.role === "hook") {
        clip.segments[0] = minedSeg;
      } else {
        clip.segments.unshift(minedSeg);
      }
      clip.dedupRecipe.enableFlashTransition = true;
      clip.origin = "user_edited";
    }
  }
  if (input.enableSmartFrameDrop !== undefined) {
    clip.dedupRecipe.enableSmartFrameDrop = input.enableSmartFrameDrop;
  }
  if (input.enableFlashTransition !== undefined) {
    clip.dedupRecipe.enableFlashTransition = input.enableFlashTransition;
  }
  if (input.enableHookTitleBanner !== undefined) {
    clip.dedupRecipe.enableHookTitleBanner = input.enableHookTitleBanner;
  }
  if (input.hookTitleText !== undefined) {
    clip.dedupRecipe.hookTitleText = input.hookTitleText.trim() || undefined;
  }
  if (input.hookTitleStyle !== undefined) {
    clip.dedupRecipe.hookTitleStyle = input.hookTitleStyle;
  }
  if (input.bgmFilePath !== undefined) {
    clip.bgmFilePath = input.bgmFilePath;
  }
  if (input.bgmVolumeDb !== undefined) {
    clip.bgmVolumeDb = Math.max(-30, Math.min(-4, input.bgmVolumeDb));
  }
  if (input.voiceoverFilePath !== undefined) {
    clip.voiceoverFilePath = input.voiceoverFilePath;
    if (input.voiceoverFilePath === null) {
      clip.voiceoverText = undefined;
    }
  }
  if (input.voiceoverText !== undefined) {
    clip.voiceoverText = input.voiceoverText.trim() || undefined;
  }
  if (input.voiceoverVolumeDb !== undefined) {
    clip.voiceoverVolumeDb = Math.max(-12, Math.min(6, input.voiceoverVolumeDb));
  }

  // Re-apply cross-source loudness balance whenever user swaps hook/body source!
  if (input.hookSourceId || input.bodySourceId || input.mineHookFromBody) {
    const lufsMap = new Map<string, number | null>(
      session.sources.map((s) => [s.id, s.loudnessLufs ?? null]),
    );
    clip.segments = rebalanceClipSegmentGains(clip.segments, lufsMap);
  }

  // Refresh opening thumbnail whenever hook source or flashback climax hook changed
  if ((input.hookSourceId || input.mineHookFromBody) && clip.segments[0]) {
    const hSeg = clip.segments[0];
    if (fs.existsSync(hSeg.filePath)) {
      const thumbTs = hSeg.trimStartSec + Math.min(1.2, hSeg.durationSec * 0.35);
      clip.openThumbDataUrl = await extractFrameThumbDataUrl(
        [
          {
            episodeNum: 1,
            fileName: hSeg.fileName,
            filePath: hSeg.filePath,
            durationSec: Math.max(hSeg.trimEndSec + 1, 5),
            absStartSec: 0,
            width: hSeg.sourceWidth || clip.targetWidth,
            height: hSeg.sourceHeight || clip.targetHeight,
            fps: 30,
            hasAudio: true,
          },
        ],
        thumbTs,
      ).catch(() => clip.openThumbDataUrl ?? null);
    }
  }

  const primaryBody = session.sources.find((s) => s.id === clip.bodySourceIds[0]);
  clip.originality = computeOriginalityScore({
    hookSourceId: clip.hookSourceId,
    bodySourceIds: clip.bodySourceIds,
    midSpliceCount: clip.midSpliceCount,
    ctaStrippedOnBody: Boolean(primaryBody?.ctaDetected),
    hasOwnOutro: Boolean(clip.outroId),
    recipe: clip.dedupRecipe,
    bodyQualityTier: primaryBody?.qualityTier ?? "high",
    blackBarFixed: Boolean(primaryBody?.activeCrop),
    isLongMinedFlashHook: (clip.segments[0]?.trimStartSec ?? 0) > 1.0,
  });
  clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
  clip.durationCompliant =
    clip.totalDurationSec >= durBounds.minDurationSec - 0.5 &&
    clip.totalDurationSec <= durBounds.maxDurationSec + durBounds.softMaxOverrunSec + 0.5;

  session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
  saveMashupSession(session);
  return session;
}

export async function previewMashupClipAudio(input: {
  sessionId: string;
  clipNo: number;
  part: "hook_splice" | "mid_splice" | "end";
}): Promise<PreviewClipAudioResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

  // Cross-splice real seamless preview: stitches 2.5s BEFORE seam + 2.5s AFTER seam so you hear the actual transition!
  const stitchTwoAudioSlices = async (
    segA: MashupClipDto["segments"][number],
    aStart: number,
    aDur: number,
    segB: MashupClipDto["segments"][number],
    bStart: number,
    bDur: number,
    label: string,
  ): Promise<PreviewClipAudioResultDto> => {
    const wavBuf = await runFfmpegBuffer([
      "-v", "error",
      "-ss", Math.max(0, aStart).toFixed(3), "-t", Math.max(0.4, aDur).toFixed(3), "-i", segA.filePath,
      "-ss", Math.max(0, bStart).toFixed(3), "-t", Math.max(0.4, bDur).toFixed(3), "-i", segB.filePath,
      "-filter_complex",
      `[0:a]aresample=16000,aformat=sample_fmts=fltp:channel_layouts=mono,volume=${segA.gainDb.toFixed(1)}dB[a0];[1:a]aresample=16000,aformat=sample_fmts=fltp:channel_layouts=mono,volume=${segB.gainDb.toFixed(1)}dB[a1];[a0][a1]concat=n=2:v=0:a=1[aout]`,
      "-map", "[aout]",
      "-c:a", "pcm_s16le",
      "-f", "wav",
      "pipe:1",
    ]);
    return {
      audioDataUrl: `data:audio/wav;base64,${wavBuf.toString("base64")}`,
      durationSec: Math.round((aDur + bDur) * 100) / 100,
      label,
    };
  };

  if (input.part === "hook_splice" && clip.segments.length >= 2) {
    const hookSeg = clip.segments[0];
    const bodySeg = clip.segments[1];
    const aDur = Math.min(2.6, Math.max(0.8, hookSeg.durationSec));
    const aStart = Math.max(hookSeg.trimStartSec, hookSeg.trimEndSec - aDur);
    const bDur = Math.min(2.6, Math.max(0.8, bodySeg.durationSec));
    return stitchTwoAudioSlices(
      hookSeg,
      aStart,
      aDur,
      bodySeg,
      bodySeg.trimStartSec,
      bDur,
      `第 ${clip.no} 条 · 跨切点无缝试听（前贴尾 ${aDur.toFixed(1)}s → 正片头 ${bDur.toFixed(1)}s）`,
    );
  }

  if (input.part === "mid_splice") {
    const spliceIdx = clip.segments.findIndex((s) => s.role === "body_splice");
    if (spliceIdx >= 1) {
      const segA = clip.segments[spliceIdx - 1];
      const segB = clip.segments[spliceIdx];
      const aDur = Math.min(2.5, Math.max(0.8, segA.durationSec));
      const aStart = Math.max(segA.trimStartSec, segA.trimEndSec - aDur);
      const bDur = Math.min(2.5, Math.max(0.8, segB.durationSec));
      return stitchTwoAudioSlices(
        segA,
        aStart,
        aDur,
        segB,
        segB.trimStartSec,
        bDur,
        `第 ${clip.no} 条 · 跨换源点无缝试听（主源尾 ${aDur.toFixed(1)}s → 接力源头 ${bDur.toFixed(1)}s）`,
      );
    }
  }

  const targetSeg = [...clip.segments].reverse().find((s) => s.role !== "outro") ?? clip.segments[0];
  const startSec = Math.max(targetSeg.trimStartSec, targetSeg.trimEndSec - 4.0);
  const fakeEp: EpisodeItemDto = {
    episodeNum: 1,
    fileName: targetSeg.fileName,
    filePath: targetSeg.filePath,
    durationSec: Math.max(targetSeg.trimEndSec + 1, 10),
    absStartSec: 0,
    width: targetSeg.sourceWidth,
    height: targetSeg.sourceHeight,
    fps: 30,
    hasAudio: true,
  };
  const snip = await extractAudioSnippetDataUrl({
    episodes: [fakeEp],
    startAbsSec: startSec,
    endAbsSec: Math.min(fakeEp.durationSec, startSec + 4.0),
    part: "end",
  });
  return {
    audioDataUrl: snip.audioDataUrl,
    durationSec: snip.durationSec,
    label: `第 ${clip.no} 条 · 悬念收尾前 4.0s`,
  };
}

export async function previewMashupClipVideo(input: {
  sessionId: string;
  clipNo: number;
  part: "hook_splice" | "mid_splice" | "end";
}): Promise<PreviewClipVideoResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);
  return renderMashupTransitionPreviewMp4({ clip, part: input.part });
}

/**
 * 批量队列一键交付：一次性把后台队列里所有已完成的剧目（支持混剪与短剧切片混合）
 * 统一写入剪映草稿或逐部建子目录导出 MP4，并产出总汇总报告 Markdown。
 */
export async function batchExportCompletedSessions(
  input: BatchExportCompletedInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<BatchExportCompletedResultDto> {
  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const includeAuditBundle = input.includeAuditBundle ?? settings.exportAuditBundleByDefault;
  const outputRoot =
    input.target === "mp4"
      ? path.resolve(input.outputDir?.trim() || path.join(resolveDataDir(), "deliverables", "batch-mp4"))
      : path.resolve(draftsRoot);

  if (input.target === "mp4") {
    fs.mkdirSync(outputRoot, { recursive: true });
  }

  const results: BatchExportCompletedResultDto["results"] = [];
  const reportRows: string[] = [];

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const pct = Math.round((i / Math.max(1, input.items.length)) * 95);

    if (item.workflowKind === "mashup") {
      const ses = loadMashupSession(item.sessionId);
      if (!ses) {
        results.push({
          sessionId: item.sessionId,
          dramaTitle: item.sessionId,
          ok: false,
          error: "找不到混剪会话记录",
        });
        reportRows.push(`| ${i + 1} | ${item.sessionId} | 多源混剪 | - | - | ❌ 失败 | 找不到混剪会话记录 |`);
        continue;
      }
      onProgress?.({
        stage: input.target === "mp4" ? "mp4" : "draft",
        percent: pct,
        message: `批量交付 (${i + 1}/${input.items.length})：《${ses.dramaTitle}》`,
      });
      try {
        if (input.target === "jianying") {
          const res = await exportMashupSessionToJianyingDraft({
            sessionId: ses.sessionId,
            draftName: ses.draftName,
            draftsRoot,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.draftPath,
            clipCount: res.timelineCount,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 多源混剪 | ${ses.clips.length} 条 | 导演 ${ses.validation.avgDirectorQualityScore ?? "-"} / 原创 ${ses.validation.avgOriginalityScore} / 违规 ${ses.validation.durationViolations ?? 0} | ${ses.aiDegradedReason ? "⚠ 降级导出" : "✅ 成功"} | \`${res.draftPath}\` |`,
          );
        } else {
          const safeFolder = ses.draftName.replace(/[<>:"/\\|?*]+/g, "_").trim() || ses.sessionId;
          const subOut = path.join(outputRoot, safeFolder);
          const res = await exportMashupSessionToMp4({
            sessionId: ses.sessionId,
            outputDir: subOut,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.outputDir,
            clipCount: res.exportedFiles.length,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 多源混剪 | ${res.exportedFiles.length} 条 | 导演 ${ses.validation.avgDirectorQualityScore ?? "-"} / 原创 ${ses.validation.avgOriginalityScore} / 违规 ${ses.validation.durationViolations ?? 0} | ${ses.aiDegradedReason ? "⚠ 降级导出" : "✅ 成功"} | \`${res.outputDir}\` |`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ sessionId: ses.sessionId, dramaTitle: ses.dramaTitle, ok: false, error: msg });
        reportRows.push(`| ${i + 1} | 《${ses.dramaTitle}》 | 多源混剪 | ${ses.clips.length} 条 | - | ❌ 失败 | ${msg.slice(0, 80)} |`);
      }
    } else {
      const ses = loadPlanSession(item.sessionId);
      if (!ses) {
        results.push({
          sessionId: item.sessionId,
          dramaTitle: item.sessionId,
          ok: false,
          error: "找不到短剧切片会话记录",
        });
        reportRows.push(`| ${i + 1} | ${item.sessionId} | 短剧切片 | - | - | ❌ 失败 | 找不到短剧切片会话记录 |`);
        continue;
      }
      onProgress?.({
        stage: input.target === "mp4" ? "mp4" : "draft",
        percent: pct,
        message: `批量交付 (${i + 1}/${input.items.length})：《${ses.dramaTitle}》`,
      });
      try {
        if (input.target === "jianying") {
          const res = await exportSessionToJianyingDraft({
            sessionId: ses.sessionId,
            draftName: ses.draftName,
            draftsRoot,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.draftPath,
            clipCount: res.timelineCount,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 短剧切片 | ${res.timelineCount} 条 | 音频 ${ses.validation.audioPassCount}/${ses.rows.length} | ✅ 成功 | \`${res.draftPath}\` |`,
          );
        } else {
          const safeFolder = ses.draftName.replace(/[<>:"/\\|?*]+/g, "_").trim() || ses.sessionId;
          const subOut = path.join(outputRoot, safeFolder);
          const res = await exportSessionToMp4({
            sessionId: ses.sessionId,
            outputDir: subOut,
            includeAuditBundle,
          });
          results.push({
            sessionId: ses.sessionId,
            dramaTitle: ses.dramaTitle,
            ok: true,
            targetPath: res.outputDir,
            clipCount: res.exportedFiles.length,
          });
          reportRows.push(
            `| ${i + 1} | 《${ses.dramaTitle}》 | 短剧切片 | ${res.exportedFiles.length} 条 | 音频 ${ses.validation.audioPassCount}/${ses.rows.length} | ✅ 成功 | \`${res.outputDir}\` |`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ sessionId: ses.sessionId, dramaTitle: ses.dramaTitle, ok: false, error: msg });
        reportRows.push(`| ${i + 1} | 《${ses.dramaTitle}》 | 短剧切片 | ${ses.rows.length} 条 | - | ❌ 失败 | ${msg.slice(0, 80)} |`);
      }
    }
  }

  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  // Never write non-draft files inside JianYing's draftsRoot; store JianYing batch summary under deliverables/!
  const summaryDir =
    input.target === "mp4"
      ? outputRoot
      : path.join(resolveDataDir(), "deliverables");
  fs.mkdirSync(summaryDir, { recursive: true });
  const summaryReportPath = path.join(summaryDir, `批量交付总汇总表-${stamp}.md`);

  const successCount = results.filter((r) => r.ok).length;
  const failedCount = results.length - successCount;
  const md = [
    `# MUXI 批量交付总汇总表（${input.target === "mp4" ? "批量成品 MP4" : "剪映多时间线草稿"}）`,
    "",
    `> 生成时间：${now.toISOString()} · 总计 **${results.length}** 部剧 · 成功 **${successCount}** · 失败 **${failedCount}**`,
    `> 输出根目录：\`${outputRoot}\``,
    "",
    "| # | 剧名 | 模式 | 产出条数 | 质量摘要 | 状态 | 交付路径 / 说明 |",
    "|---|---|---|---|---|---|---|",
    ...reportRows,
    "",
  ].join("\n");
  fs.writeFileSync(summaryReportPath, redactSensitiveText(md), "utf8");

  onProgress?.({
    stage: input.target === "mp4" ? "mp4" : "draft",
    percent: 100,
    message: `批量交付完成：成功 ${successCount}/${results.length} 部剧`,
  });

  return {
    totalCount: results.length,
    successCount,
    failedCount,
    summaryReportPath,
    outputRoot,
    results,
  };
}

function writeMashupAuditBundle(session: MashupPlanSessionDto, targetDir: string): { bundleDir: string; files: string[] } {
  fs.mkdirSync(targetDir, { recursive: true });
  const files: string[] = [];
  const logPaths = getMashupRunLogPaths(session.sessionId);
  const logMdDest = path.join(targetDir, `${session.draftName}-完整运行日志.md`);
  if (fs.existsSync(logPaths.mdPath)) {
    fs.copyFileSync(logPaths.mdPath, logMdDest);
    files.push(logMdDest);
  }

  const tsvLines = [
    "no\ttitle\torientation\tresolution\tduration_sec\thook_src\tbody_srcs\toutro\tspeed\tzoom\toriginality\taudio_ok",
    ...session.clips.map((c) =>
      [
        c.no,
        c.title,
        c.orientation,
        `${c.targetWidth}x${c.targetHeight}`,
        c.totalDurationSec.toFixed(2),
        c.hookSourceId,
        c.bodySourceIds.join("+"),
        c.outroFileName ?? "-",
        c.dedupRecipe.speedRatio.toFixed(3),
        c.dedupRecipe.zoomRatio.toFixed(3),
        c.originality.totalScore,
        c.audioCheckOk ? "OK" : "WARN",
      ].join("\t"),
    ),
  ];
  const tsvPath = path.join(targetDir, `${session.draftName}-plan.tsv`);
  fs.writeFileSync(tsvPath, tsvLines.join("\n"), "utf8");
  files.push(tsvPath);

  const zipPath = path.join(targetDir, `${session.draftName}-原始记录.zip`);
  const zipEntries: Array<{ name: string; content: Buffer | string }> = [
    { name: "plan.tsv", content: tsvLines.join("\n") },
    { name: "mashup_session.json", content: redactSensitiveText(JSON.stringify(session, null, 2)) },
  ];
  if (fs.existsSync(logPaths.mdPath)) {
    zipEntries.push({ name: "run_log.md", content: fs.readFileSync(logPaths.mdPath, "utf8") });
  }
  writeZipArchive(zipPath, zipEntries);
  files.push(zipPath);
  return { bundleDir: targetDir, files };
}

export async function exportMashupSessionToJianyingDraft(
  input: ExportJianyingDraftInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<ExportJianyingDraftResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话，请先生成混剪方案");
  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const draftName = input.draftName?.trim() || session.draftName;

  onProgress?.({ stage: "draft", percent: 20, message: `正在写入剪映多时间线混剪草稿「${draftName}」…` });
  let subtitlesBySourceId: Map<string, import("./subtitle-extractor").SubtitleLine[]> | undefined;
  if (input.includeSubtitleTrack) {
    const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
    let absCursor = 0;
    const pseudoEps: EpisodeItemDto[] = activeSources.map((s, idx) => {
      const ep: EpisodeItemDto = {
        episodeNum: idx + 1,
        fileName: s.fileName,
        filePath: s.filePath,
        durationSec: s.durationSec,
        absStartSec: absCursor,
        width: s.width,
        height: s.height,
        fps: s.fps,
        hasAudio: s.hasAudio,
      };
      absCursor += s.durationSec;
      return ep;
    });
    const fpBase = computeDramaFingerprint(pseudoEps);
    const cached =
      loadCachedSubtitles(`mashup_dual_${fpBase}`) ?? loadCachedSubtitles(`mashup_${fpBase}`);
    if (cached && cached.lines.length > 0) {
      subtitlesBySourceId = new Map();
      for (let i = 0; i < activeSources.length; i++) {
        const src = activeSources[i];
        const ep = pseudoEps[i];
        const lines = cached.lines
          .filter((l) => l.episodeNum === i + 1)
          .map((l) => ({
            ...l,
            absStartSec: Math.max(0, l.absStartSec - ep.absStartSec),
            absEndSec: Math.max(0, l.absEndSec - ep.absStartSec),
          }));
        subtitlesBySourceId.set(src.id, lines);
      }
    }
  }
  const result = await writeMashupMultiTimelineJianyingDraft({
    draftsRoot,
    draftName,
    clips: session.clips,
    includeSubtitleTrack: Boolean(input.includeSubtitleTrack),
    subtitlesBySourceId,
  });

  try {
    recordPublishedFingerprints(
      session.dramaTitle,
      "mashup",
      session.clips.map((c) => ({
        hookSig: `${c.hookSourceId}:${c.hookText.slice(0, 24)}`,
        endSig: `${c.bodySourceIds[c.bodySourceIds.length - 1] ?? ""}:${c.endText.slice(0, 24)}`,
      })),
    );
  } catch {
    // non-fatal fingerprint record
  }

  const shouldBundle = input.includeAuditBundle ?? settings.exportAuditBundleByDefault;
  if (shouldBundle) {
    const auditDir =
      input.auditOutputDir?.trim() ||
      path.join(resolveDataDir(), "deliverables", `${result.draftName}-混剪审计包`);
    const bundle = writeMashupAuditBundle(session, auditDir);
    result.auditBundleDir = bundle.bundleDir;
    result.auditFiles = bundle.files;
  }

  onProgress?.({ stage: "draft", percent: 100, message: `剪映混剪草稿「${result.draftName}」已生成！` });
  return result;
}

export async function exportMashupSessionToMp4(
  input: ExportMp4InputDto,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: MashupRuntimeOptions,
): Promise<ExportMp4ResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话，请先生成混剪方案");
  const settings = getAppSettings();
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, runtime.signal) : fn();

  const res = await runMedia(() =>
    exportMashupMp4Clips({
      session,
      outputDir: input.outputDir,
      clipNumbers: input.clipNumbers,
      fileNamingTemplate: input.fileNamingTemplate || settings.mashupNamingTemplate,
      signal: runtime?.signal,
      onProgress: (evt) =>
        onProgress?.(runtime?.jobId ? { ...evt, jobId: runtime.jobId } : evt),
    }),
  );

  try {
    const exportedNos = new Set(res.exportedFiles.map((f) => f.clipNo));
    recordPublishedFingerprints(
      session.dramaTitle,
      "mashup",
      session.clips
        .filter((c) => exportedNos.has(c.no))
        .map((c) => ({
          hookSig: `${c.hookSourceId}:${c.hookText.slice(0, 24)}`,
          endSig: `${c.bodySourceIds[c.bodySourceIds.length - 1] ?? ""}:${c.endText.slice(0, 24)}`,
        })),
    );
  } catch {
    // non-fatal fingerprint record
  }

  const shouldBundle = input.includeAuditBundle ?? settings.exportAuditBundleByDefault;
  if (shouldBundle) {
    const bundleDir = path.join(res.outputDir, `${session.draftName}-交付审计包`);
    const bundle = writeMashupAuditBundle(session, bundleDir);
    res.auditBundleDir = bundle.bundleDir;
    res.auditFiles = bundle.files;
  }
  return res;
}

export async function saveNewAssetBankEntry(input: {
  id?: string;
  kind: "outro" | "hook" | "bgm";
  label: string;
  filePath: string;
  orientation?: "portrait" | "landscape";
  durationSec?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  dramaTitle?: string;
  tags?: string[];
}): Promise<AssetBankEntryDto[]> {
  const resolved = path.resolve(input.filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`找不到素材文件：${resolved}`);
  }
  let orientation = input.orientation;
  let durationSec = input.durationSec;
  if (!orientation || !durationSec) {
    const meta = await probeMedia(resolved);
    orientation = orientation ?? (meta.width >= meta.height ? "landscape" : "portrait");
    durationSec = durationSec ?? Math.round(meta.durationSec * 100) / 100;
  }

  const list = listAssetBankEntries();
  const entry: AssetBankEntryDto = {
    id: input.id || `ast_${crypto.randomBytes(4).toString("hex")}`,
    kind: input.kind,
    label: input.label.trim(),
    filePath: resolved,
    orientation,
    durationSec,
    trimStartSec: input.trimStartSec,
    trimEndSec: input.trimEndSec,
    dramaTitle: input.dramaTitle,
    tags: input.tags ?? [],
    createdAt: new Date().toISOString(),
  };

  const idx = list.findIndex((e) => e.id === entry.id);
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  return saveAssetBankEntries(list);
}

export function removeAssetBankEntry(id: string): AssetBankEntryDto[] {
  const next = listAssetBankEntries().filter((e) => e.id !== id);
  return saveAssetBankEntries(next);
}

// Re-export CutPlanSessionDto type usage helper to keep lint quiet
export type _AnySession = CutPlanSessionDto | MashupPlanSessionDto;
