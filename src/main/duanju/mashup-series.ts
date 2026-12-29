import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  EpisodeItemDto,
  ExportDeliveryBundleResultDto,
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
  ProgressEventDto,
  RerunMashupAiInputDto,
  RunLedgerDto,
  RunLedgerSummaryDto,
} from "../../shared/duanju-ipc";
import {
  getAppSettings,
  listAssetBankEntries,
  listPublishedFingerprints,
  loadMashupSession,
  recordPublishedFingerprints,
  resolveDataDir,
  saveMashupSession,
} from "../storage/app-store";
import { logDiagnostic, redactSensitiveText } from "../storage/diagnostic-log";
import * as jianyingWriter from "./jianying-direct-writer";
import { exportAuditOnce, exportDraftOnce } from "./export-receipt";
import { sanitizeJianyingDraftName } from "./jianying-draft-verifier";
import { extractFrameThumbDataUrl } from "./vision-storyboard";
import { type AsyncSemaphore, sharedJobManager } from "./job-manager";
import { computeDramaFingerprint } from "./analysis-cache";
import {
  renderAiTelemetryMarkdownLines,
  runWithAiTelemetry,
} from "./ai-telemetry";
import { assertNoBlockedClipsForExport } from "./clip-quality-oracle";
import { exportQcStatus } from "./export-qc";
import { analyzeMashupSourcesDeep } from "./mashup-analyzer";
import {
  classifyMashupClipAudio,
  isMashupClipAudioVerified,
  planMashupClips,
  resolveEffectiveDurationBounds,
  validateMashupPlan,
} from "./mashup-planner";
import * as mashupRenderer from "./mashup-renderer";
import { loadSessionAnalysisCache, withMashupSessionTransaction } from "./mashup-clip-mutations";
import { getLedgerPaths, loadRunLedger } from "./run-ledger";
import { writeZipArchive } from "./zip-writer";

export {
  batchExportCompletedSessions,
  removeAssetBankEntry,
  saveNewAssetBankEntry,
} from "./batch-session-exporter";
export {
  previewMashupClipAudio,
  previewMashupClipVideo,
  repairAllMashupClipsHealth,
  repairMashupClipHealth,
  updateMashupClip,
  updateMashupSourceBoundary,
} from "./mashup-clip-mutations";

/**
 * 多源爆款混剪主流程门面（mashupSeries）：
 * 串联素材深度分析、AI 导演编排、运行账本与双出口交付，并统一重导出微调与批量交付子模块。
 */

export interface MashupRuntimeOptions {
  jobId?: string;
  signal?: AbortSignal;
  aiPool?: AsyncSemaphore;
  mediaPool?: AsyncSemaphore;
}

/**
 * 净化混剪草稿名（C4 统一规则）：直接复用 sanitizeJianyingDraftName 的同一套净化规则
 * （控制字符/Windows 非法字符、`..` 路径穿越、首尾点号空格、Windows 保留设备名防护、
 * 合并连续下划线、限长 80 字符与空名回退），与短剧导出/剪映草稿写入器保持单一真相源。
 * 合法中文/数字/连字符（如 `剧目-1230-混剪12条`）保持原样。
 */
export function sanitizeMashupDraftName(raw: string, fallback = "未命名混剪"): string {
  return sanitizeJianyingDraftName(raw, fallback);
}

/** 手选目录独立校验，自动生成的审计包还必须位于指定输出根目录之下。 */
export function assertSafeMashupAuditOutputDir(rawDir: string, outputDir?: string): string {
  if (!rawDir.trim()) throw new Error("混剪审计包输出目录不能为空");
  const resolvedBundleDir = path.resolve(rawDir.trim());
  if (outputDir !== undefined) {
    const resolvedOutDir = path.resolve(outputDir);
    const rel = path.relative(resolvedOutDir, resolvedBundleDir);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`混剪审计包输出路径越界，已拒绝导出：${resolvedBundleDir}`);
    }
  }
  const root = path.parse(resolvedBundleDir).root;
  const protectedRoots = [
    process.env.WINDIR,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
    ...(process.platform === "win32"
      ? ["Windows", "Program Files", "Program Files (x86)", "ProgramData", "System Volume Information", "$Recycle.Bin"]
          .map((name) => path.join(root, name))
      : ["/bin", "/boot", "/dev", "/etc", "/proc", "/sbin", "/sys", "/usr", "/System", "/Library"]),
  ];
  if (resolvedBundleDir === root || protectedRoots.some((base) => {
    if (!base) return false;
    const rel = path.relative(base, resolvedBundleDir);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  })) {
    throw new Error(`拒绝将混剪审计包写入根目录或系统目录：${resolvedBundleDir}`);
  }
  // 直接检查每层目录项，包括目标尚不存在的目录链接。
  for (let current = resolvedBundleDir; current !== root; current = path.dirname(current)) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`拒绝将混剪审计包写入符号链接路径：${current}`);
    }
  }
  return resolvedBundleDir;
}

function resolveMashupAuditTarget(
  enabled: boolean,
  explicitDir: string | undefined,
  defaultRoot: string,
  bundleName: string,
): string | null {
  if (explicitDir?.trim()) {
    const selected = assertSafeMashupAuditOutputDir(explicitDir);
    return enabled ? selected : null;
  }
  return enabled ? assertSafeMashupAuditOutputDir(path.resolve(defaultRoot, bundleName), defaultRoot) : null;
}

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * M4: 本地日期 MMDD 标签（避免 UTC+8 凌晨 0–8 点用 toISOString() 显示成昨天）。
 */
export function formatLocalMmdd(date: Date = new Date()): string {
  return `${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

function buildMashupRunLedger(
  session: MashupPlanSessionDto,
  jobId: string,
  startedMs: number,
  stages: RunLedgerDto["stages"],
  diffs: RunLedgerDto["diffs"],
  warnings: string[],
  audioGateRounds = 1,
): { ledger: RunLedgerDto; summary: RunLedgerSummaryDto } {
  const totalElapsedMs = Math.max(1, Date.now() - startedMs);
  const audioPassCount = session.clips.filter(isMashupClipAudioVerified).length;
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
  lines.push(`| 音频与响度 | 04 原片 PCM 复核通过 **${audioPassCount}/${session.clips.length}** · EBU R128 统一规范 **-13.0 LUFS / -1.0 dBTP** |`);
  lines.push(`| 规划器 | \`${session.plannerUsed}\`${session.aiModelUsed ? ` · 模型 \`${session.aiModelUsed}\`` : ""}${session.aiDegradedReason ? ` · ⚠ ${session.aiDegradedReason}` : ""} |`);
  lines.push("");

  if (session.aiTelemetry && session.aiTelemetry.calls > 0) {
    lines.push(...renderAiTelemetryMarkdownLines(session.aiTelemetry));
  }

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
    lines.push(`### 第 ${String(c.no).padStart(2, "0")} 条 · ${c.title}（${c.targetWidth}×${c.targetHeight} · ${fmtMmSs(c.totalDurationSec)} · 导演分 ${c.directorQuality?.totalScore ?? "-"} · 原创度 ${c.originality.totalScore} · 来源 \`${c.origin ?? "unknown"}\`）`);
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
    lines.push(`- **音频复核**：${isMashupClipAudioVerified(c) ? "✓" : "⚠"} ${c.audioNote}`);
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
      audioGateRounds,
      audioGateViolationsLeft: session.clips.length - audioPassCount,
      subtitleEngine: "mashup-align",
    },
    diffs,
    warnings: warnings.map((w) => redactSensitiveText(w)),
    ...(session.aiTelemetry ? { aiTelemetry: session.aiTelemetry } : {}),
    markdownReport,
  };

  const paths = getLedgerPaths(session.sessionId);
  fs.writeFileSync(paths.jsonPath, redactSensitiveText(JSON.stringify(ledger, null, 2)), "utf8");
  fs.writeFileSync(paths.mdPath, markdownReport, "utf8");

  const summary: RunLedgerSummaryDto = {
    totalElapsedMs,
    aiReadEpisodes: ledger.coverageAudit.aiReadEpisodes,
    totalEpisodes: session.sources.length,
    diffCount: diffs.length,
    fallbackRows: [],
    audioGateRounds,
    audioGateViolationsLeft: ledger.coverageAudit.audioGateViolationsLeft,
    ...(session.aiTelemetry ? { aiTelemetry: session.aiTelemetry } : {}),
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
  const maxDurationSec = Math.max(minDurationSec + 15, input.maxDurationSec ?? 240);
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
  const { result: planned, telemetry: aiTelemetry } = await runWithAiTelemetry(() =>
    runAi(() =>
      planMashupClips({
        dramaTitle: effectiveDramaTitle,
        sources: analysis.sources,
        splicePoints: analysis.splicePoints,
        outros: analysis.inspection.outros,
        extraHooks,
        audioIndex: analysis.audioIndex,
        audioBySourceId: analysis.audioBySourceId,
        subtitlesBySourceId: analysis.subtitlesBySourceId,
        energyVecsBySourceId: analysis.energyVecsBySourceId,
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
    ),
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

  const dateTag = formatLocalMmdd(new Date());
  const draftName = sanitizeMashupDraftName(
    input.draftName?.trim() || `${finalDramaTitle}-${dateTag}-混剪${clipsWithThumbs.length}条`,
  );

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
    ...(analysis.inspection.outros.length === 1
      ? { outroFilePath: analysis.inspection.outros[0].filePath }
      : {}),
    clips: clipsWithThumbs,
    orientationGroups: planned.orientationGroups,
    avoidedPublishedCount: planned.avoidedPublishedCount,
    healthSummary: planned.healthSummary,
    // I5: 少出片/硬约束诊断随会话持久化，重跑 AI 审核时同步刷新，避免 Step 3 丢失真实告警
    planWarnings: planned.warnings.length > 0 ? planned.warnings : undefined,
    ...(aiTelemetry.calls > 0 ? { aiTelemetry } : {}),
    validation: planned.validation,
    analysisFingerprint: analysis.analysisFingerprint,
    analysisSourceEpisodeMap: analysis.analysisSourceEpisodeMap,
  };

  const { summary } = buildMashupRunLedger(session, jobId, startedMs, stages, planned.diffs, planned.warnings, planned.audioGateRounds);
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
  // M7: 遵循 runtime 传入的并发信号量，未传 runtime 时 100% 兼容旧调用
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, signal) : fn();
  const runPlan = <T>(fn: () => Promise<T>) =>
    runtime?.aiPool
      ? runtime.aiPool.run(fn, signal)
      : runtime?.mediaPool
      ? runtime.mediaPool.run(fn, signal)
      : fn();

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
  const analysis = await runMedia(() =>
    analyzeMashupSourcesDeep({
      sourcesDir: existing.sourcesDir,
      outrosDir: enableOutro ? existing.outrosDir : null,
      portraitOutrosDir: enableOutro ? existing.portraitOutrosDir : null,
      landscapeOutrosDir: enableOutro ? existing.landscapeOutrosDir : null,
      enableOutro,
      signal,
      onProgress: (percent, message, detail) => {
        emit({ stage: "audio", percent: 20 + Math.round(percent * 0.25), message, detail });
      },
    }),
  );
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
  const { result: planned, telemetry: aiTelemetry } = await runWithAiTelemetry(() =>
    runPlan(() =>
      planMashupClips({
        dramaTitle: existing.dramaTitle,
        sources: analysis.sources,
        splicePoints: analysis.splicePoints,
        outros: analysis.inspection.outros,
        audioIndex: analysis.audioIndex,
        audioBySourceId: analysis.audioBySourceId,
        subtitlesBySourceId: analysis.subtitlesBySourceId,
        energyVecsBySourceId: analysis.energyVecsBySourceId,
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
      }),
    ),
  );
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
    needThumbClips.length > 0
      ? await runMedia(() => populateMashupClipThumbnails(needThumbClips, signal))
      : [];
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
    ...(analysis.inspection.outros.length === 1
      ? { outroFilePath: analysis.inspection.outros[0].filePath }
      : {}),
    clips: clipsWithThumbs,
    orientationGroups: planned.orientationGroups,
    avoidedPublishedCount: planned.avoidedPublishedCount,
    healthSummary: planned.healthSummary,
    // I5: 重跑 AI 审核后同步刷新少出片诊断；无告警时显式清空旧 planWarnings
    planWarnings: planned.warnings.length > 0 ? planned.warnings : undefined,
    validation: planned.validation,
    analysisFingerprint: analysis.analysisFingerprint,
    analysisSourceEpisodeMap: analysis.analysisSourceEpisodeMap,
  };
  if (updated.outros.length !== 1 && "outroFilePath" in updated) {
    delete updated.outroFilePath;
  }
  // M7: 本次重审未产生任何云端 AI 调用（降级本地规则）时，绝不残留上一次旧遥测数据
  if (aiTelemetry.calls > 0) {
    updated.aiTelemetry = aiTelemetry;
  } else {
    delete updated.aiTelemetry;
  }

  const { summary } = buildMashupRunLedger(updated, jobId, startedMs, stages, planned.diffs, planned.warnings, planned.audioGateRounds);
  updated.runLedgerSummary = summary;
  const committed = await withMashupSessionTransaction(
    input.sessionId,
    input.expectedRevision,
    (current) => {
      const committedUpdated: MashupPlanSessionDto = {
        ...updated,
        revision: current.revision,
      };
      // 事务保存的是重新读取的 current。Object.assign 不会同步已删除的旧字段。
      if (updated.outros.length !== 1 && "outroFilePath" in current) {
        delete current.outroFilePath;
      }
      if (aiTelemetry.calls === 0) {
        delete current.aiTelemetry;
        delete committedUpdated.aiTelemetry;
      }
      Object.assign(current, committedUpdated);
    },
  ).then(({ session }) => session);
  updated.revision = committed.revision;
  logDiagnostic("info", "mashup.rerun_ai.done", `重新 AI 审核完成：${updated.dramaTitle} (${updated.plannerUsed})`, {
    sessionId: updated.sessionId,
    aiModelUsed: updated.aiModelUsed,
    aiDegradedReason: updated.aiDegradedReason,
  });
  emit({ stage: "plan", percent: 100, message: updated.aiDegradedReason ? "重新审核完成（已记录降级原因）" : "云端 AI 导演重新审核完成！" });
  return updated;
}

function assertMashupValidationForExport(
  session: MashupPlanSessionDto,
  targetClips: MashupClipDto[],
): void {
  // I9: 使用统一有效时长边界（含 target_exact 的 target±tolerance 与 softMaxOverrunSec），
  // 封堵批量交付与直调 IPC 绕过时长红线的缺口。
  const durationBounds = resolveEffectiveDurationBounds(session).bounds;
  const validation = validateMashupPlan(targetClips, session.sources, durationBounds);
  if (!validation.passed) {
    throw new Error(`混剪导出被业务红线拦截：${validation.violations.join("；") || "没有可导出的有效成片"}`);
  }
}

const audioTsvValues = {
  pass: "OK",
  failed: "FAIL",
  unverified: "UNVERIFIED",
  legacy: "LEGACY_UNVERIFIED",
};

export function writeMashupAuditBundle(
  session: MashupPlanSessionDto,
  targetDir: string,
  draftNameOverride?: string,
): { bundleDir: string; files: string[] } {
  const safeDraftName = sanitizeMashupDraftName(draftNameOverride || session.draftName);
  fs.mkdirSync(targetDir, { recursive: true });
  const files: string[] = [];
  const logPaths = getLedgerPaths(session.sessionId);
  const logMdDest = path.join(targetDir, `${safeDraftName}-完整运行日志.md`);
  const ledgerObj = loadRunLedger(session.sessionId);
  const runLogMd = redactSensitiveText(
    ledgerObj?.markdownReport ||
      (fs.existsSync(logPaths.mdPath) ? fs.readFileSync(logPaths.mdPath, "utf8") : ""),
  );
  fs.writeFileSync(logMdDest, runLogMd, "utf8");
  files.push(logMdDest);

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
        audioTsvValues[classifyMashupClipAudio(c)],
      ].join("\t"),
    ),
  ];
  const tsvPath = path.join(targetDir, `${safeDraftName}-plan.tsv`);
  fs.writeFileSync(tsvPath, tsvLines.join("\n"), "utf8");
  files.push(tsvPath);

  const zipPath = path.join(targetDir, `${safeDraftName}-原始记录.zip`);
  const zipEntries: Array<{ name: string; content: Buffer | string }> = [
    { name: "plan.tsv", content: tsvLines.join("\n") },
    { name: "mashup_session.json", content: redactSensitiveText(JSON.stringify(session, null, 2)) },
  ];
  zipEntries.push({ name: "run_log.md", content: runLogMd });
  writeZipArchive(zipPath, zipEntries);
  files.push(zipPath);
  return { bundleDir: targetDir, files };
}

export function exportMashupAuditBundle(input: {
  sessionId: string;
  targetDir: string;
  includeContactSheets?: boolean;
}): ExportDeliveryBundleResultDto {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话，请先生成混剪方案");
  const targetDir = assertSafeMashupAuditOutputDir(input.targetDir);
  const bundle = writeMashupAuditBundle(session, targetDir);
  const zipPath = bundle.files.find((file) => file.endsWith("-原始记录.zip")) || "";
  return {
    bundleDir: bundle.bundleDir,
    files: bundle.files,
    contactSheets: [],
    zipPath,
    darkFrameWarnings: [],
  };
}

async function exportMashupAuditAfterDelivery(
  session: MashupPlanSessionDto,
  targetDir: string | null,
  draftName: string,
  delivered: "剪映混剪草稿" | "混剪 MP4",
): Promise<Pick<ExportMp4ResultDto, "auditBundleDir" | "auditFiles">> {
  if (!targetDir) return {};
  try {
    // 主文件写入期间，原目录可能已被替换为链接。
    assertSafeMashupAuditOutputDir(targetDir);
    // 仅给审计回执的输入摘要加版本，避免复用旧版按布尔值标记 OK 的 TSV。
    // 保存的会话、ZIP 原始记录和主草稿复用条件保持不变。
    const receiptInput = { ...session, mashupAuditFormatVersion: 2 };
    const bundle = await exportAuditOnce({
      session: receiptInput,
      targetDir,
      draftName,
      write: () => writeMashupAuditBundle(session, targetDir, draftName),
    });
    return { auditBundleDir: bundle.bundleDir, auditFiles: bundle.files };
  } catch (err) {
    logDiagnostic("warn", "export.audit_bundle_failed", `${delivered}已写出，但审计包生成失败`, {
      sessionId: session.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { auditBundleDir: null, auditFiles: [] };
  }
}

export async function exportMashupSessionToJianyingDraft(
  input: ExportJianyingDraftInputDto,
  onProgress?: (event: ProgressEventDto) => void,
): Promise<ExportJianyingDraftResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话，请先生成混剪方案");
  assertNoBlockedClipsForExport(session.clips);
  assertMashupValidationForExport(session, session.clips);
  const settings = getAppSettings();
  const draftsRoot = input.draftsRoot?.trim() || settings.draftsRoot;
  const draftName = sanitizeMashupDraftName(input.draftName?.trim() || session.draftName);
  const auditDir = resolveMashupAuditTarget(
    input.includeAuditBundle ?? settings.exportAuditBundleByDefault,
    input.auditOutputDir,
    path.join(resolveDataDir(), "deliverables"),
    `${draftName}-混剪审计包`,
  );

  onProgress?.({ stage: "draft", percent: 20, message: `正在写入剪映多时间线混剪草稿「${draftName}」…` });
  const draft = {
    draftsRoot,
    draftName,
    includeSubtitleTrack: Boolean(input.includeSubtitleTrack),
    subtitlesBySourceId: input.includeSubtitleTrack ? loadSessionAnalysisCache(session).subtitlesBySourceId : undefined,
  };
  const result = await exportDraftOnce({
    ...draft,
    session,
    write: () => jianyingWriter.writeMashupMultiTimelineJianyingDraft({ ...draft, clips: session.clips }),
  });

  if (!result.reused) {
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
  }

  const audit = await exportMashupAuditAfterDelivery(session, auditDir, result.draftName, "剪映混剪草稿");
  onProgress?.({ stage: "draft", percent: 100, message: `剪映混剪草稿「${result.draftName}」已生成！` });
  return { ...result, ...audit };
}

export async function exportMashupSessionToMp4(
  input: ExportMp4InputDto & Pick<ExportJianyingDraftInputDto, "auditOutputDir">,
  onProgress?: (event: ProgressEventDto) => void,
  runtime?: MashupRuntimeOptions,
): Promise<ExportMp4ResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话，请先生成混剪方案");
  assertNoBlockedClipsForExport(session.clips, input.clipNumbers);
  // A subset is a delivery selection, not a way to bypass batch-wide uniqueness rules.
  assertMashupValidationForExport(session, session.clips);
  const settings = getAppSettings();
  const safeDraftName = sanitizeMashupDraftName(session.draftName);
  const bundleDir = resolveMashupAuditTarget(
    input.includeAuditBundle ?? settings.exportAuditBundleByDefault,
    input.auditOutputDir,
    input.outputDir,
    `${safeDraftName}-交付审计包`,
  );
  const runMedia = <T>(fn: () => Promise<T>) =>
    runtime?.mediaPool ? runtime.mediaPool.run(fn, runtime.signal) : fn();

  // I8: 每成功落盘一条立即登记发布指纹；中途失败时已交付成片绝不漏记
  const recordedNos = new Set<number>();
  const recordFingerprintsFor = (clips: MashupClipDto[]) => {
    const pending = clips.filter((c) => !recordedNos.has(c.no));
    if (pending.length === 0) return;
    try {
      recordPublishedFingerprints(
        session.dramaTitle,
        "mashup",
        pending.map((c) => ({
          hookSig: `${c.hookSourceId}:${c.hookText.slice(0, 24)}`,
          endSig: `${c.bodySourceIds[c.bodySourceIds.length - 1] ?? ""}:${c.endText.slice(0, 24)}`,
        })),
      );
      // 仅在本次写库成功返回后才标记已登条号；偶发失败时留给循环后兜底补记重试
      for (const c of pending) recordedNos.add(c.no);
    } catch {
      // non-fatal fingerprint record; 未成功登记的条号由兜底补记重试
    }
  };

  const res = await runMedia(() =>
    mashupRenderer.exportMashupMp4Clips({
      session,
      outputDir: input.outputDir,
      clipNumbers: input.clipNumbers,
      fileNamingTemplate: input.fileNamingTemplate || settings.mashupNamingTemplate,
      signal: runtime?.signal,
      onProgress: (evt) =>
        onProgress?.(runtime?.jobId ? { ...evt, jobId: runtime.jobId } : evt),
      onClipExported: (exported) => {
        const clip = session.clips.find((c) => c.no === exported.clipNo);
        if (clip) recordFingerprintsFor([clip]);
      },
    }),
  );

  // 兜底：对成功返回、非复用且未质检失败但未通过回调登记过的成片（如旧实现/测试桩）补记指纹，已登条号自动跳过
  const exportedNos = new Set(
    res.exportedFiles
      .filter((f) => !f.reused && exportQcStatus(f.qc) !== "fail")
      .map((f) => f.clipNo),
  );
  recordFingerprintsFor(session.clips.filter((c) => exportedNos.has(c.no)));

  const audit = await exportMashupAuditAfterDelivery(session, bundleDir, safeDraftName, "混剪 MP4");
  return { ...res, ...audit };
}
