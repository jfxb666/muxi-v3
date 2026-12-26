import fs from "node:fs";
import type {
  EpisodeItemDto,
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
  buildSnappedHookExcerpt,
  scoreHookExcerptSalience,
} from "./mashup-candidate-pools";
import { evaluateHookToBodyLink, isRejectedHookToBodyBridge, areMashupEndingsColliding } from "./mashup-chain-solver";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeOriginalityScore,
  computeWallClockDurationSec,
  refreshMashupClipOriginality,
  resolvePostGateEndingCollisions,
  validateMashupPlan,
} from "./mashup-planner";
import { clampUserVolumeOffsetDb, rebalanceClipSegmentGains } from "./mashup-policy";
import { findRealEndTextForSegment } from "./mashup-seam-gate";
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

  // 1) 真实 endText：从缓存字幕提取，无字幕时标诚实占位而非保留旧结尾
  if (lastBody) {
    const subs = subtitlesBySourceId.get(lastBody.sourceId) ?? [];
    if (subs.length > 0) {
      clip.endText = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
    } else {
      clip.endText = "人工修改后结尾（无字幕索引可提取真实末句）";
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

  const durBounds = {
    minDurationSec: session.minDurationSec,
    maxDurationSec: session.maxDurationSec,
    softMaxOverrunSec: session.softMaxOverrunSec ?? 20,
  };
  const softUpperSec = durBounds.maxDurationSec + durBounds.softMaxOverrunSec;
  const cache = loadSessionAnalysisCache(session);

  // Update affected clip segments
  for (const clip of session.clips) {
    let touched = false;
    for (const seg of clip.segments) {
      if (seg.sourceId !== src.id) continue;
      touched = true;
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
    if (touched || !clip.health) {
      refreshMashupClipDurationHealthSync(clip, durBounds.minDurationSec, softUpperSec);
    }
    if (touched) {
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
            isFlashForward: clip.hookOrigin === "local_flash_forward" || clip.hookOrigin === "ai_flash_forward",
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
    const durBounds = {
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      softMaxOverrunSec: session.softMaxOverrunSec ?? 20,
    };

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
      reconcileUserEditedClip(clip, session, cache);
    } else {
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    }
    clip.durationCompliant =
      clip.totalDurationSec >= durBounds.minDurationSec - 0.5 &&
      clip.totalDurationSec <= durBounds.maxDurationSec + durBounds.softMaxOverrunSec + 0.5;

    const hasStructuralChange = structuralEdit || input.outroId !== undefined || input.depthMode !== undefined;
    if (hasStructuralChange || !clip.health) {
      await auditAndRepairMashupClips({
        clips: [clip],
        sources: session.sources,
        splicePoints: session.splicePoints,
        subtitlesBySourceId: cache.subtitlesBySourceId,
        audioBySourceId: cache.audioBySourceId,
        hardMinSec: durBounds.minDurationSec,
        softUpperSec: durBounds.maxDurationSec + durBounds.softMaxOverrunSec,
        diffs: [],
        checkVisualTail: false,
        skipAudioDecode: true,
      });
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

    const durBounds = {
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      softMaxOverrunSec: session.softMaxOverrunSec ?? 20,
    };
    const hardMinSec = durBounds.minDurationSec;
    const softUpperSec = durBounds.maxDurationSec + durBounds.softMaxOverrunSec;

    const activeSources = session.sources.filter((s) => !s.isDuplicateOfId);
    // I12: 优先使用 session 中持久化的 analysisFingerprint 与 analysisSourceEpisodeMap 读缓存
    const { subtitlesBySourceId, audioBySourceId } = loadSessionAnalysisCache(session);

    await auditAndRepairMashupClips({
      clips: [clip],
      sources: session.sources,
      splicePoints: session.splicePoints,
      subtitlesBySourceId,
      audioBySourceId,
      hardMinSec,
      softUpperSec,
      diffs: [],
      checkVisualTail: true,
    });

    // Escalated single-clip repair when still blocked on splice or duration
    if (clip.health?.status === "blocked") {
      const hasSpliceBlock = clip.health.checks.some(
        (c) => c.gate === "splice_continuity" && c.status === "blocked",
      );
      if (hasSpliceBlock) {
        const spliceIdx = clip.segments.findIndex((s) => s.role === "body_splice");
        const bodySeg = clip.segments.find((s) => s.role === "body");
        if (spliceIdx >= 0 && bodySeg) {
          const bodySrc = session.sources.find((s) => s.id === bodySeg.sourceId);
          clip.segments.splice(spliceIdx, 1);
          if (bodySrc) {
            bodySeg.trimEndSec = Math.min(bodySrc.bodyEndSec, Math.max(bodySeg.trimEndSec, bodySeg.trimStartSec + hardMinSec));
            bodySeg.durationSec = Math.round((bodySeg.trimEndSec - bodySeg.trimStartSec) * 100) / 100;
          }
          clip.bodySourceIds = [bodySeg.sourceId];
          clip.midSpliceCount = 0;
          clip.origin = "user_edited";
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
          lastBody.trimEndSec = validCand.endSec;
          lastBody.durationSec = Math.round((validCand.endSec - lastBody.trimStartSec) * 100) / 100;
          clip.endText = validCand.text;
          clip.origin = "user_edited";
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
        diffs: [],
        checkVisualTail: true,
      });
    }

    clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    clip.durationCompliant =
      clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;
    session.healthSummary = summarizeBatchHealth(session.clips);
    refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
    session.validation = validateMashupPlan(session.clips, session.sources, durBounds);
}

export async function repairAllMashupClipsHealth(
  sessionId: string,
  expectedRevision?: number,
): Promise<MashupPlanSessionDto> {
  const { session } = await withMashupSessionTransaction(sessionId, expectedRevision, async (session) => {
    const targetNos = session.clips
      .filter((c) => !c.locked && c.health?.status !== "pass")
      .map((c) => c.no);
    for (const clipNo of targetNos) {
      await repairUnlockedMashupClipInTransaction(session, clipNo);
    }

    // 终检健康项修复后，Oracle/升级修复可能把多条成片收紧到同一个 src@bodyEnd 或跨源重合末句：
    // 在单事务内用已加载的字幕/音频包络统一做一次全批结尾防撞避让（locked 条目跳过且优先占位）。
    const durBounds = {
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      softMaxOverrunSec: session.softMaxOverrunSec ?? 20,
    };
    const hardMinSec = durBounds.minDurationSec;
    const softUpperSec = durBounds.maxDurationSec + durBounds.softMaxOverrunSec;
    const { subtitlesBySourceId, audioBySourceId } = loadSessionAnalysisCache(session);
    resolvePostGateEndingCollisions({
      clips: session.clips,
      sources: session.sources,
      subtitlesBySourceId,
      audioBySourceId,
      hardMinSec,
      softUpperSec,
      diffs: [],
    });

    // 统一刷新全批真实 originality（isEndingUnique）、healthSummary 与 validation，再保存返回；
    // mounted 锁定条目必须字节级冻结：唯一性按全批（含锁定条）判定后，把锁定条的 originality 原样还原。
    const lockedOriginality = new Map(
      session.clips.filter((c) => c.locked).map((c) => [c.no, c.originality] as const),
    );
    refreshMashupClipOriginality(session.clips, session.sources, session.plannerUsed);
    for (const clip of session.clips) {
      if (!clip.locked) continue;
      const snapshot = lockedOriginality.get(clip.no);
      if (snapshot) clip.originality = snapshot;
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
}): Promise<PreviewClipAudioResultDto> {
  const session = loadMashupSession(input.sessionId);
  if (!session) throw new Error("找不到混剪会话");
  const clip = session.clips.find((c) => c.no === input.clipNo);
  if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

  // Cross-splice real seamless preview: stitches 2.5s BEFORE seam + 2.5s AFTER seam so you hear the actual transition!
  const stitchTwoAudioSlices = async (
    segA: MashupSegmentDto,
    aStart: number,
    aDur: number,
    segB: MashupSegmentDto,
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
