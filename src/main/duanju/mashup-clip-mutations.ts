import fs from "node:fs";
import type {
  EpisodeItemDto,
  CutMutationDiffDto,
  MashupClipDto,
  ClipHealthCheckItemDto,
  MashupDepthMode,
  MashupPlanSessionDto,
  MashupSegmentDto,
  PreviewClipAudioResultDto,
  PreviewClipVideoResultDto,
} from "../../shared/duanju-ipc";
import { runFfmpegBuffer } from "../media/ffmpeg";
import { loadMashupSession, saveMashupSession } from "../storage/app-store";
import { computeDramaFingerprint, loadCachedAudioIndex, loadCachedSubtitles } from "./analysis-cache";
import type { EpisodeAudioIndex } from "./audio-envelope";
import {
  auditAndRepairMashupClips,
  buildHealthReport,
  refreshMashupClipDurationHealthSync,
  summarizeBatchHealth,
} from "./clip-quality-oracle";
import {
  buildEndingPoolBySource,
  buildSnappedHookExcerpt,
  evaluateEndingCliffhanger,
  scoreHookExcerptSalience,
} from "./mashup-candidate-pools";
import {
  areMashupEndingsColliding,
  buildEndingHookForClip,
  buildRelayHopsForClip,
  evaluateHookToBodyLink,
  isFlashForwardHookSeg,
  isRejectedHookToBodyBridge,
} from "./mashup-chain-solver";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeOriginalityScore,
  computeWallClockDurationSec,
  reconcileClipsAfterPostProcessing,
  refreshClipEndingIdentity,
  refreshMashupClipOriginality,
  resolveEffectiveDurationBounds,
  resolvePostGateEndingCollisions,
  validateMashupPlan,
} from "./mashup-planner";
import { clampUserVolumeOffsetDb, computeEffectiveGainDb, rebalanceClipSegmentGains } from "./mashup-policy";
import { findRealEndTextForSegment, invalidateMashupClipAudioEvidence } from "./mashup-seam-gate";
import { renderMashupTransitionPreviewMp4 } from "./mashup-renderer";
import type { SubtitleLine } from "./subtitle-extractor";
import { extractAudioSnippetDataUrl, extractFrameThumbDataUrl } from "./vision-storyboard";

/**
 * 多源混剪 Step 2 交互微调、体检自愈与跨接缝预览深模块。
 * I9: 按 sessionId 串行化异步 mutation 队列 + revision 乐观锁；
 * I3: 统一人工编辑 reconciler（清空过期 AI 判词，重建来源/桥接/真实台词）；
 * I12: 优先使用 session 中持久化的 analysisFingerprint/analysisSourceEpisodeMap 读缓存。
 */

// ---------------- I9: per-session mutex ----------------
const sessionMutationQueues = new Map<string, Promise<unknown>>();

function withSessionMutex<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sessionMutationQueues.get(sessionId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  sessionMutationQueues.set(
    sessionId,
    next.catch(() => undefined),
  );
  return next;
}

// ---------------- I12: 缓存读取（指纹 + sourceId 对齐） ----------------
export interface SessionAnalysisCache {
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
}

export function loadSessionAnalysisCache(session: MashupPlanSessionDto): SessionAnalysisCache {
  const subtitlesBySourceId = new Map<string, SubtitleLine[]>();
  const audioBySourceId = new Map<string, EpisodeAudioIndex>();

  const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
  if (activeSources.length === 0) return { subtitlesBySourceId, audioBySourceId };

  // I12: 优先使用持久化的 analysisFingerprint + analysisSourceEpisodeMap
  const storedFingerprint = session.analysisFingerprint;
  const storedEpMap = session.analysisSourceEpisodeMap;

  // 重建 pseudoEps（与原始分析阶段一致：使用全部去重前 activeSources 顺序）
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

  const fpBase = storedFingerprint
    ? storedFingerprint.replace(/^mashup_(dual_)?/, "")
    : computeDramaFingerprint(pseudoEps);

  // 建立 episodeNum → source 映射（优先使用存储的 analysisSourceEpisodeMap）
  const epNumToSourceId = new Map<number, string>();
  const epNumToAbsStart = new Map<number, number>();
  if (storedEpMap && Object.keys(storedEpMap).length > 0) {
    for (const [sourceId, epNum] of Object.entries(storedEpMap)) {
      epNumToSourceId.set(epNum, sourceId);
    }
    // absStartSec 需要按原始 episodeNum 顺序重建
    const sorted = [...session.sources]
      .map((s) => ({ id: s.id, epNum: storedEpMap[s.id], dur: s.durationSec }))
      .filter((x) => typeof x.epNum === "number")
      .sort((a, b) => a.epNum - b.epNum);
    let cur = 0;
    for (const item of sorted) {
      epNumToAbsStart.set(item.epNum, cur);
      cur += item.dur;
    }
  } else {
    for (let i = 0; i < activeSources.length; i++) {
      epNumToSourceId.set(i + 1, activeSources[i].id);
      epNumToAbsStart.set(i + 1, pseudoEps[i].absStartSec);
    }
  }

  const cachedSubs =
    loadCachedSubtitles(`mashup_dual_${fpBase}`) ?? loadCachedSubtitles(`mashup_${fpBase}`);
  if (cachedSubs && cachedSubs.lines.length > 0) {
    for (const line of cachedSubs.lines) {
      const sourceId = epNumToSourceId.get(line.episodeNum);
      const absStart = epNumToAbsStart.get(line.episodeNum) ?? 0;
      if (!sourceId) continue;
      const arr = subtitlesBySourceId.get(sourceId) ?? [];
      arr.push({
        ...line,
        absStartSec: Math.max(0, line.absStartSec - absStart),
        absEndSec: Math.max(0, line.absEndSec - absStart),
      });
      subtitlesBySourceId.set(sourceId, arr);
    }
  }

  const cachedAudio = loadCachedAudioIndex(`mashup_${fpBase}`);
  if (cachedAudio && cachedAudio.length > 0) {
    for (const a of cachedAudio) {
      const sourceId = epNumToSourceId.get(a.episodeNum);
      const absStart = epNumToAbsStart.get(a.episodeNum) ?? 0;
      if (!sourceId) continue;
      audioBySourceId.set(sourceId, {
        episodeNum: a.episodeNum,
        noiseFloorDb: a.noiseFloorDb,
        runs: a.runs.map((r) => ({
          ...r,
          absStartSec: Math.max(0, r.absStartSec - absStart),
          absEndSec: Math.max(0, r.absEndSec - absStart),
        })),
      });
    }
  }

  return { subtitlesBySourceId, audioBySourceId };
}

// ---------------- I3: 统一人工编辑 reconciler ----------------
function reconcileUserEditedClip(
  clip: MashupClipDto,
  session: MashupPlanSessionDto,
  cache: SessionAnalysisCache,
): void {
  const { subtitlesBySourceId } = cache;
  const hookSeg = clip.segments.find((s) => s.role === "hook");
  const bodySeg = clip.segments.find((s) => s.role === "body");
  const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");

  // 1) 真实 endText：从缓存字幕提取，无字幕时标诚实占位而非保留旧结尾；同步刷新 endingHook
  if (lastBody) {
    const subs = subtitlesBySourceId.get(lastBody.sourceId) ?? [];
    if (subs.length > 0) {
      refreshClipEndingIdentity(clip, subtitlesBySourceId, true);
    } else {
      clip.endText = "人工修改后结尾（无字幕索引可提取真实末句）";
      clip.endingHook = evaluateEndingCliffhanger(clip.endText, undefined);
    }
  }

  // 2) 真实 bodyLeadText
  if (bodySeg) {
    const bodyLeadLines = (subtitlesBySourceId.get(bodySeg.sourceId) ?? [])
      .filter((l) => l.absStartSec >= bodySeg.trimStartSec - 0.3 && l.absStartSec <= bodySeg.trimStartSec + 10)
      .slice(0, 2);
    clip.bodyLeadText = bodyLeadLines.length > 0
      ? bodyLeadLines.map((l) => l.text.trim()).join(" ").slice(0, 80)
      : "人工修改后正片起句（无字幕索引）";
  }

  // 3) 重建来源类型与 hookOrigin
  if (hookSeg) {
    const hookSrc = session.sources.find((s) => s.id === hookSeg.sourceId);
    if (hookSeg.sourceId.startsWith("bank_")) {
      clip.hookOrigin = "asset_bank";
      clip.hookOriginLabel = "资产库独立前贴";
    } else if (hookSeg.trimStartSec <= 1.0 && hookSrc?.hasDistinctHook) {
      clip.hookOrigin = "opening_pre_roll";
      clip.hookOriginLabel = "片头独立前贴";
    } else if (hookSeg.trimStartSec <= 1.0) {
      clip.hookOrigin = "source_opening_fallback";
      clip.hookOriginLabel = "原片开场兜底（非独立前贴）";
    } else {
      clip.hookOrigin = "local_flash_forward";
      clip.hookOriginLabel = "人工反挖剧内倒叙前贴";
    }
  }

  // 4) 重建 hookToBodyBridge（基于真实 evaluateHookToBodyLink）
  if (hookSeg && bodySeg) {
    const hookSrc = session.sources.find((s) => s.id === hookSeg.sourceId);
    if (hookSrc) {
      const hookCandidate = {
        id: `user_${hookSeg.sourceId}_${hookSeg.trimStartSec.toFixed(1)}`,
        source: hookSrc,
        trimStart: hookSeg.trimStartSec,
        trimEnd: hookSeg.trimEndSec,
        category: "人工编辑前贴",
        origin: clip.hookOrigin ?? "local_flash_forward",
        isTruePreRoll: clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank",
        text: clip.hookText,
        score: 7.0,
        reason: "人工修改",
        isFlashForward: clip.hookOrigin === "local_flash_forward" || clip.hookOrigin === "ai_flash_forward",
      };
      const bodySrc = session.sources.find((s) => s.id === bodySeg.sourceId);
      if (bodySrc) {
        const result = evaluateHookToBodyLink({
          hook: hookCandidate,
          body: bodySrc,
          arcStartSec: bodySeg.trimStartSec,
          subtitlesBySourceId,
          splicePoints: session.splicePoints,
          groupSources: session.sources.filter((s) => !s.isDuplicateOfId),
        });
        clip.hookToBodyBridge = result.bridge;
        if (result.reject) {
          throw new Error(`人工前贴与正片衔接被硬拦截：${result.bridge.label}。${result.bridge.detail}`);
        }
      }
    }
  }

  // 5) C4/I3: 清空所有过期 AI 判词，标明"人工修改，未重新 AI 复核"
  clip.hookSelectionReason = "人工修改，未重新 AI 复核";
  clip.whyThisCombo = `【人工编辑】用户手动调整了前贴/正片/结尾，来源与衔接已按真实素材重建，但 AI 组合判词未重新生成。`;
  clip.criticNote = "人工修改，未重新 AI 复核";
  clip.rejectedComboNotes = [];
  clip.aiScore = undefined;
  clip.directorQuality = undefined;

  // 6) 重算时长与原创度
  if (hookSeg) clip.hookDurationSec = Math.round((hookSeg.trimEndSec - hookSeg.trimStartSec) * 100) / 100;
  clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);

  // Candidate endings must be priced against the current hook/body/outro structure.
  if (bodySeg && clip.candidateEndings && clip.candidateEndings.length > 0) {
    const hookRawSec = clip.segments.find((s) => s.role === "hook")?.durationSec ?? 0;
    const outroRawSec = clip.segments.filter((s) => s.role === "outro").reduce((sum, s) => sum + s.durationSec, 0);
    const bodyIdx = clip.segments.indexOf(bodySeg);
    for (const ce of clip.candidateEndings) {
      const candidateSeg = [...clip.segments].reverse().find(
        (s) => s.role !== "hook" && s.role !== "outro" && s.sourceId === ce.sourceId,
      );
      if (!candidateSeg) continue;
      const candidateIdx = clip.segments.indexOf(candidateSeg);
      const precedingRawSec = clip.segments.slice(bodyIdx, candidateIdx).reduce((sum, s) => sum + s.durationSec, 0);
      ce.resultingTotalSec = Math.round(
        ((hookRawSec + precedingRawSec + ce.endSec - candidateSeg.trimStartSec) / clip.dedupRecipe.speedRatio + outroRawSec) * 100,
      ) / 100;
    }
  }
  const primaryBody = session.sources.find((s) => s.id === clip.bodySourceIds[0]);
  // 4b) 刷新多元接力证据 relayHops（人工编辑后段结构可能变化）
  if (clip.segments.some((s) => s.role === "body_splice")) {
    const hops = buildRelayHopsForClip(clip, session.sources, subtitlesBySourceId, session.splicePoints);
    if (hops.length > 0) clip.relayHops = hops;
    else delete clip.relayHops;
  } else {
    delete clip.relayHops;
  }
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
    isEndingUnique: !session.clips.some((other) => {
      if (other.no === clip.no || !lastBody) return false;
      const otherLast = [...other.segments].reverse().find((s) => s.role !== "outro");
      return otherLast && areMashupEndingsColliding(
        { sourceId: lastBody.sourceId, endSec: lastBody.trimEndSec, quote: clip.endText },
        { sourceId: otherLast.sourceId, endSec: otherLast.trimEndSec, quote: other.endText },
      );
    }),
  });
}

function buildEndingsBySourceForAudit(
  session: MashupPlanSessionDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  audioBySourceId: Map<string, EpisodeAudioIndex>,
) {
  return buildEndingPoolBySource({
    activeSources: session.sources.filter((s) => !s.isDuplicateOfId),
    screenwriter: null,
    subtitlesBySourceId,
    audioBySourceId,
  }).endingsBySource;
}

async function refreshEndThumbForClip(clip: MashupClipDto): Promise<void> {
  const last = [...clip.segments].reverse().find((s) => s.role !== "outro");
  if (!last || !fs.existsSync(last.filePath)) return;
  const makeEpisode = (seg: MashupSegmentDto): EpisodeItemDto => ({
    episodeNum: 1,
    fileName: seg.fileName,
    filePath: seg.filePath,
    durationSec: Math.max(seg.trimEndSec + 1, 10),
    absStartSec: 0,
    width: seg.sourceWidth,
    height: seg.sourceHeight,
    fps: 30,
    hasAudio: true,
  });
  clip.endThumbDataUrl = await extractFrameThumbDataUrl(
    [makeEpisode(last)],
    Math.max(last.trimStartSec, last.trimEndSec - 1.2),
  ).catch(() => clip.endThumbDataUrl ?? null);
}

function refreshRelayHopsAndBridgeAfterStructuralEdit(
  clip: MashupClipDto,
  session: MashupPlanSessionDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  diffs: CutMutationDiffDto[],
): void {
  // 二次同步：totalDurationSec / endingHook / relayHops / hookToBodyBridge（reconcile 会因 locked 跳过，所以仅未锁条目调用）
  reconcileClipsAfterPostProcessing(
    [clip],
    session.sources,
    subtitlesBySourceId,
    diffs,
    session.plannerUsed,
    session.splicePoints ?? [],
    session.sources,
  );
  clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
}

export async function updateMashupSourceBoundary(input: {
  sessionId: string;
  sourceId: string;
  hookEndSec?: number;
  ctaTrimStartSec?: number;
  expectedRevision?: number;
}): Promise<MashupPlanSessionDto> {
  const { session } = await withMashupSessionTransaction(input.sessionId, input.expectedRevision, (session) => {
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

  const effBounds = resolveEffectiveDurationBounds(session);
  const durBounds = effBounds.bounds;
  const softUpperSec = effBounds.softUpperSec;
  const cache = loadSessionAnalysisCache(session);

  // Update affected clip segments
  for (const clip of session.clips) {
    let touched = false;
    let boundaryChanged = false;
    for (const seg of clip.segments) {
      if (seg.sourceId !== src.id) continue;
      touched = true;
      const { trimStartSec, trimEndSec } = seg;
      if (seg.role === "hook" && seg.trimStartSec === 0 && src.hookEndSec >= 1.5) {
        seg.trimEndSec = src.hookEndSec;
        seg.durationSec = Math.round(Math.max(0.5, seg.trimEndSec - seg.trimStartSec) * 100) / 100;
        clip.hookDurationSec = seg.durationSec;
      } else if (seg.role === "body" || seg.role === "body_splice") {
        // Fix Pass A：body_splice 接力段与 body 一样必须被源边界 clamp
        seg.trimStartSec = Math.max(src.bodyStartSec, Math.min(seg.trimStartSec, src.bodyEndSec - 5));
        seg.trimEndSec = Math.min(src.bodyEndSec, seg.trimEndSec);
        if (seg.trimEndSec <= seg.trimStartSec + 1) {
          seg.trimEndSec = Math.min(src.bodyEndSec, seg.trimStartSec + 1);
        }
        seg.durationSec = Math.round(Math.max(1, seg.trimEndSec - seg.trimStartSec) * 100) / 100;
      }
      boundaryChanged ||= seg.trimStartSec !== trimStartSec || seg.trimEndSec !== trimEndSec;
    }
    clip.totalDurationSec =
      Math.round(
        clip.segments.reduce(
          (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / clip.dedupRecipe.speedRatio),
          0,
        ) * 100,
      ) / 100;
    if (touched || !clip.health) {
      refreshMashupClipDurationHealthSync(clip, durBounds.minDurationSec, softUpperSec);
    }
    if (boundaryChanged) {
      invalidateMashupClipAudioEvidence(clip, "原片边界已调整，请重新复核音频切点", "manual");
    }
    if (touched && !clip.locked) {
      // Fix Pass A：刷新受影响未锁条目的 endingHook / relayHops
      refreshClipEndingIdentity(clip, cache.subtitlesBySourceId, true);
      if (clip.segments.some((s) => s.role === "body_splice")) {
        const hops = buildRelayHopsForClip(clip, session.sources, cache.subtitlesBySourceId, session.splicePoints ?? []);
        if (hops.length > 0) clip.relayHops = hops;
        else delete clip.relayHops;
      } else {
        delete clip.relayHops;
      }
    }
    if (touched && !clip.locked) {
      const hookSeg = clip.segments.find((s) => s.role === "hook");
      const bodySeg = clip.segments.find((s) => s.role === "body");
      const hookSrc = hookSeg ? session.sources.find((s) => s.id === hookSeg.sourceId) : undefined;
      const bodySrc = bodySeg ? session.sources.find((s) => s.id === bodySeg.sourceId) : undefined;
      if (hookSeg && bodySeg && hookSrc && bodySrc) {
        const link = evaluateHookToBodyLink({
          hook: {
            id: `boundary_${hookSrc.id}_${hookSeg.trimStartSec.toFixed(1)}`,
            source: hookSrc,
            trimStart: hookSeg.trimStartSec,
            trimEnd: hookSeg.trimEndSec,
            category: "边界微调前贴",
            origin: clip.hookOrigin ?? "source_opening_fallback",
            isTruePreRoll: clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank",
            text: clip.hookText,
            score: 7,
            reason: "源边界微调后复核",
            // Fix Pass A（Round 2 · Minor #2）：统一 isFlashForwardHookSeg，legacy 无 hookOrigin 时按区间启发式
            isFlashForward: isFlashForwardHookSeg(clip, hookSeg, session.sources),
            ...(hookSrc.storyEntryGroup ? { bestEntryGroup: hookSrc.storyEntryGroup } : {}),
          },
          body: bodySrc,
          arcStartSec: bodySeg.trimStartSec,
          subtitlesBySourceId: cache.subtitlesBySourceId,
          splicePoints: session.splicePoints,
          groupSources: session.sources.filter((s) => !s.isDuplicateOfId),
        });
        clip.hookToBodyBridge = link.bridge;
        if (link.reject || isRejectedHookToBodyBridge(link.bridge)) {
          const check: ClipHealthCheckItemDto = {
            gate: "source_integrity",
            label: "前贴→正片衔接",
            status: "blocked",
            metric: link.bridge.label,
            message: `${link.bridge.detail}${link.bridge.riskNote ? `（${link.bridge.riskNote}）` : ""}，禁止保存导出`,
          };
          const checks = clip.health?.checks.map((c) => ({ ...c })) ?? [];
          const existing = checks.findIndex((c) => c.gate === check.gate && c.label === check.label);
          if (existing >= 0) checks[existing] = check;
          else checks.push(check);
          clip.health = buildHealthReport(checks);
        }
      }
    }
  }

  session.healthSummary = summarizeBatchHealth(session.clips);
  refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
  session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
  });
  return session;
}

export async function withMashupSessionTransaction<T>(
  sessionId: string,
  expectedRevision: number | undefined,
  fn: (session: MashupPlanSessionDto) => Promise<T> | T,
  options: { save?: boolean } = {},
): Promise<{ result: T; session: MashupPlanSessionDto }> {
  return withSessionMutex(sessionId, async () => {
    const session = loadMashupSession(sessionId);
    if (!session) throw new Error("找不到混剪会话");
    const originalPayload = JSON.stringify(session);
    if (expectedRevision !== undefined && (session.revision ?? 0) !== expectedRevision) {
      throw new Error(`会话版本冲突：当前 revision=${session.revision ?? 0}，但请求基于 revision=${expectedRevision}。请刷新后重试。`);
    }
    const result = await fn(session);
    if (options.save !== false && JSON.stringify(session) !== originalPayload) {
      session.revision = (session.revision ?? 0) + 1;
      saveMashupSession(session);
    }
    return { result, session };
  });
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
  locked?: boolean;
  expectedRevision?: number;
}): Promise<MashupPlanSessionDto> {
  const { session } = await withMashupSessionTransaction(input.sessionId, input.expectedRevision, async (session) => {
    const effBounds = resolveEffectiveDurationBounds(session);
    const durBounds = effBounds.bounds;
    const hardMinSec = effBounds.hardMinSec;
    const softUpperSec = effBounds.softUpperSec;

    if (input.deleteClip) {
      session.clips = session.clips
        .filter((c) => c.no !== input.clipNo)
        .map((c, idx) => ({ ...c, no: idx + 1 }));
      session.healthSummary = summarizeBatchHealth(session.clips);
      session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
      return;
    }

    const clip = session.clips.find((c) => c.no === input.clipNo);
    if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

    // I3: locked 持久化（独立分支，不影响其他编辑）
    if (input.locked !== undefined) {
      clip.locked = input.locked;
    }

    if (input.title !== undefined && input.title.trim()) {
      clip.title = input.title.trim();
    }

    const cache = loadSessionAnalysisCache(session);
    let structuralEdit = false;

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
        structuralEdit = true;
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
        clip.candidateEndings = [];
        clip.midSpliceCount = 0;
        clip.origin = "user_edited";
        structuralEdit = true;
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
        // I3: endText 统一由 reconciler 从真实字幕重建，不再保留旧结尾
        clip.origin = "user_edited";
        structuralEdit = true;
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
      structuralEdit = true;
    }
    if (input.mineHookFromBody) {
      // C4: 反挖高潮前贴必须加载真实字幕/音频缓存，复用完整句 + 爆点门槛 + 防重播/防越点校验。
      // 若无字幕缓存或全剧无达标高冲突倒叙候选则抛出明确错误，严禁按 45%–78% 盲切普通画面！
      const activeSources = session.sources.filter((s) => !s.isDuplicateOfId && s.usableBodySec >= 35);
      const candidateSources = [
        ...activeSources.filter((s) => s.id !== clip.bodySourceIds[0] && s.durationSec >= 50),
        ...activeSources.filter((s) => s.id === clip.bodySourceIds[0]),
      ];
      let mined: { source: (typeof activeSources)[number]; start: number; end: number; text: string } | null = null;
      for (const candidateSource of candidateSources) {
        const subs = cache.subtitlesBySourceId.get(candidateSource.id) ?? [];
        if (subs.length === 0) continue; // 无字幕缓存的源不参与反挖（绝不盲切）
        const spanStart = candidateSource.bodyStartSec + candidateSource.usableBodySec * 0.3;
        const spanEnd = Math.min(
          candidateSource.bodyEndSec - 20,
          candidateSource.bodyStartSec + candidateSource.usableBodySec * 0.85,
        );
        // 枚举该源中段所有完整句子组合，按爆点分数选最高
        const candidateLines = subs.filter(
          (l) =>
            l.absStartSec >= spanStart &&
            l.absEndSec <= spanEnd &&
            l.absEndSec - l.absStartSec <= 4.8,
        );
        for (const line of candidateLines) {
          const salience = scoreHookExcerptSalience(line.text);
          if (salience.score < 1.6 || salience.strongHits < 1) continue;
          const excerpt = buildSnappedHookExcerpt(subs, line.absStartSec, line.absEndSec + 5.5, 3.5, 12);
          if (!excerpt) continue;
          const excerptText = excerpt.lines.map((l) => l.text).join(" ");
          const excerptSalience = scoreHookExcerptSalience(excerptText);
          if (excerptSalience.score < 1.6 || excerptSalience.strongHits < 1) continue;
          // Every mined candidate (same- or cross-source) must pass the full link gate.
          const bodySeg = clip.segments.find((s) => s.role === "body");
          const bodySrc = bodySeg ? session.sources.find((s) => s.id === bodySeg.sourceId) : undefined;
          if (bodySeg && bodySrc) {
            const link = evaluateHookToBodyLink({
              hook: {
                id: `mined_${candidateSource.id}_${excerpt.start.toFixed(1)}`,
                source: candidateSource,
                trimStart: excerpt.start,
                trimEnd: excerpt.end,
                category: "人工反挖剧内倒叙",
                origin: "local_flash_forward",
                isTruePreRoll: false,
                text: excerptText,
                score: excerptSalience.score,
                reason: "人工反挖",
                isFlashForward: true,
              },
              body: bodySrc,
              arcStartSec: bodySeg.trimStartSec,
              subtitlesBySourceId: cache.subtitlesBySourceId,
              splicePoints: session.splicePoints,
              groupSources: activeSources,
            });
            if (link.reject) continue;
          }
          if (bodySeg && bodySeg.sourceId === candidateSource.id) {
            // 同源倒叙：正片必须从倒叙点之前回放，且区间不重叠
            const overlaps = bodySeg.trimStartSec < excerpt.end - 0.5 && bodySeg.trimEndSec > excerpt.start + 0.5;
            const startsAhead = bodySeg.trimStartSec > excerpt.start - 1.0;
            if (overlaps || startsAhead) continue;
          }
          mined = {
            source: candidateSource,
            start: excerpt.start,
            end: excerpt.end,
            text: excerptText.slice(0, 120),
          };
          break;
        }
        if (mined) break;
      }
      if (!mined) {
        throw new Error(
          "反挖高潮前贴失败：全剧没有字幕缓存支持、或未找到满足「完整句 + 爆点 strongHits≥1 + 防重播/防越点」的高冲突倒叙候选。请改用真实倒叙候选或人工选择前贴，严禁按 45%–78% 盲切普通中段画面。",
        );
      }
      clip.hookSourceId = mined.source.id;
      clip.hookDurationSec = Math.round((mined.end - mined.start) * 100) / 100;
      clip.hookText = mined.text;
      const minedSeg = {
        role: "hook" as const,
        sourceId: mined.source.id,
        filePath: mined.source.filePath,
        fileName: mined.source.fileName,
        trimStartSec: mined.start,
        trimEndSec: mined.end,
        durationSec: clip.hookDurationSec,
        crop: mined.source.activeCrop,
        sourceWidth: mined.source.width,
        sourceHeight: mined.source.height,
        gainDb: computeGainDbForSource(mined.source.loudnessLufs),
      };
      if (clip.segments[0]?.role === "hook") {
        clip.segments[0] = minedSeg;
      } else {
        clip.segments.unshift(minedSeg);
      }
      clip.dedupRecipe.enableFlashTransition = true;
      clip.origin = "user_edited";
      structuralEdit = true;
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
      // Fix Pass A：与渲染器 / 剪映写入统一钳制到 -28..-6 dB
      clip.bgmVolumeDb = Math.max(-28, Math.min(-6, input.bgmVolumeDb));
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
    if ((input.hookSourceId || input.mineHookFromBody || input.hookTrimDeltaSec !== undefined || input.bodySourceId || input.customEndSec !== undefined) && clip.segments[0]) {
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

    if (structuralEdit) {
      const body = clip.segments.find((s) => s.role === "body");
      const last = [...clip.segments].reverse().find((s) => s.role !== "outro");
      const makeEpisode = (seg: MashupSegmentDto): EpisodeItemDto => ({
        episodeNum: 1, fileName: seg.fileName, filePath: seg.filePath,
        durationSec: Math.max(seg.trimEndSec + 1, 10), absStartSec: 0,
        width: seg.sourceWidth, height: seg.sourceHeight, fps: 30, hasAudio: true,
      });
      if (body && fs.existsSync(body.filePath)) {
        clip.spliceThumbDataUrl = await extractFrameThumbDataUrl(
          [makeEpisode(body)], body.trimStartSec + Math.min(1, body.durationSec * 0.1),
        ).catch(() => null);
      }
      if (last && fs.existsSync(last.filePath)) {
        clip.endThumbDataUrl = await extractFrameThumbDataUrl(
          [makeEpisode(last)], Math.max(last.trimStartSec, last.trimEndSec - 1.2),
        ).catch(() => null);
      }
    }

    // I3: 统一人工编辑 reconciler —— 任何结构性人工修改都重建来源/桥接/真实台词并清空过期 AI 判词
    if (structuralEdit) {
      invalidateMashupClipAudioEvidence(clip, "成片片段已调整，请重新复核音频切点", "manual");
      reconcileUserEditedClip(clip, session, cache);
    } else {
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    }
    clip.durationCompliant =
      clip.totalDurationSec >= durBounds.minDurationSec - 0.5 &&
      clip.totalDurationSec <= softUpperSec + 0.5;

    const hasStructuralChange = structuralEdit || input.outroId !== undefined || input.depthMode !== undefined;
    if (hasStructuralChange || !clip.health) {
      // Fix Pass A：在 Oracle 之后捕获 oracleDiffs 并二次同步（先前 reconcile 在 Oracle 之前会漏掉 Oracle 的修改）
      const oracleDiffs: CutMutationDiffDto[] = [];
      await auditAndRepairMashupClips({
        clips: [clip],
        sources: session.sources,
        splicePoints: session.splicePoints,
        subtitlesBySourceId: cache.subtitlesBySourceId,
        audioBySourceId: cache.audioBySourceId,
        hardMinSec: hardMinSec,
        softUpperSec: softUpperSec,
        diffs: oracleDiffs,
        endingsBySource: buildEndingsBySourceForAudit(session, cache.subtitlesBySourceId, cache.audioBySourceId),
        checkVisualTail: false,
        skipAudioDecode: true,
      });
      if (oracleDiffs.length > 0 && !clip.locked) {
        refreshRelayHopsAndBridgeAfterStructuralEdit(clip, session, cache.subtitlesBySourceId, oracleDiffs);
        clip.durationCompliant =
          clip.totalDurationSec >= durBounds.minDurationSec - 0.5 &&
          clip.totalDurationSec <= softUpperSec + 0.5;
        if (oracleDiffs.some((d) => d.field === "endAbsSec" || d.field === "midSplice")) {
          await refreshEndThumbForClip(clip);
        }
      }
    }
    session.healthSummary = summarizeBatchHealth(session.clips);
    refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
    session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
    if (input.customEndSec !== undefined) {
      const endingCollision = session.validation.violations.find((v) => v.includes("结尾重复/冲突"));
      if (endingCollision) throw new Error(`人工换尾被唯一性红线拦截：${endingCollision}`);
    }
  });
  return session;
}

/**
 * 成片体检官一键修复（混剪）：
 * 优先使用本地缓存字幕/音频重新体检并执行自动修复；
 * 若仍因坏换源被拦截，自动剥离 body_splice 改为单源；若因时长被拦截，自动切换达标备选悬念尾。
 */
export async function repairMashupClipHealth(
  sessionId: string,
  clipNo: number,
  expectedRevision?: number,
): Promise<MashupPlanSessionDto> {
  const { session } = await withMashupSessionTransaction(sessionId, expectedRevision, async (session) => {
    const clip = session.clips.find((c) => c.no === clipNo);
    if (!clip) throw new Error(`找不到第 ${clipNo} 条混剪`);
    if (clip.locked) return; // Locked repair is a no-op; do not even bump the persisted revision.
    await repairUnlockedMashupClipInTransaction(session, clipNo);
  });
  return session;
}

async function repairUnlockedMashupClipInTransaction(
  session: MashupPlanSessionDto,
  clipNo: number,
): Promise<void> {
  const clip = session.clips.find((c) => c.no === clipNo);
  if (!clip || clip.locked) return;

    const effBounds = resolveEffectiveDurationBounds(session);
    const durBounds = effBounds.bounds;
    const hardMinSec = effBounds.hardMinSec;
    const softUpperSec = effBounds.softUpperSec;

    const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
    // I12: 优先使用 session 中持久化的 analysisFingerprint 与 analysisSourceEpisodeMap 读缓存
    const { subtitlesBySourceId, audioBySourceId } = loadSessionAnalysisCache(session);
    const endingsBySource = buildEndingsBySourceForAudit(session, subtitlesBySourceId, audioBySourceId);
    // Fix Pass A：记录体检/Oracle/升级修复产生的全部 diff，供末尾 reconcile 同步 endingHook / relayHops / endThumb
    const repairDiffs: CutMutationDiffDto[] = [];

    await auditAndRepairMashupClips({
      clips: [clip],
      sources: session.sources,
      splicePoints: session.splicePoints,
      subtitlesBySourceId,
      audioBySourceId,
      hardMinSec,
      softUpperSec,
      diffs: repairDiffs,
      endingsBySource,
      checkVisualTail: true,
    });

    // Escalated single-clip repair when still blocked on splice or duration
    if (clip.health?.status === "blocked") {
      const hasSpliceBlock = clip.health.checks.some(
        (c) => c.gate === "splice_continuity" && c.status === "blocked",
      );
      if (hasSpliceBlock) {
        // Fix Pass A（Critical）：4 素材接力可能含 2 个 body_splice —— 必须移除全部 body_splice 段后再延伸 bodySeg
        const spliceSegs = clip.segments.filter((s) => s.role === "body_splice");
        const bodySeg = clip.segments.find((s) => s.role === "body");
        if (spliceSegs.length > 0 && bodySeg) {
          const droppedSet = new Set(spliceSegs);
          const speed = clip.dedupRecipe.speedRatio;
          const bodySrc = session.sources.find((s) => s.id === bodySeg.sourceId);
          const hookSeg = clip.segments.find((s) => s.role === "hook");
          const hookIsFlash = isFlashForwardHookSeg(clip, hookSeg, session.sources);
          const overlapsFlashHook = (endSec: number): boolean =>
            hookIsFlash &&
            Boolean(hookSeg) &&
            bodySeg.sourceId === hookSeg!.sourceId &&
            bodySeg.trimStartSec < hookSeg!.trimEndSec - 0.5 &&
            endSec > hookSeg!.trimStartSec + 0.5;
          const otherWallSec = clip.segments
            .filter((s) => s !== bodySeg && !droppedSet.has(s))
            .reduce(
              (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / speed),
              0,
            );
          const maxBodyEnd = bodySrc ? bodySrc.bodyEndSec : bodySeg.trimEndSec;
          const maxBySoft = bodySeg.trimStartSec + Math.max(0, (softUpperSec - otherWallSec) * speed);
          const effectiveMaxEnd = Math.min(maxBodyEnd, maxBySoft);
          const collidesBodyEnd = (endSec: number) =>
            session.clips.some((other) => {
              if (other.no === clip.no) return false;
              const otherLast = [...other.segments].reverse().find((s) => s.role !== "outro");
              return Boolean(
                otherLast &&
                  otherLast.sourceId === bodySeg.sourceId &&
                  Math.abs(otherLast.trimEndSec - endSec) < 7.0,
              );
            });
          const totalForEnd = (endSec: number) => otherWallSec + (endSec - bodySeg.trimStartSec) / speed;

          const cand = (clip.candidateEndings ?? [])
            .filter(
              (ce) =>
                ce.sourceId === bodySeg.sourceId &&
                ce.endSec > bodySeg.trimStartSec + 15 &&
                ce.endSec <= effectiveMaxEnd + 0.1 &&
                !overlapsFlashHook(ce.endSec) &&
                !collidesBodyEnd(ce.endSec),
            )
            .map((ce) => ({ ce, tot: totalForEnd(ce.endSec) }))
            .filter((x) => x.tot >= hardMinSec - 0.5 && x.tot <= softUpperSec + 0.5)
            .sort((a, b) => b.ce.score - a.ce.score)[0];

          let chosenEndSec: number | null = cand ? cand.ce.endSec : null;
          let chosenText: string | undefined = cand?.ce.text;
          if (chosenEndSec === null) {
            const neededBodyRaw = Math.max(20, (hardMinSec - otherWallSec) * speed);
            const maxBodyRaw = Math.max(neededBodyRaw, (softUpperSec - otherWallSec) * speed);
            const availRaw = effectiveMaxEnd - bodySeg.trimStartSec;
            if (availRaw >= neededBodyRaw - 0.5) {
              const droppedRawDur = spliceSegs.reduce((a, s) => a + s.durationSec, 0);
              const targetRaw = Math.min(
                availRaw,
                Math.max(neededBodyRaw + 6, Math.min(maxBodyRaw, bodySeg.durationSec + droppedRawDur)),
              );
              const endSec = Math.round(Math.min(effectiveMaxEnd, bodySeg.trimStartSec + targetRaw) * 100) / 100;
              if (!collidesBodyEnd(endSec) && !overlapsFlashHook(endSec)) {
                chosenEndSec = endSec;
                chosenText = undefined;
              }
            }
          }

          if (chosenEndSec !== null) {
            const beforeDesc = `${bodySeg.sourceId}+${spliceSegs.map((s) => s.sourceId).join("+")}`;
            const oldEnd = bodySeg.trimEndSec;
            bodySeg.trimEndSec = chosenEndSec;
            bodySeg.durationSec = Math.round((chosenEndSec - bodySeg.trimStartSec) * 100) / 100;
            clip.segments = clip.segments.filter((s) => s.role !== "body_splice");
            clip.bodySourceIds = [bodySeg.sourceId];
            clip.midSpliceCount = 0;
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            if (chosenText) clip.endText = chosenText;
            clip.relayHops = [];
            const keptIds = new Set(clip.bodySourceIds);
            clip.candidateEndings = (clip.candidateEndings ?? [])
              .filter((ce) => keptIds.has(ce.sourceId))
              .map((ce) => ({
                ...ce,
                resultingTotalSec: Math.round(totalForEnd(ce.endSec) * 100) / 100,
              }));
            clip.origin = "user_edited";
            invalidateMashupClipAudioEvidence(clip, "audio evidence invalidated after splice-tail removal");
            repairDiffs.push({
              round: "oracle_repair",
              clipNo: clip.no,
              field: "midSplice",
              beforeValue: beforeDesc,
              afterValue: `${bodySeg.sourceId}(${bodySeg.trimStartSec.toFixed(1)}-${chosenEndSec.toFixed(1)}s 单源)`,
              reason: `一键修复剥离全部 ${spliceSegs.length} 个问题换源段，主源安全延伸补足时长`,
            });
            repairDiffs.push({
              round: "oracle_repair",
              clipNo: clip.no,
              field: "endAbsSec",
              beforeValue: `${bodySeg.sourceId}@${oldEnd.toFixed(2)}s`,
              afterValue: `${bodySeg.sourceId}@${chosenEndSec.toFixed(2)}s`,
              reason: "移除全部接力段后延伸主源正片至合法结尾",
            });
          }
        }
      }

      const hasDurBlock = clip.health.checks.some(
        (c) => c.gate === "duration_bounds" && c.status === "blocked",
      );
      if (hasDurBlock) {
        const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
        const validCand = (clip.candidateEndings ?? []).find(
          (ce) =>
            lastBody &&
            ce.sourceId === lastBody.sourceId &&
            ce.resultingTotalSec >= hardMinSec - 0.5 &&
            ce.resultingTotalSec <= softUpperSec + 0.5,
        );
        if (lastBody && validCand) {
          const oldEnd = lastBody.trimEndSec;
          lastBody.trimEndSec = validCand.endSec;
          lastBody.durationSec = Math.round((validCand.endSec - lastBody.trimStartSec) * 100) / 100;
          clip.endText = validCand.text;
          clip.origin = "user_edited";
          invalidateMashupClipAudioEvidence(clip, "audio evidence invalidated after repaired final boundary");
          repairDiffs.push({
            round: "oracle_repair",
            clipNo: clip.no,
            field: "endAbsSec",
            beforeValue: `${lastBody.sourceId}@${oldEnd.toFixed(2)}s`,
            afterValue: `${lastBody.sourceId}@${validCand.endSec.toFixed(2)}s`,
            reason: "一键修复切换至达标备选悬念尾",
          });
        }
      }

      const hasLoudBlock = clip.health.checks.some(
        (c) => c.gate === "loudness_jump" && c.status === "blocked",
      );
      if (hasLoudBlock) {
        const bodySeg = clip.segments.find((s) => s.role === "body");
        const bodySrc = bodySeg ? session.sources.find((s) => s.id === bodySeg.sourceId) : undefined;
        if (bodySrc && bodySrc.loudnessLufs !== null && bodySrc.loudnessLufs !== undefined) {
          const altHook = activeSources
            .filter(
              (s) =>
                s.id !== clip.hookSourceId &&
                s.effectiveOrientation === clip.orientation &&
                s.loudnessLufs !== null &&
                s.loudnessLufs !== undefined &&
                Math.abs(s.loudnessLufs - bodySrc.loudnessLufs!) <= 9.5,
            )
            .sort(
              (a, b) =>
                Math.abs((a.loudnessLufs ?? -13) - bodySrc.loudnessLufs!) -
                Math.abs((b.loudnessLufs ?? -13) - bodySrc.loudnessLufs!),
            )[0];
          if (altHook && clip.segments[0]?.role === "hook") {
            const hEnd = altHook.hasDistinctHook && altHook.hookEndSec >= 1.8 ? altHook.hookEndSec : Math.min(8, altHook.durationSec * 0.15);
            clip.hookSourceId = altHook.id;
            clip.hookDurationSec = Math.round(hEnd * 100) / 100;
            clip.hookText = altHook.hookText || altHook.fileName;
            clip.segments[0] = {
              role: "hook",
              sourceId: altHook.id,
              filePath: altHook.filePath,
              fileName: altHook.fileName,
              trimStartSec: 0,
              trimEndSec: clip.hookDurationSec,
              durationSec: clip.hookDurationSec,
              crop: altHook.activeCrop,
              sourceWidth: altHook.width,
              sourceHeight: altHook.height,
              gainDb: computeGainDbForSource(altHook.loudnessLufs),
            };
            const lufsMap = new Map<string, number | null>(
              session.sources.map((s) => [s.id, s.loudnessLufs ?? null]),
            );
            clip.segments = rebalanceClipSegmentGains(clip.segments, lufsMap);
            clip.origin = "user_edited";
            invalidateMashupClipAudioEvidence(clip, "audio evidence invalidated after fallback hook replacement");
            repairDiffs.push({
              round: "oracle_repair",
              clipNo: clip.no,
              field: "fallback",
              beforeValue: clip.hookSourceId,
              afterValue: altHook.id,
              reason: "一键修复切换响度更匹配的前贴源",
            });
          }
        }
      }

      await auditAndRepairMashupClips({
        clips: [clip],
        sources: session.sources,
        splicePoints: session.splicePoints,
        subtitlesBySourceId,
        audioBySourceId,
        hardMinSec,
        softUpperSec,
        diffs: repairDiffs,
        endingsBySource,
        checkVisualTail: true,
      });
    }

    clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    clip.durationCompliant =
      clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;
    // Fix Pass A：对改动的未锁条执行 reconcile + 刷新 endingHook/relayHops/endThumbDataUrl
    if (repairDiffs.length > 0) {
      reconcileClipsAfterPostProcessing(
        [clip],
        session.sources,
        subtitlesBySourceId,
        repairDiffs,
        session.plannerUsed,
        session.splicePoints ?? [],
        session.sources,
      );
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      const endChanged =
        repairDiffs.some((d) => d.field === "endAbsSec" || d.field === "midSplice") ||
        clip.health?.checks.some((c) => c.gate === "splice_continuity" && c.autoRepaired);
      if (endChanged) await refreshEndThumbForClip(clip);
    }
    session.healthSummary = summarizeBatchHealth(session.clips);
    refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
    session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
}

export async function repairAllMashupClipsHealth(
  sessionId: string,
  expectedRevision?: number,
): Promise<MashupPlanSessionDto> {
  const { session } = await withMashupSessionTransaction(sessionId, expectedRevision, async (session) => {
    // I2: 任何修复调用之前先对全部 locked 条目做深拷贝快照，事务末尾逐字节原样还原
    const lockedSnapshots = new Map<number, MashupClipDto>(
      session.clips.filter((c) => c.locked).map((c) => [c.no, JSON.parse(JSON.stringify(c)) as MashupClipDto] as const),
    );
    const targetNos = session.clips
      .filter((c) => !c.locked && c.health?.status !== "pass")
      .map((c) => c.no);
    for (const clipNo of targetNos) {
      await repairUnlockedMashupClipInTransaction(session, clipNo);
    }

    // 终检健康项修复后，Oracle/升级修复可能把多条成片收紧到同一个 src@bodyEnd 或跨源重合末句：
    // 在单事务内用已加载的字幕/音频包络统一做一次全批结尾防撞避让（locked 条目跳过且优先占位）。
    const effBounds = resolveEffectiveDurationBounds(session);
    const durBounds = effBounds.bounds;
    const hardMinSec = effBounds.hardMinSec;
    const softUpperSec = effBounds.softUpperSec;
    const { subtitlesBySourceId, audioBySourceId } = loadSessionAnalysisCache(session);
    // Fix Pass A：取最后一个非 outro/非 hook 段（3/4 素材接力的末尾接力段）的 sourceId + trimEndSec 对比
    const endSig = (c: MashupClipDto): string => {
      const last = [...c.segments].reverse().find((s) => s.role !== "outro" && s.role !== "hook");
      return last ? `${last.sourceId}@${last.trimEndSec.toFixed(2)}` : "none";
    };
    const beforeEnds = new Map<number, string>(session.clips.map((c) => [c.no, endSig(c)] as const));
    const resolveDiffs: CutMutationDiffDto[] = [];
    const warnings: string[] = [];
    resolvePostGateEndingCollisions({
      clips: session.clips,
      sources: session.sources,
      subtitlesBySourceId,
      audioBySourceId,
      hardMinSec,
      softUpperSec,
      diffs: resolveDiffs,
      warnings,
    });
    if (warnings.length > 0) {
      session.planWarnings = Array.from(new Set([...(session.planWarnings ?? []), ...warnings]));
    }

    // I6: 结尾避让改动了结尾的未锁定条目 —— 走统一 post-processing reconciler 刷新 endingHook / relayHops / 结尾真实台词，
    // 并重取片尾缩略图；锁定条目随后原样还原，不参与 reconcile。
    const changedUnlocked = session.clips.filter(
      (c) => !c.locked && beforeEnds.get(c.no) !== endSig(c),
    );
    if (changedUnlocked.length > 0) {
      reconcileClipsAfterPostProcessing(
        changedUnlocked,
        session.sources,
        subtitlesBySourceId,
        resolveDiffs,
        session.plannerUsed,
        session.splicePoints ?? [],
        session.sources,
      );
      for (const clip of changedUnlocked) {
        const last = [...clip.segments].reverse().find((s) => s.role !== "outro");
        if (!last || !fs.existsSync(last.filePath)) continue;
        const makeEpisode = (seg: MashupSegmentDto): EpisodeItemDto => ({
          episodeNum: 1, fileName: seg.fileName, filePath: seg.filePath,
          durationSec: Math.max(seg.trimEndSec + 1, 10), absStartSec: 0,
          width: seg.sourceWidth, height: seg.sourceHeight, fps: 30, hasAudio: true,
        });
        clip.endThumbDataUrl = await extractFrameThumbDataUrl(
          [makeEpisode(last)], Math.max(last.trimStartSec, last.trimEndSec - 1.2),
        ).catch(() => clip.endThumbDataUrl ?? null);
      }
    }

    // 统一刷新全批真实 originality（isEndingUnique）、healthSummary 与 validation，再保存返回；
    // mounted 锁定条目必须字节级冻结：把锁定条整对象原样还原，保证与进入本函数前完全一致。
    refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
    for (let i = 0; i < session.clips.length; i++) {
      const clip = session.clips[i];
      if (!clip.locked) continue;
      const snapshot = lockedSnapshots.get(clip.no);
      if (snapshot) session.clips[i] = JSON.parse(JSON.stringify(snapshot)) as MashupClipDto;
    }
    session.healthSummary = summarizeBatchHealth(session.clips);
    session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
  });
  return session;
}

export async function previewMashupClipAudio(input: {
  sessionId: string;
  clipNo: number;
  part: "hook_splice" | "mid_splice" | "end";
  hopIndex?: number;
}): Promise<PreviewClipAudioResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

  // Cross-splice real seamless preview: stitches 2.5s BEFORE seam + 2.5s AFTER seam so you hear the actual transition!
  const previewSpeedRatio =
    Number.isFinite(clip.dedupRecipe?.speedRatio) && clip.dedupRecipe.speedRatio > 0
      ? clip.dedupRecipe.speedRatio
      : 1.0;
  const previewUserVolumeGainDb = clip.userVolumeGainDb ?? 0;

  const stitchTwoAudioSlices = async (
    segA: MashupSegmentDto,
    aStart: number,
    aDur: number,
    segB: MashupSegmentDto,
    bStart: number,
    bDur: number,
    label: string,
    speedRatio = 1.0,
    userVolumeGainDb = 0,
  ): Promise<PreviewClipAudioResultDto> => {
    // M5: 渲染前先检查源文件存在性，缺失时抛出中文可读报错而非原样冒出 ffmpeg stderr
    if (!fs.existsSync(segA.filePath)) {
      throw new Error(`找不到混剪试听源文件：第 ${clip.no} 条 ${segA.role}（${segA.fileName}），路径不存在：${segA.filePath}`);
    }
    if (!fs.existsSync(segB.filePath)) {
      throw new Error(`找不到混剪试听源文件：第 ${clip.no} 条 ${segB.role}（${segB.fileName}），路径不存在：${segB.filePath}`);
    }

    const safeSpeedRatio = Number.isFinite(speedRatio) && speedRatio > 0 ? speedRatio : 1.0;
    const buildSliceAudioChain = (idx: number, seg: MashupSegmentDto): string => {
      const isOutro = seg.role === "outro";
      const segSpeed = isOutro ? 1.0 : safeSpeedRatio;
      // 与 mashup-renderer 音频链同一口径：有效增益 = 自动响度增益 + 用户音量微调（outro 不加用户偏移）
      const effectiveGainDb = computeEffectiveGainDb(seg.gainDb, isOutro ? 0 : userVolumeGainDb ?? 0);
      const chain = [
        `[${idx}:a]aresample=16000`,
        "aformat=sample_fmts=fltp:channel_layouts=mono",
      ];
      if (Math.abs(segSpeed - 1) >= 0.001) {
        const clampedSpeed = Math.max(0.5, Math.min(2.0, segSpeed));
        chain.push(`atempo=${clampedSpeed.toFixed(4)}`);
      }
      chain.push(`volume=${effectiveGainDb.toFixed(1)}dB`);
      return `${chain.join(",")}[a${idx}]`;
    };

    const wavBuf = await runFfmpegBuffer([
      "-v", "error",
      "-ss", Math.max(0, aStart).toFixed(3), "-t", Math.max(0.4, aDur).toFixed(3), "-i", segA.filePath,
      "-ss", Math.max(0, bStart).toFixed(3), "-t", Math.max(0.4, bDur).toFixed(3), "-i", segB.filePath,
      "-filter_complex",
      `${buildSliceAudioChain(0, segA)};${buildSliceAudioChain(1, segB)};[a0][a1]concat=n=2:v=0:a=1[aout]`,
      "-map", "[aout]",
      "-c:a", "pcm_s16le",
      "-f", "wav",
      "pipe:1",
    ]);
    const speedA = segA.role === "outro" ? 1.0 : safeSpeedRatio;
    const speedB = segB.role === "outro" ? 1.0 : safeSpeedRatio;
    const outDurSec = Math.max(0.4, aDur) / speedA + Math.max(0.4, bDur) / speedB;
    return {
      audioDataUrl: `data:audio/wav;base64,${wavBuf.toString("base64")}`,
      durationSec: Math.round(outDurSec * 100) / 100,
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
      previewSpeedRatio,
      previewUserVolumeGainDb,
    );
  }

  if (input.part === "mid_splice") {
    // 3/4 素材多段接力：按 hopIndex 选第 N 个 body_splice 与其前一段；越界安全回退到首个 body_splice
    const spliceIdxs: number[] = [];
    for (let i = 1; i < clip.segments.length; i++) {
      const prev = clip.segments[i - 1];
      const next = clip.segments[i];
      if ((prev.role === "body" || prev.role === "body_splice") && next.role === "body_splice") spliceIdxs.push(i);
    }
    if (spliceIdxs.length === 0) {
      const fallbackIdx = clip.segments.findIndex((s) => s.role === "body_splice");
      if (fallbackIdx >= 0) spliceIdxs.push(fallbackIdx);
    }
    const wantedHop = Number.isInteger(input.hopIndex) && (input.hopIndex as number) >= 1 ? (input.hopIndex as number) : 1;
    const spliceIdx = spliceIdxs[wantedHop - 1] ?? spliceIdxs[0] ?? -1;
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
        `第 ${clip.no} 条 · 第 ${wantedHop} 棒换源试听（主源尾 ${aDur.toFixed(1)}s → 接力源头 ${bDur.toFixed(1)}s）`,
        previewSpeedRatio,
        previewUserVolumeGainDb,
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
    label: `第 ${clip.no} 条 · 悬念收尾试听（末 ${snip.durationSec.toFixed(1)}s）`,
  };
}

export async function previewMashupClipVideo(input: {
  sessionId: string;
  clipNo: number;
  part: "hook_splice" | "mid_splice" | "end";
  hopIndex?: number;
}): Promise<PreviewClipVideoResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);
  return renderMashupTransitionPreviewMp4({ clip, part: input.part, hopIndex: input.hopIndex });
}
