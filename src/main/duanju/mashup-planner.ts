import type {
  AssetBankEntryDto,
  BatchHealthSummaryDto,
  CutMutationDiffDto,
  ClipHealthCheckItemDto,
  MashupAiQualityMode,
  MashupClipDto,
  MashupDepthMode,
  MashupDirectorReportDto,
  MashupDurationMode,
  MashupMidSplicePointDto,
  MashupOrientationMode,
  MashupOutroSelectionMode,
  MashupSourceItemDto,
  MashupSplicePolicy,
  MashupValidationSummaryDto,
  OutroItemDto,
  PublishedFingerprintRecordDto,
} from "../../shared/duanju-ipc";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { resolveAiRouteCandidates } from "./ai-provider-registry";
import { auditAndRepairMashupClips, buildHealthReport, summarizeBatchHealth } from "./clip-quality-oracle";
import {
  buildBodyArcsForGroup,
  buildEndingPoolBySource,
  cleanTailSpeechEnd,
  buildHookPoolForGroup,
  evaluateEndingCliffhanger,
  snapEndingToLastSpeechRun,
  targetCanvasFor,
  type EndingCandidate,
} from "./mashup-candidate-pools";
import {
  buildRelayHopsForClip,
  computeDirectorQualityScore,
  computeOriginalityScore,
  areMashupEndingsColliding,
  evaluateHookToBodyLink,
  isFlashForwardHookSeg,
  isRejectedHookToBodyBridge,
  matchPublishedMashupSig,
  solveMashupMatrixForGroup,
} from "./mashup-chain-solver";
import {
  applyCriticReviewsToClips,
  applyScreenwriterAnnotationsToSources,
  runDirectorCriticAgent,
  runScreenwriterAgent,
  type ScreenwriterAiJson,
} from "./mashup-director-agents";
import {
  auditMashupClipsOnRawPcm,
  verifyAlternatePcmEnding,
  findRealEndTextForSegment,
  normalizeTextSimple,
  sanitizeClipJoinSeams,
  snapClipSeamsToAvoidFlashFrames,
  textOverlapRatio,
  invalidateMashupClipAudioEvidence,
} from "./mashup-seam-gate";
import { computeWallClockDurationSec } from "./mashup-policy";
import type { SubtitleLine } from "./subtitle-extractor";

type MashupClipAudio = Pick<MashupClipDto, "audioCheckStatus" | "audioCheckOk">;

/** 历史记录只有布尔值，无法证明尾点已经实测。 */
export function classifyMashupClipAudio(clip: MashupClipAudio): "pass" | "failed" | "unverified" | "legacy" {
  if (clip.audioCheckStatus === undefined) return "legacy";
  if (clip.audioCheckStatus === "unverified") return "unverified";
  return clip.audioCheckStatus === "pass" && clip.audioCheckOk === true ? "pass" : "failed";
}

export function isMashupClipAudioVerified(clip: MashupClipAudio): boolean {
  return classifyMashupClipAudio(clip) === "pass";
}

export interface EffectiveDurationBounds {
  durationMode: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec: number;
  softMaxOverrunSec: number;
  rawMinSec: number;
  rawMaxSec: number;
  hardMinSec: number;
  softUpperSec: number;
  /** 可直接传给 validateMashupPlan 的时长边界 */
  bounds: { minDurationSec: number; maxDurationSec: number; softMaxOverrunSec: number };
}

/**
 * I3: 统一有效时长边界解析（planner / Oracle / 所有 clip-mutations 共用同一套算法）：
 * - strict_range（默认）：[minDurationSec, max(minDurationSec+15, maxDurationSec)]，上界再 + softMaxOverrunSec 缓冲；
 * - target_exact：targetDurationSec ± durationToleranceSec，上界再 + softMaxOverrunSec 缓冲。
 * 返回的 hardMinSec / softUpperSec 与历史四舍五入行为保持一致。
 */
export function resolveEffectiveDurationBounds(input: {
  durationMode?: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec?: number;
  minDurationSec: number;
  maxDurationSec: number;
  softMaxOverrunSec?: number;
}): EffectiveDurationBounds {
  const durationMode: MashupDurationMode = input.durationMode ?? "strict_range";
  const softMaxOverrunSec = input.softMaxOverrunSec ?? 20;
  const durationToleranceSec = input.durationToleranceSec ?? 15;
  const hasTarget =
    typeof input.targetDurationSec === "number" &&
    Number.isFinite(input.targetDurationSec) &&
    input.targetDurationSec > 0;
  const isExact = durationMode === "target_exact" && hasTarget;
  // 下界不得低于 minDurationSec（与 HEAD/规划器其他入口保持一致，避免 target_exact 目标偏小时突破最短时长红线）
  const rawMinSec = isExact ? Math.max(input.minDurationSec, input.targetDurationSec! - durationToleranceSec) : input.minDurationSec;
  const rawMaxSec = isExact
    ? Math.max(rawMinSec, input.targetDurationSec! + durationToleranceSec)
    : Math.max(rawMinSec + 15, input.maxDurationSec);
  const hardMinSec = Math.round(rawMinSec);
  const softUpperSec = Math.round(rawMaxSec + softMaxOverrunSec);
  return {
    durationMode,
    ...(isExact && hasTarget ? { targetDurationSec: input.targetDurationSec } : {}),
    durationToleranceSec,
    softMaxOverrunSec,
    rawMinSec,
    rawMaxSec,
    hardMinSec,
    softUpperSec,
    bounds: {
      minDurationSec: hardMinSec,
      maxDurationSec: rawMaxSec,
      softMaxOverrunSec,
    },
  };
}

/**
 * Post-processing reconciliation: sync clip metadata after all gates and repairs.
 * Refreshes bodyLeadText / hookTailText, appends repair notes, recalculates originality.
 */
export function reconcileClipsAfterPostProcessing(
  clips: MashupClipDto[],
  sources: MashupSourceItemDto[],
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  diffs: CutMutationDiffDto[],
  plannerUsed: "local_rules" | "cloud_ai",
  splicePoints: MashupMidSplicePointDto[] = [],
  groupSources: MashupSourceItemDto[] = sources,
): void {
  const srcById = new Map(sources.map((s) => [s.id, s]));

  for (const clip of clips) {
    // Fix Pass A：locked 条目字节级冻结 —— reconcile 绝不改写其任何字段
    if (clip.locked) continue;
    const hookSeg = clip.segments.find((s) => s.role === "hook");
    const bodySeg = clip.segments.find((s) => s.role === "body");
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    // Fix Pass A（Critical）：进入重算前记录 AI Critic 的 weak 判定与证据，重算后必须保留/重施加（不被洗白）
    const prevBridge = clip.hookToBodyBridge;
    const prevBridgeHasCriticMark = Boolean(
      prevBridge &&
        (prevBridge.logicEvidence?.includes("AI 终审") ||
          prevBridge.riskNote?.includes("AI 终审") ||
          prevBridge.detail?.includes("AI终审") ||
          prevBridge.detail?.includes("AI 终审")),
    );
    const criticWeakBeforeReconcile = Boolean(prevBridge?.coherenceLevel === "weak" && prevBridgeHasCriticMark);
    const prevCriticRiskNote = prevBridge?.riskNote;
    const prevCriticEvidence = prevBridge?.logicEvidence;
    const prevCriticDetail = prevBridge?.detail;

    // Refresh real bodyLeadText from final segments
    if (bodySeg) {
      const bodyLeadLines = (subtitlesBySourceId.get(bodySeg.sourceId) ?? [])
        .filter((l) => l.absStartSec >= bodySeg.trimStartSec - 0.3 && l.absStartSec <= bodySeg.trimStartSec + 10)
        .slice(0, 2);
      clip.bodyLeadText = bodyLeadLines.map((l) => l.text.trim()).join(" ").slice(0, 80);
    }

    // Refresh hookTailText and update bridge
    if (hookSeg && clip.hookToBodyBridge) {
      const hookTailLines = (subtitlesBySourceId.get(hookSeg.sourceId) ?? [])
        .filter((l) => l.absEndSec >= hookSeg.trimEndSec - 4.0 && l.absStartSec <= hookSeg.trimEndSec + 0.3)
        .slice(-2);
      clip.hookToBodyBridge.hookTailText = hookTailLines.map((l) => l.text.trim()).join(" ").slice(0, 80);
      if (bodySeg) {
        clip.hookToBodyBridge.bodyLeadText = clip.bodyLeadText ?? "";
      }
    }

    // I2: 所有边界变化（含 startAbsSec）都触发完整同步重算
    const clipDiffs = diffs.filter(
      (d) =>
        d.clipNo === clip.no &&
        ["critic_repair", "oracle_repair", "seam_dedup", "audio_gate", "gate_round"].some((r) => d.round.startsWith(r)),
    );
    const hasStructuralChange = clipDiffs.some(
      (d) =>
        d.field === "midSplice" ||
        d.field === "endAbsSec" ||
        d.field === "startAbsSec" ||
        d.round.startsWith("critic_repair") ||
        d.round.startsWith("oracle_repair"),
    );

    if (hasStructuralChange) {
      // 1) 统一重算 hookDurationSec / totalDurationSec
      if (hookSeg) clip.hookDurationSec = Math.round((hookSeg.trimEndSec - hookSeg.trimStartSec) * 100) / 100;
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);

      // 2) 重算 candidateEndings[i].resultingTotalSec（以最终 hook/outro 为基准）
      const outroDur = clip.segments.filter((s) => s.role === "outro").reduce((a, s) => a + s.durationSec, 0);
      const hookOut = (clip.hookDurationSec ?? 0) / clip.dedupRecipe.speedRatio;
      if (clip.candidateEndings) {
        for (const ce of clip.candidateEndings) {
          const candidateSeg = [...clip.segments].reverse().find(
            (s) => s.role !== "outro" && s.role !== "hook" && s.sourceId === ce.sourceId,
          );
          if (candidateSeg && bodySeg) {
            const candidateIdx = clip.segments.indexOf(candidateSeg);
            const bodyIdx = clip.segments.indexOf(bodySeg);
            const precedingRawSec = clip.segments.slice(bodyIdx, candidateIdx)
              .reduce((sum, s) => sum + (s.trimEndSec - s.trimStartSec), 0);
            ce.resultingTotalSec = Math.round(
              (hookOut + (precedingRawSec + ce.endSec - candidateSeg.trimStartSec) /
                clip.dedupRecipe.speedRatio + outroDur) * 100,
            ) / 100;
          }
        }
      }

      // Re-evaluate the bridge from final segment boundaries, not stale pre-gate facts.
      if (hookSeg && bodySeg) {
        const hookSrc = srcById.get(hookSeg.sourceId);
        const bodySrc = srcById.get(bodySeg.sourceId);
        if (hookSrc && bodySrc) {
          const link = evaluateHookToBodyLink({
            hook: {
              id: `post_${hookSrc.id}_${hookSeg.trimStartSec.toFixed(1)}`,
              source: hookSrc,
              trimStart: hookSeg.trimStartSec,
              trimEnd: hookSeg.trimEndSec,
              category: "终检前贴",
              origin: clip.hookOrigin ?? "source_opening_fallback",
              isTruePreRoll: clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank",
              text: clip.hookText,
              score: 7,
              reason: "终检同步",
              isFlashForward: isFlashForwardHookSeg(clip, hookSeg, sources),
              ...(hookSrc.storyEntryGroup ? { bestEntryGroup: hookSrc.storyEntryGroup } : {}),
            },
            body: bodySrc,
            arcStartSec: bodySeg.trimStartSec,
            subtitlesBySourceId,
            splicePoints,
            groupSources,
          });
          clip.hookToBodyBridge = link.bridge;
          if (criticWeakBeforeReconcile) {
            // 重施加 Critic weak：即便 Oracle/seam 终检重算出 acceptable/strong，也必须保留弱咬合结论
            const b = clip.hookToBodyBridge;
            b.coherenceLevel = "weak";
            b.coherenceScore = Math.min(b.coherenceScore ?? 45, 45);
            const criticRisk = prevCriticRiskNote?.trim();
            if (criticRisk && !b.riskNote?.includes(criticRisk)) {
              b.riskNote = b.riskNote?.trim() ? `${b.riskNote}；${criticRisk}` : criticRisk;
            }
            const criticEv = prevCriticEvidence?.trim();
            if (criticEv && !b.logicEvidence?.includes(criticEv)) {
              b.logicEvidence = b.logicEvidence?.trim() ? `${b.logicEvidence}；${criticEv}` : criticEv;
            } else if (criticEv) {
              b.logicEvidence = criticEv;
            }
            const criticDetailPart = prevCriticDetail?.trim();
            if (criticDetailPart?.includes("AI终审") && !b.detail.includes(criticDetailPart)) {
              b.detail = `${b.detail}；${criticDetailPart}`;
            }
            if (clip.directorQuality) {
              const dq = clip.directorQuality;
              const recomputed =
                dq.hookIntegrity +
                dq.narrativeCoherence +
                dq.cliffhangerTension +
                dq.avSmoothness +
                dq.durationCompliance;
              dq.totalScore = Math.min(78, recomputed);
              dq.level = dq.totalScore >= 64 ? "medium" : "low";
            }
          }
          if (link.reject) {
            const check: ClipHealthCheckItemDto = {
              gate: "source_integrity",
              label: "前贴→正片衔接",
              status: "blocked",
              metric: link.bridge.label,
              message: link.bridge.riskNote || link.bridge.detail,
            };
            const checks = clip.health?.checks.map((c) => ({ ...c })) ?? [];
            const existing = checks.findIndex((c) => c.gate === "source_integrity" && c.label === "前贴→正片衔接");
            if (existing >= 0) checks[existing] = check;
            else checks.push(check);
            clip.health = buildHealthReport(checks);
          }
          const criticBridgeNote = clip.criticNote?.includes("AI终审：") ? clip.criticNote : undefined;
          if (criticBridgeNote && !link.bridge.detail.includes(criticBridgeNote)) {
            clip.hookToBodyBridge.detail = `${link.bridge.detail}；${criticBridgeNote}`;
          }
        }
      }

      // Append reconciliation note
      const repairNotes = clipDiffs
        .filter((d) => d.round.startsWith("critic_repair") || d.round.startsWith("oracle_repair"))
        .map((d) => d.reason)
        .slice(0, 2);
      if (repairNotes.length > 0) {
        clip.whyThisCombo = `${clip.whyThisCombo}【终检同步】${repairNotes.join("；")}`;
      }

      // 4) 重算 originality（真实尾点分布）
      const recipe = clip.dedupRecipe;
      const bodySources = clip.bodySourceIds;
      const primaryBodySeg = clip.segments.find((s) => s.role === "body");
      const primaryBodySrc = primaryBodySeg ? srcById.get(primaryBodySeg.sourceId) : undefined;
      const hookSrcObj = srcById.get(clip.hookSourceId);
      const bodyQualityTier = primaryBodySrc?.qualityTier ?? "medium";
      const ctaStripped = primaryBodySrc?.ctaDetected ?? false;
      const blackBarFixed = Boolean(primaryBodySrc?.activeCrop || hookSrcObj?.activeCrop);
      const thisEndSec = lastBody?.trimEndSec ?? 0;
      const thisEndSrc = lastBody?.sourceId ?? "";
      const sameEndCount = clips.filter((other) => {
        if (other.no === clip.no) return false;
        const oLast = [...other.segments].reverse().find((s) => s.role !== "outro");
        return Boolean(oLast && areMashupEndingsColliding(
          { sourceId: thisEndSrc, endSec: thisEndSec, quote: clip.endText },
          { sourceId: oLast.sourceId, endSec: oLast.trimEndSec, quote: other.endText },
        ));
      }).length;

      clip.originality = computeOriginalityScore({
        hookSourceId: clip.hookSourceId,
        bodySourceIds: bodySources,
        midSpliceCount: clip.midSpliceCount,
        ctaStrippedOnBody: ctaStripped,
        hasOwnOutro: Boolean(clip.outroId),
        recipe,
        bodyQualityTier,
        blackBarFixed,
        isLongMinedFlashHook: clip.hookOrigin === "ai_flash_forward" || clip.hookOrigin === "local_flash_forward",
        isEndingUnique: sameEndCount === 0,
        isAiDriven: plannerUsed === "cloud_ai",
      });

      // Fix Pass A：先刷新 endingHook（含结尾文本与 endingHook 不一致时的同步），再用 endingHook.score 作为 endingScore
      const endChangedPre = clipDiffs.some((d) => d.field === "endAbsSec" || d.field === "midSplice");
      const endPlaceholderPre = isPlaceholderEndingQuote(clip.endText);
      const endingMismatchPre = Boolean(
        clip.endingHook &&
          normalizeTextSimple(clip.endingHook.endLineText) !== normalizeTextSimple(clip.endText),
      );
      if (lastBody && (endChangedPre || endPlaceholderPre || !clip.endingHook || endingMismatchPre)) {
        refreshClipEndingIdentity(clip, subtitlesBySourceId, endChangedPre || endPlaceholderPre);
      }

      // 5) 完整重算 directorQuality（含 durationCompliance / narrativeCoherence / totalScore / level）
      if (clip.directorQuality) {
        const hookScore = Math.min(10, (clip.originality.totalScore / 100) * 10 + 2);
        const endingScore =
          typeof clip.endingHook?.score === "number" && Number.isFinite(clip.endingHook.score)
            ? clip.endingHook.score
            : Math.min(10, 6.5 + clip.originality.totalScore / 40);
        clip.directorQuality = computeDirectorQualityScore({
          hookScore,
          hookDurationSec: clip.hookDurationSec ?? 0,
          endingScore,
          hasDistinctHook: Boolean(hookSrcObj?.hasDistinctHook || clip.hookOrigin?.includes("flash_forward")),
          entryMatched: clip.hookToBodyBridge?.relation === "entry_group_matched",
          // Fix Pass A：遍历全部接力棒 (body|body_splice) → body_splice；找不到匹配 splicePoints 时用保守值 0.15
          speedDeltaMax: Math.max(0, ...clip.segments.flatMap((seg, idx, segs) => {
            if ((seg.role !== "body" && seg.role !== "body_splice") || segs[idx + 1]?.role !== "body_splice") return [];
            const next = segs[idx + 1];
            const matched = splicePoints
              .filter((sp) =>
                ((sp.sourceIdA === seg.sourceId && sp.sourceIdB === next.sourceId) ||
                  (sp.sourceIdB === seg.sourceId && sp.sourceIdA === next.sourceId)) &&
                Math.abs((sp.sourceIdA === seg.sourceId ? sp.timeA : sp.timeB) - seg.trimEndSec) <= 3,
              )
              .map((sp) => sp.speedRatioDelta ?? 0);
            return matched.length > 0 ? matched : [0.15];
          })),
          bodyQualityTier,
          durationCompliant: clip.durationCompliant ?? false,
          aiDriven: plannerUsed === "cloud_ai",
          hasBridgeRisk: Boolean(clip.hookToBodyBridge?.riskNote),
          isTruePreRoll: clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank",
        });
        if (clip.midSpliceCount === 0 && clipDiffs.some((d) => d.field === "midSplice")) {
          clip.directorQuality.notes.push("换源已被终检移除，改为单源连续");
        }
        // 6) 重算 aiScore
        clip.aiScore = Math.round(Math.min(9.9, Math.max(5.0, (hookScore + endingScore) / 2)) * 10) / 10;
      }
    }

    // Refresh endText + endingHook only when the end was actually changed by repairs, when it's a placeholder,
    // or when endingHook.endLineText 与 clip.endText 不一致（如 Critic cleanedEndText / 人工纠错）
    const endChanged = clipDiffs.some((d) => d.field === "endAbsSec" || d.field === "midSplice");
    const endIsPlaceholder = isPlaceholderEndingQuote(clip.endText);
    const endingHookMismatch = Boolean(
      clip.endingHook &&
        normalizeTextSimple(clip.endingHook.endLineText) !== normalizeTextSimple(clip.endText),
    );
    if (lastBody && (endChanged || endIsPlaceholder || !clip.endingHook || endingHookMismatch)) {
      refreshClipEndingIdentity(clip, subtitlesBySourceId, endChanged || endIsPlaceholder);
    }
    if (criticWeakBeforeReconcile && clip.hookToBodyBridge) {
      clip.hookToBodyBridge.coherenceLevel = "weak";
      clip.hookToBodyBridge.coherenceScore = Math.min(clip.hookToBodyBridge.coherenceScore ?? 45, 45);
      const criticRisk = prevCriticRiskNote?.trim();
      if (criticRisk && !clip.hookToBodyBridge.riskNote?.includes(criticRisk)) {
        clip.hookToBodyBridge.riskNote = clip.hookToBodyBridge.riskNote?.trim()
          ? `${clip.hookToBodyBridge.riskNote}；${criticRisk}`
          : criticRisk;
      }
      if (clip.directorQuality) {
        const dq = clip.directorQuality;
        if (dq.totalScore > 78) dq.totalScore = 78;
        if (dq.level === "high") dq.level = "medium";
      }
    }

    // v2.3: refresh real relay hops for every relay seam (1-hop / 2-hop) after all structural repairs
    if (clip.segments.some((s) => s.role === "body_splice")) {
      const hops = buildRelayHopsForClip(clip, sources, subtitlesBySourceId, splicePoints);
      if (hops.length > 0) clip.relayHops = hops;
      else delete clip.relayHops;
    } else {
      delete clip.relayHops;
    }
  }
}

export {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  MASHUP_POLICY,
  pickBestOutroForOrientation,
  rebalanceClipSegmentGains,
} from "./mashup-policy";
export {
  sanitizeClipJoinSeams,
  snapClipSeamsToAvoidFlashFrames,
} from "./mashup-seam-gate";
export {
  buildEndingHookForClip,
  buildRelayHopsForClip,
  computeDirectorQualityScore,
  computeOriginalityScore,
  areMashupEndingsColliding,
} from "./mashup-chain-solver";
export type { AiStepOutcome } from "./mashup-director-agents";

/**
 * 多源爆款混剪编排总控（MashupPlanner）：
 * 串联 4 个独立深模块与 1 个独立体检官：
 * 1. MashupDirectorAgents（首席编剧 AI + Critic 终审自修）；
 * 2. MashupCandidatePools（前贴池 + 悬念尾池 + 长合集错峰起播点）；
 * 3. MashupChainSolver（严格时长红线 + 兼容换源接力 + 唯一结尾矩阵求解）；
 * 4. MashupSeamGate（跨接缝防重句 + 防闪帧吸附 + 04 原片 PCM 三轮音频闸门）；
 * 5. ClipQualityOracle（5 大原始信号独立体检与自动修复）。
 */

export function refreshMashupClipOriginality(
  clips: MashupClipDto[],
  sources: MashupSourceItemDto[],
  plannerUsed: "local_rules" | "cloud_ai" = "local_rules",
): void {
  const srcById = new Map(sources.map((s) => [s.id, s]));
  for (const clip of clips) {
    // Fix Pass A：locked 条目字节级冻结，不参与 originality 重算
    if (clip.locked) continue;
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    if (!lastBody) continue;
    const unique = !clips.some((other) => {
      if (other === clip || other.no === clip.no) return false;
      const otherEnd = [...other.segments].reverse().find((s) => s.role !== "outro");
      return otherEnd && areMashupEndingsColliding(
        { sourceId: lastBody.sourceId, endSec: lastBody.trimEndSec, quote: clip.endText },
        { sourceId: otherEnd.sourceId, endSec: otherEnd.trimEndSec, quote: other.endText },
      );
    });
    const bodySrc = srcById.get(clip.bodySourceIds[0]);
    clip.originality = computeOriginalityScore({
      hookSourceId: clip.hookSourceId,
      bodySourceIds: clip.bodySourceIds,
      midSpliceCount: clip.midSpliceCount,
      ctaStrippedOnBody: Boolean(bodySrc?.ctaDetected),
      hasOwnOutro: Boolean(clip.outroId),
      recipe: clip.dedupRecipe,
      bodyQualityTier: bodySrc?.qualityTier ?? "medium",
      blackBarFixed: Boolean(bodySrc?.activeCrop || srcById.get(clip.hookSourceId)?.activeCrop),
      isLongMinedFlashHook: clip.hookOrigin === "ai_flash_forward" || clip.hookOrigin === "local_flash_forward",
      isEndingUnique: unique,
      isAiDriven: plannerUsed === "cloud_ai",
    });
  }
}

const ENDING_PLACEHOLDER_QUOTES = new Set([
  "悬念自然收尾",
  "正片自然收尾",
  "人工修改后结尾（无字幕索引可提取真实末句）",
]);

export function isPlaceholderEndingQuote(quote: string | undefined | null): boolean {
  const t = (quote ?? "").trim();
  return !t || ENDING_PLACEHOLDER_QUOTES.has(t) || /^人工修改后结尾/.test(t);
}

/**
 * I1: 统一结尾身份 helper —— 同时核对「当前末段最后一条真实字幕」与「clip.endText 非占位文本」，
 * 避免跨源末句冲突漏检/误报；并在结尾变化后立即刷新 clip.endText 与 clip.endingHook。
 */
export function refreshClipEndingIdentity(
  clip: MashupClipDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  forceEndRefresh = true,
): { endLineText: string; preLineText?: string } {
  const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
  if (!lastBody) return { endLineText: clip.endText || "悬念自然收尾" };
  const real = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
  const current = (clip.endText ?? "").trim();
  const currentValid = !isPlaceholderEndingQuote(current);
  const realValid = !isPlaceholderEndingQuote(real);
  let endLineText: string;
  if (forceEndRefresh || !currentValid) {
    if (realValid) {
      // 同句小纠错（Critic cleanedEndText / 人工微调）与真实末句高度重合时，保留更正的文本
      endLineText = currentValid && textOverlapRatio(current, real) >= 0.72 ? current : real;
    } else {
      endLineText = currentValid ? current : (current || "悬念自然收尾");
    }
  } else {
    endLineText = currentValid ? current : realValid ? real : "悬念自然收尾";
  }
  endLineText = endLineText.trim().slice(0, 72) || "悬念自然收尾";
  clip.endText = endLineText;

  const subsSorted = (subtitlesBySourceId.get(lastBody.sourceId) ?? [])
    .filter((l) => l.absEndSec - l.absStartSec <= 4.8)
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec);
  const tail = subsSorted.filter(
    (l) => l.absStartSec >= lastBody.trimEndSec - 12 && l.absEndSec <= lastBody.trimEndSec + 0.8,
  );
  const existing = clip.endingHook;
  const sameEnd = Boolean(
    existing && normalizeTextSimple(existing.endLineText) === normalizeTextSimple(endLineText),
  );
  const prevSubLine = tail.length >= 2 ? tail[tail.length - 2].text.trim() : undefined;
  const preLine = prevSubLine || (sameEnd ? existing?.preLineText : undefined);
  const aiInfo =
    sameEnd && existing && existing.score >= 8.2
      ? { score: existing.score, reason: existing.reason }
      : undefined;
  const hook = evaluateEndingCliffhanger(endLineText, preLine, aiInfo);
  if (sameEnd && existing) {
    if (!hook.preLineText && existing.preLineText) hook.preLineText = existing.preLineText;
    if (existing.score > hook.score) {
      hook.score = Math.round(Math.min(9.9, existing.score) * 10) / 10;
      hook.strength = hook.score >= 8.0 ? "strong" : hook.score >= 6.4 ? "medium" : "weak";
      // Fix Pass A：沿用高分旧结论时若类别仍是本地「自然句尾/偏平淡收尾」，同步改标 AI 精选悬念，避免强钩子配平淡类别
      const existingIsLocalFlat = existing.category === "自然句尾" || existing.category === "偏平淡收尾";
      if (existing.category) {
        hook.category = existingIsLocalFlat && hook.score >= 8.0 ? "AI 精选悬念" : existing.category;
      }
      if (existing.reason) hook.reason = existing.reason;
    }
  }
  clip.endingHook = hook;
  return { endLineText, ...(hook.preLineText ? { preLineText: hook.preLineText } : {}) };
}

function resolveClipEndingIdentityForCollision(
  clip: MashupClipDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
): { sourceId: string; endSec: number; quote: string } | null {
  const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
  if (!lastBody) return null;
  const real = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
  // I1: 真实字幕末句占位/缺失时，回落到非占位的 clip.endText（不再仅在 subs.length===0 时才回落）
  const quote =
    !ENDING_PLACEHOLDER_QUOTES.has(real)
      ? real
      : clip.endText && clip.endText.trim() && !ENDING_PLACEHOLDER_QUOTES.has(clip.endText.trim())
        ? clip.endText.trim()
        : real;
  return { sourceId: lastBody.sourceId, endSec: lastBody.trimEndSec, quote };
}

/** 仅在三轮 PCM 闸门结束后尝试一次，按结尾池原有排序复验，失败不改原条目。 */
export async function auditPlannedMashupTails(options: Parameters<typeof auditMashupClipsOnRawPcm>[0] & {
  sources: MashupSourceItemDto[];
  endingsBySource: Map<string, EndingCandidate[]>;
}) {
  const { sources, subtitlesBySourceId, audioBySourceId, hardMinSec, softUpperSec, signal } = options;
  const { clips, diffs, rounds, shortPcmTails } = await auditMashupClipsOnRawPcm(options);
  for (const clip of clips) {
    if (clip.locked || !shortPcmTails.has(clip.no)) continue;
    const last = [...clip.segments].reverse().find((s) => s.role === "body" || s.role === "body_splice");
    if (!last) continue;
    const src = sources.find((s) => s.id === last.sourceId);
    const audio = audioBySourceId.get(last.sourceId);
    if (!src || !audio || cleanTailSpeechEnd(last.trimEndSec, audio) === null) continue;
    const hook = clip.segments.find((s) => s.role === "hook");
    // 终检按成片展示的末句防撞，人工校正和原字幕不一致时两份身份都要保护。
    const occupied = clips.flatMap((other) => {
      if (other === clip) return [];
      const identity = resolveClipEndingIdentityForCollision(other, subtitlesBySourceId);
      if (!identity) return [];
      return other.endText && other.endText !== identity.quote
        ? [identity, { ...identity, quote: other.endText }]
        : [identity];
    });
    const tried = new Set<number>();
    for (const candidate of options.endingsBySource.get(src.id) ?? []) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      if (tried.size >= 4) break;
      const end = candidate.endSec;
      if (!candidate.cleanTail || candidate.sourceId !== src.id || end === last.trimEndSec || tried.has(end) ||
          !Number.isFinite(end) || end <= last.trimStartSec + 15 || end > src.bodyEndSec) continue;
      const speechEnd = cleanTailSpeechEnd(end, audio);
      if (speechEnd === null || subtitlesBySourceId.get(src.id)?.some(
        (line) => line.absStartSec >= speechEnd && line.absStartSec < end,
      )) continue;
      if (hook?.sourceId === src.id && last.trimStartSec < hook.trimEndSec - 0.5 && end > hook.trimStartSec + 0.5) continue;
      const segment = { ...last, trimEndSec: end, durationSec: Math.round((end - last.trimStartSec) * 100) / 100 };
      const total = computeWallClockDurationSec(clip.segments.map((s) => s === last ? segment : s), clip.dedupRecipe.speedRatio);
      if (total < hardMinSec || total > softUpperSec) continue;
      const real = findRealEndTextForSegment(segment, subtitlesBySourceId);
      const quote = isPlaceholderEndingQuote(real) ? candidate.quote : real;
      const identity = { sourceId: src.id, endSec: end, quote };
      if (occupied.some((other) => areMashupEndingsColliding(identity, other))) continue;
      tried.add(end);
      let note: string | null;
      try {
        note = await verifyAlternatePcmEnding(last.filePath, end, audio, signal);
      } catch {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        continue;
      }
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      if (!note) continue;
      diffs.push({
        round: "audio_gate_alternate", clipNo: clip.no, field: "endAbsSec",
        beforeValue: `${src.id}@${last.trimEndSec.toFixed(2)}s`, afterValue: `${src.id}@${end.toFixed(2)}s`,
        reason: `${clip.audioNote}，已换用同源备选末句，${note}`,
      });
      Object.assign(last, segment);
      clip.totalDurationSec = total;
      clip.durationCompliant = true;
      clip.endText = quote;
      refreshClipEndingIdentity(clip, subtitlesBySourceId, true);
      clip.audioCheckOk = true;
      clip.audioCheckStatus = "pass";
      clip.audioNote = note;
      break;
    }
  }
  return { clips, diffs, rounds };
}

function evaluatePrecomputedEndingAudioForResolvedCut(
  sourceId: string,
  cutSec: number,
  audioBySourceId: Map<string, EpisodeAudioIndex>,
): { ok: boolean; status: "pass" | "failed" | "unverified"; note: string } | null {
  const audioEp = audioBySourceId.get(sourceId);
  if (!audioEp || audioEp.runs.length === 0) return null;
  const activeRun = audioEp.runs.find(
    (r) => r.absStartSec < cutSec - 0.05 && cutSec < r.absEndSec - 0.04,
  );
  if (activeRun) {
    return {
      ok: false,
      status: "failed",
      note: `预计算 20ms RMS 包络实测避让尾点 ${cutSec.toFixed(2)}s 仍位于活跃人声 ${activeRun.absStartSec.toFixed(2)}–${activeRun.absEndSec.toFixed(2)}s 内`,
    };
  }
  const priorRuns = audioEp.runs.filter((r) => r.absEndSec <= cutSec + 0.05);
  const lastRun = priorRuns[priorRuns.length - 1];
  const nextRun = audioEp.runs.find((r) => r.absStartSec >= cutSec - 0.05 && r !== activeRun);
  if (!lastRun) {
    return {
      ok: false,
      status: "unverified",
      note: "预计算包络在避让尾点前未检测到有效人声，无法验证句尾静音",
    };
  }
  const trailingSilence = cutSec - lastRun.absEndSec;
  if (trailingSilence > 0.60) {
    return {
      ok: false,
      status: "failed",
      note: `预计算包络实测避让尾点尾空白 ${trailingSilence.toFixed(2)}s 超过 0.60s`,
    };
  }
  if (nextRun && nextRun.absStartSec - lastRun.absEndSec < 0.35) {
    return {
      ok: false,
      status: "failed",
      note: `预计算包络实测句间真静音仅 ${(nextRun.absStartSec - lastRun.absEndSec).toFixed(2)}s，未达到 0.35s`,
    };
  }
  if (nextRun && cutSec > nextRun.absStartSec - 0.04) {
    return {
      ok: false,
      status: "failed",
      note: `预计算包络实测避让尾点 ${cutSec.toFixed(2)}s 越过下一句开口 ${nextRun.absStartSec.toFixed(2)}s`,
    };
  }
  if (trailingSilence >= 0.15 && trailingSilence <= 0.60) {
    const gapNote = nextRun
      ? `句间真静音 ${(nextRun.absStartSec - lastRun.absEndSec).toFixed(2)}s（≥0.35s），`
      : "后续无人声，";
    return {
      ok: true,
      status: "pass",
      note: `预计算 20ms RMS 包络实测${gapNote}避让尾点位于句尾干净静音区 +${trailingSilence.toFixed(2)}s（0.15–0.60s，未越过下一句）`,
    };
  }
  return {
    ok: false,
    status: "failed",
    note: `预计算包络实测避让尾点距句尾 ${trailingSilence.toFixed(2)}s，不在 0.15–0.60s 干净静音区`,
  };
}

/**
 * 后置全批结尾防撞自动避让器：
 * Oracle 收紧片尾 / 拆掉坏换源改单源延伸后，多条成片可能落到同一个 src@bodyEnd 尾点，
 * 或跨源末句台词高度重合（如 src_7@176.21s ↔ src_9@282.97s），导致 Step 3 唯一性红线禁止导出。
 * 在终检后统一按共享碰撞尺子（areMashupEndingsColliding）检查每条未锁定成片：
 * - locked 条目优先占位且永不移动；
 * - 命中碰撞时优先从同源 candidateEndings / endingsBySource（必要时现场生成）中挑选
 *   满足时长区间、经 snapEndingToLastSpeechRun 对齐真实静音且不与全批其他条碰撞的尾点；
 * - 仍无解则按字幕句尾 / 音频静音 run / 静音网格扫描，挑选离原尾最近且合法的安全句尾；
 * - 同步更新 lastBody.trimEndSec/durationSec、clip.totalDurationSec/endText、音频闸门状态与时长健康项，并写入 diff。
 */
/** Refresh the audio-cut health item from the clip's final PCM verdict. */
function syncClipAudioHealthFromFinalPcm(clip: MashupClipDto): void {
  if (clip.locked || !clip.health) return;
  const existing = clip.health.checks.filter((c) => c.gate !== "audio_cut_clean");
  const audioStatus = classifyMashupClipAudio(clip);
  const passed = audioStatus === "pass";
  existing.push({
    gate: "audio_cut_clean",
    label: "audio cut cleanliness",
    status: passed ? "pass" : "repaired_warn",
    metric: passed ? "raw PCM verified" : audioStatus === "failed" ? "raw PCM failed" : "raw PCM unverified",
    message: clip.audioNote || "raw PCM final cut recheck pending",
  });
  clip.health = buildHealthReport(existing);
}

export function resolvePostGateEndingCollisions(options: {
  clips: MashupClipDto[];
  sources: MashupSourceItemDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  endingsBySource?: Map<string, EndingCandidate[]>;
  hardMinSec: number;
  softUpperSec: number;
  diffs: CutMutationDiffDto[];
  /** v2.3：可选收集显式告警（如无音频包络时未能实测收尾静音） */
  warnings?: string[];
}): number {
  const {
    clips,
    sources,
    subtitlesBySourceId,
    audioBySourceId,
    hardMinSec,
    softUpperSec,
    diffs,
    warnings,
  } = options;
  const srcById = new Map(sources.map((s) => [s.id, s]));
  const NO_AUDIO_ENV_NOTE = "缺少音频包络缓存，未能按 20ms RMS 实测收尾静音";
  const generatedEndingsBySource = new Map<string, EndingCandidate[]>();
  const getEndingPoolForSource = (src: MashupSourceItemDto): EndingCandidate[] => {
    if (options.endingsBySource) {
      const provided = options.endingsBySource.get(src.id);
      if (provided && provided.length > 0) return provided;
    }
    const cached = generatedEndingsBySource.get(src.id);
    if (cached) return cached;
    const built = buildEndingPoolBySource({
      activeSources: [src],
      screenwriter: null,
      subtitlesBySourceId,
      audioBySourceId,
    });
    const list = built.endingsBySource.get(src.id) ?? [];
    generatedEndingsBySource.set(src.id, list);
    return list;
  };

  const acceptedEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];
  // locked 条目优先占位，不可移动
  for (const clip of clips) {
    if (!clip.locked) continue;
    const id = resolveClipEndingIdentityForCollision(clip, subtitlesBySourceId);
    if (id) acceptedEndings.push(id);
  }

  let resolvedCount = 0;

  for (const clip of clips) {
    if (clip.locked) continue;
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    if (!lastBody) continue;
    const currentIdentity = resolveClipEndingIdentityForCollision(clip, subtitlesBySourceId);
    if (!currentIdentity) continue;

    const collidesWithAccepted = acceptedEndings.some((e) =>
      areMashupEndingsColliding(currentIdentity, e),
    );
    if (!collidesWithAccepted) {
      acceptedEndings.push(currentIdentity);
      continue;
    }

    const src = srcById.get(lastBody.sourceId);
    if (!src) {
      acceptedEndings.push(currentIdentity);
      continue;
    }

    const speed = clip.dedupRecipe.speedRatio;
    const otherOut = clip.segments
      .filter((s) => s !== lastBody)
      .reduce(
        (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / speed),
        0,
      );
    const originalEnd = lastBody.trimEndSec;
    const audioEp = audioBySourceId.get(lastBody.sourceId);

    // 后续尚未冲突的条目占用的结尾也要避让，避免把当前条挪进后面条目的唯一尾点造成连锁碰撞。
    const futureProtectedEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];
    for (const other of clips) {
      if (other === clip || other.locked) continue;
      const oId = resolveClipEndingIdentityForCollision(other, subtitlesBySourceId);
      if (!oId) continue;
      const otherCollidesWithAccepted = acceptedEndings.some((e) =>
        areMashupEndingsColliding(oId, e),
      );
      if (!otherCollidesWithAccepted) futureProtectedEndings.push(oId);
    }
    const collidesWithBatch = (identity: {
      sourceId: string;
      endSec: number;
      quote: string;
    }): boolean =>
      acceptedEndings.some((e) => areMashupEndingsColliding(identity, e)) ||
      futureProtectedEndings.some((e) => areMashupEndingsColliding(identity, e));

    const minValidEnd = Math.max(
      lastBody.trimStartSec + 15,
      lastBody.trimStartSec + Math.max(0, (hardMinSec - 0.5 - otherOut) * speed),
    );
    const maxValidEnd = Math.min(
      src.bodyEndSec,
      lastBody.trimStartSec + Math.max(0, (softUpperSec + 0.5 - otherOut) * speed),
    );
    // C1: 无音频包络缓存时绝不按 0.5s 网格盲扫，也不允许伪装「已实测」。
    const hasAudioEnv = Boolean(audioEp && audioEp.runs.length > 0);
    // C2: 同源倒叙前贴保护 —— 避让尾点不得把正片尾巴/尾点挪进倒叙区间（与求解器 overlapsHookRange 同尺子）
    const hookSegForOverlap = clip.segments.find((s) => s.role === "hook");
    const hookIsFlashForward = isFlashForwardHookSeg(clip, hookSegForOverlap, sources);
    const overlapsSameSourceFlashHook = (rawEnd: number): boolean => {
      if (!hookIsFlashForward || !hookSegForOverlap) return false;
      if (lastBody.sourceId !== hookSegForOverlap.sourceId) return false;
      return (
        lastBody.trimStartSec < hookSegForOverlap.trimEndSec - 0.5 &&
        rawEnd > hookSegForOverlap.trimStartSec + 0.5
      );
    };
    let chosenWithoutAudioEnvelope = false;

    const tryCandidate = (
      rawEnd: number,
      hintQuote: string | undefined,
    ): { endSec: number; quote: string } | null => {
      if (!Number.isFinite(rawEnd)) return null;
      if (!(rawEnd > lastBody.trimStartSec + 15) || rawEnd > src.bodyEndSec) return null;
      // C2: 同源倒叙前贴不得与避让尾点重叠
      if (overlapsSameSourceFlashHook(rawEnd)) return null;
      const snapped = snapEndingToLastSpeechRun(
        rawEnd,
        lastBody.trimStartSec + 15,
        src.bodyEndSec,
        audioEp,
      );
      if (!(snapped > lastBody.trimStartSec + 15) || snapped > src.bodyEndSec) return null;
      if (overlapsSameSourceFlashHook(snapped)) return null;
      const newTotal = Math.round((otherOut + (snapped - lastBody.trimStartSec) / speed) * 100) / 100;
      if (newTotal < hardMinSec - 0.5 || newTotal > softUpperSec + 0.5) return null;
      // 有音频包络时：对齐后的尾点必须落在真实静音区（audioVerdict 必须 ok）；
      // 无音频包络时：不得盲扫，只能取真实字幕句尾候选，并诚实标记为未实测。
      const audioVerdict = evaluatePrecomputedEndingAudioForResolvedCut(
        lastBody.sourceId,
        snapped,
        audioBySourceId,
      );
      if (hasAudioEnv && (!audioVerdict || !audioVerdict.ok)) return null;
      let quote = findRealEndTextForSegment({ ...lastBody, trimEndSec: snapped }, subtitlesBySourceId);
      if (
        ENDING_PLACEHOLDER_QUOTES.has(quote) &&
        hintQuote &&
        hintQuote.trim() &&
        !ENDING_PLACEHOLDER_QUOTES.has(hintQuote.trim())
      ) {
        quote = hintQuote.trim().slice(0, 72);
      }
      // C1: 无音频包络时只接受「基于真实字幕句尾」的候选（placeholder 且无句尾提示的离散网格点一律拒绝）
      if (!hasAudioEnv && ENDING_PLACEHOLDER_QUOTES.has(quote)) return null;
      const identity = { sourceId: lastBody.sourceId, endSec: snapped, quote };
      if (collidesWithBatch(identity)) return null;
      return { endSec: snapped, quote };
    };

    // 第一优先：同源高分支悬念断崖结尾（EndingPool score 降序，含 candidateEndings 与现场结尾池，合并去重）
    const poolCandidates: Array<{ endSec: number; quote: string; score: number; tier: number }> = [];
    const addPoolCandidate = (endSec: number, quote: string, score: number, tier: number): void => {
      if (!Number.isFinite(endSec)) return;
      if (poolCandidates.some((c) => Math.abs(c.endSec - endSec) < 0.1)) return;
      poolCandidates.push({ endSec, quote, score, tier });
    };
    for (const ce of clip.candidateEndings ?? []) {
      if (ce.sourceId !== lastBody.sourceId) continue;
      addPoolCandidate(ce.endSec, ce.text ?? "", Number.isFinite(ce.score) ? ce.score : 7.5, 0);
    }
    for (const e of getEndingPoolForSource(src)) {
      if (e.sourceId !== lastBody.sourceId) continue;
      addPoolCandidate(e.endSec, e.quote ?? "", Number.isFinite(e.score) ? e.score : 7.0, 1);
    }
    // 严格按悬念分降序；同分优先真实句尾候选（tier 0）→ 结尾池（tier 1），再按离原尾距离
    poolCandidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aFlat = a.score <= 5.8 ? 1 : 0;
      const bFlat = b.score <= 5.8 ? 1 : 0;
      if (aFlat !== bFlat) return aFlat - bFlat;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return Math.abs(a.endSec - originalEnd) - Math.abs(b.endSec - originalEnd);
    });

    let chosen: { endSec: number; quote: string } | null = null;
    for (const cand of poolCandidates) {
      const res = tryCandidate(cand.endSec, cand.quote);
      if (res) {
        chosen = res;
        if (!hasAudioEnv) chosenWithoutAudioEnvelope = true;
        break;
      }
    }

    // 第二优先（同源备选仍无解）：
    // - 有音频包络：在 [minValidEnd, bodyEndSec] 内按真实字幕句尾 / 音频静音 run / 0.5s 静音网格扫描；
    // - 无音频包络（C1）：只允许基于真实字幕句尾的候选，绝不 0.5s 网格盲扫。
    if (!chosen && maxValidEnd > minValidEnd) {
      const scanCandidates: Array<{ endSec: number; quote: string; score: number; tier: number }> = [];
      for (const l of subtitlesBySourceId.get(lastBody.sourceId) ?? []) {
        if (l.absEndSec + 0.25 > lastBody.trimStartSec + 15 && l.absEndSec + 0.25 <= src.bodyEndSec) {
          scanCandidates.push({ endSec: l.absEndSec + 0.25, quote: l.text, score: 6.8, tier: 2 });
        }
      }
      if (hasAudioEnv && audioEp) {
        for (const r of audioEp.runs) {
          if (r.absEndSec + 0.28 > lastBody.trimStartSec + 15 && r.absEndSec + 0.28 <= src.bodyEndSec) {
            scanCandidates.push({ endSec: r.absEndSec + 0.28, quote: "", score: 6.8, tier: 2 });
          }
        }
        for (let t = minValidEnd + 0.5; t <= maxValidEnd; t += 0.5) {
          scanCandidates.push({ endSec: Math.round(t * 100) / 100, quote: "", score: 6.0, tier: 3 });
        }
      }
      scanCandidates.sort((a, b) => {
        const distDiff = Math.abs(a.endSec - originalEnd) - Math.abs(b.endSec - originalEnd);
        if (Math.abs(distDiff) > 0.01) return distDiff;
        if (a.tier !== b.tier) return a.tier - b.tier;
        return b.score - a.score;
      });
      const seenSnapped = new Set<string>();
      for (const cand of scanCandidates) {
        const res = tryCandidate(cand.endSec, cand.quote);
        if (!res) continue;
        const key = res.endSec.toFixed(2);
        if (seenSnapped.has(key)) continue;
        seenSnapped.add(key);
        chosen = res;
        if (!hasAudioEnv) chosenWithoutAudioEnvelope = true;
        break;
      }
    }

    if (chosen) {
      const oldEnd = lastBody.trimEndSec;
      invalidateMashupClipAudioEvidence(clip, "raw PCM evidence invalidated by post-gate ending collision replacement");
      lastBody.trimEndSec = chosen.endSec;
      lastBody.durationSec = Math.round((chosen.endSec - lastBody.trimStartSec) * 100) / 100;
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      const realAfter = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
      clip.endText = !ENDING_PLACEHOLDER_QUOTES.has(realAfter)
        ? realAfter
        : chosen.quote || realAfter;
      // I1: 结尾变化后立即刷新 endText 与 endingHook（真实倒数第 2 句 + 末句 + 悬念类型）
      refreshClipEndingIdentity(clip, subtitlesBySourceId, true);
      clip.durationCompliant =
        clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;

      // 按预计算包络/静音更新音频闸门状态与时长健康项
      if (hasAudioEnv) {
        const audioVerdict = evaluatePrecomputedEndingAudioForResolvedCut(
          lastBody.sourceId,
          lastBody.trimEndSec,
          audioBySourceId,
        );
        if (audioVerdict) {
          clip.audioCheckOk = audioVerdict.ok;
          clip.audioCheckStatus = audioVerdict.status;
          clip.audioNote = audioVerdict.note;
        }
      } else if (chosenWithoutAudioEnvelope || !hasAudioEnv) {
        // C1: 无音频包络时明确未实测，绝不沿用旧的 pass
        clip.audioCheckOk = false;
        clip.audioCheckStatus = "unverified";
        clip.audioNote = NO_AUDIO_ENV_NOTE;
        if (warnings && !warnings.includes(NO_AUDIO_ENV_NOTE)) warnings.push(NO_AUDIO_ENV_NOTE);
      }
      if (clip.health) {
        const durationCheck: ClipHealthCheckItemDto = clip.durationCompliant
          ? {
              gate: "duration_bounds",
              label: "时长红线",
              status: "pass",
              metric: `${clip.totalDurationSec.toFixed(1)}s`,
              message: `时长 ${clip.totalDurationSec.toFixed(1)}s 落在 [${hardMinSec}s, ${softUpperSec}s] 区间内`,
            }
          : {
              gate: "duration_bounds",
              label: "时长红线",
              status: "blocked",
              metric: `${clip.totalDurationSec.toFixed(1)}s`,
              message:
                clip.totalDurationSec < hardMinSec - 0.5
                  ? `成片时长 ${clip.totalDurationSec.toFixed(1)}s 低于设定下限 ${hardMinSec}s`
                  : `成片时长 ${clip.totalDurationSec.toFixed(1)}s 超出上限+缓冲 ${softUpperSec}s`,
            };
        const audioVerdictForHealth = hasAudioEnv
          ? evaluatePrecomputedEndingAudioForResolvedCut(
              lastBody.sourceId,
              lastBody.trimEndSec,
              audioBySourceId,
            )
          : null;
        const nextChecks = clip.health.checks.map((c) => {
          if (c.gate === "duration_bounds") return durationCheck;
          if (c.gate === "audio_cut_clean") {
            if (!hasAudioEnv) {
              return {
                gate: "audio_cut_clean" as const,
                label: c.label,
                status: "repaired_warn" as const,
                metric: "未实测",
                message: NO_AUDIO_ENV_NOTE,
              };
            }
            if (audioVerdictForHealth) {
              return audioVerdictForHealth.ok
                ? {
                    gate: "audio_cut_clean" as const,
                    label: c.label,
                    status: "pass" as const,
                    metric: "静音区实测通过",
                    message: audioVerdictForHealth.note,
                  }
                : {
                    gate: "audio_cut_clean" as const,
                    label: c.label,
                    status: "repaired_warn" as const,
                    metric: audioVerdictForHealth.status === "failed" ? "需复核" : "未实测",
                    message: audioVerdictForHealth.note,
                  };
            }
          }
          return c;
        });
        if (!nextChecks.some((c) => c.gate === "duration_bounds")) nextChecks.push(durationCheck);
        clip.health = buildHealthReport(nextChecks);
      }

      diffs.push({
        round: "oracle_repair",
        clipNo: clip.no,
        field: "endAbsSec",
        beforeValue: `${lastBody.sourceId}@${oldEnd.toFixed(2)}s`,
        afterValue: `${lastBody.sourceId}@${lastBody.trimEndSec.toFixed(2)}s`,
        reason: "终检自动避让同批重复结尾，确保全批唯一",
      });
      resolvedCount++;
      acceptedEndings.push({
        sourceId: lastBody.sourceId,
        endSec: lastBody.trimEndSec,
        quote: clip.endText,
      });
    } else {
      acceptedEndings.push(currentIdentity);
    }
  }

  return resolvedCount;
}

export function validateMashupPlan(
  clips: MashupClipDto[],
  sources: MashupSourceItemDto[],
  durationBounds?: {
    minDurationSec: number;
    maxDurationSec: number;
    softMaxOverrunSec?: number;
  },
): MashupValidationSummaryDto {
  const violations: string[] = [];
  const warnings: string[] = [];
  const comboKeys = new Set<string>();
  // Pairwise collision checks intentionally replace coarse time buckets (3s vs 7s).
  const endings = clips.map((c) => {
    const last = [...c.segments].reverse().find((s) => s.role !== "outro");
    return {
      clip: c,
      last,
      identity: last ? `${last.sourceId}@${last.trimEndSec.toFixed(2)}:${c.endText}` : "none",
    };
  });
  const uniqueEndingRepresentatives: typeof endings = [];
  for (const ending of endings) {
    if (!ending.last) {
      uniqueEndingRepresentatives.push(ending);
      continue;
    }
    const collides = uniqueEndingRepresentatives.some((rep) => rep.last && areMashupEndingsColliding(
      { sourceId: rep.last.sourceId, endSec: rep.last.trimEndSec, quote: rep.clip.endText },
      { sourceId: ending.last!.sourceId, endSec: ending.last!.trimEndSec, quote: ending.clip.endText },
    ));
    if (!collides) uniqueEndingRepresentatives.push(ending);
  }
  const hookKeyCount = new Map<string, Array<{ no: number; ending: typeof endings[number] }>>();
  let durationViolations = 0;

  const minSec = durationBounds?.minDurationSec ?? 0;
  const maxAllowedSec =
    durationBounds !== undefined
      ? durationBounds.maxDurationSec + (durationBounds.softMaxOverrunSec ?? 20)
      : Infinity;

  for (const c of clips) {
    const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro");
    const endKey = lastBody ? `${lastBody.sourceId}@${lastBody.trimEndSec.toFixed(2)}:${c.endText}` : "none";
    const key = `${c.hookSourceId}@${c.segments[0]?.trimStartSec ?? 0}|${c.bodySourceIds.join("+")}|${endKey}`;
    if (comboKeys.has(key)) {
      violations.push(`第 ${c.no} 条出现重复素材与结尾组合 (${key})`);
    }
    comboKeys.add(key);


    if (isRejectedHookToBodyBridge(c.hookToBodyBridge)) {
      const bridge = c.hookToBodyBridge!;
      violations.push(`第 ${c.no} 条前贴→正片衔接硬拒绝（${bridge.label}）：${bridge.riskNote || bridge.detail}`);
    }

    // C2: 同源倒叙前贴与正片/接力区间重叠硬违规（同一段画面/台词会演两遍）
    // Fix Pass A：统一用 isFlashForwardHookSeg（legacy 无 hookOrigin 时按区间启发式，不再看 ff_/hf_ 前缀）
    const hookSegForOverlap = c.segments.find((s) => s.role === "hook");
    const hookIsFlashForward = isFlashForwardHookSeg(c, hookSegForOverlap, sources);
    if (hookSegForOverlap) {
      const overlapSeg = c.segments.find(
        (s) =>
          s !== hookSegForOverlap &&
          s.role !== "outro" &&
          s.sourceId === hookSegForOverlap.sourceId &&
          s.trimStartSec < hookSegForOverlap.trimEndSec - 0.5 &&
          s.trimEndSec > hookSegForOverlap.trimStartSec + 0.5,
      );
      if (overlapSeg) {
        violations.push(
          `第 ${c.no} 条${hookIsFlashForward ? "同源倒叙前贴" : "同源前贴"} ${hookSegForOverlap.sourceId}@${hookSegForOverlap.trimStartSec.toFixed(1)}–${hookSegForOverlap.trimEndSec.toFixed(1)}s 与正片/接力片段 ${overlapSeg.role}@${overlapSeg.trimStartSec.toFixed(1)}–${overlapSeg.trimEndSec.toFixed(1)}s 区间重叠，成片会重复播放同一段画面与台词`,
        );
      }
      // Fix Pass A：同源倒叙越点硬违规（正片起播晚于倒叙起点 → 倒叙无法回收）
      const sameSourceBodies = c.segments.filter(
        (s) => s.role !== "outro" && s.role !== "hook" && s.sourceId === hookSegForOverlap.sourceId,
      );
      if (hookIsFlashForward && sameSourceBodies.some((b) => b.trimStartSec > hookSegForOverlap.trimStartSec - 1)) {
        violations.push(
          `第 ${c.no} 条同源倒叙越点：前贴取自 ${hookSegForOverlap.sourceId}@${hookSegForOverlap.trimStartSec.toFixed(1)}s，正片/接力却从 ${hookSegForOverlap.trimStartSec.toFixed(1)}s 之后起播，倒叙无法回收`,
        );
      }
    }
    // Fix Pass A：结构不变量 —— midSpliceCount 必须与实际 body_splice 段数量一致
    const actualSpliceCount = c.segments.filter((s) => s.role === "body_splice").length;
    if ((c.midSpliceCount ?? 0) !== actualSpliceCount) {
      violations.push(
        `第 ${c.no} 条结构不一致：midSpliceCount=${c.midSpliceCount ?? 0} 与实际接力段数量 ${actualSpliceCount} 不符`,
      );
    }

    // 体检官红牌（health.status === "blocked"）必须阻断保存导出（仅有 health 字段时判定，兼容无 health 夹具）
    if (c.health?.status === "blocked") {
      const reasons = c.health.blockedReasons?.length ? c.health.blockedReasons.join("；") : "体检官红牌未解除";
      violations.push(`第 ${c.no} 条健康体检未通过（blocked）：${reasons}`);
    }

    const hookSeg0 = c.segments[0];
    const hookKey = `${c.hookSourceId}@${Math.round((hookSeg0?.trimStartSec ?? 0) * 10)}_${Math.round((hookSeg0?.trimEndSec ?? 0) * 10)}`;
    const hookArr = hookKeyCount.get(hookKey) ?? [];
    hookArr.push({ no: c.no, ending: endings.find((e) => e.clip === c)! });
    hookKeyCount.set(hookKey, hookArr);

    if (c.dedupRecipe.horizontalFlip) {
      violations.push(`第 ${c.no} 条误启用了水平镜像（会破坏烧录中文字幕）`);
    }
    if (durationBounds) {
      if (c.totalDurationSec < minSec - 0.5) {
        durationViolations++;
        violations.push(`第 ${c.no} 条时长 ${c.totalDurationSec.toFixed(1)}s 低于设定下限 ${minSec}s`);
      } else if (c.totalDurationSec > maxAllowedSec + 0.5) {
        durationViolations++;
        violations.push(`第 ${c.no} 条时长 ${c.totalDurationSec.toFixed(1)}s 超出上限+缓冲 ${maxAllowedSec}s`);
      }
    }
    if (!isMashupClipAudioVerified(c)) {
      warnings.push(`第 ${c.no} 条音频复核提醒：${c.audioNote}`);
    }
  }

  if (clips.length >= 2 && uniqueEndingRepresentatives.length < clips.length) {
    warnings.push(`当前共 ${clips.length} 条成片中有 ${uniqueEndingRepresentatives.length} 个独立结尾，可考虑在 Step 2 手动切换备选悬念尾`);
  }

  // C6: 同一判重尺子覆盖同源 7 秒窗口与高文本重叠，禁止 3–7 秒近尾漏检。
  for (let i = 0; i < endings.length; i++) {
    for (let j = i + 1; j < endings.length; j++) {
      const a = endings[i];
      const b = endings[j];
      if (!a.last || !b.last) continue;
      if (areMashupEndingsColliding(
        { sourceId: a.last.sourceId, endSec: a.last.trimEndSec, quote: a.clip.endText },
        { sourceId: b.last.sourceId, endSec: b.last.trimEndSec, quote: b.clip.endText },
      )) {
        violations.push(
          `第 ${a.clip.no}、${b.clip.no} 条结尾重复/冲突（${a.last.sourceId}@${a.last.trimEndSec.toFixed(2)}s ↔ ${b.last.sourceId}@${b.last.trimEndSec.toFixed(2)}s），违反「结尾钩子 100% 全局唯一」红线`,
        );
      }
    }
  }
  for (const [hookKey, arr] of hookKeyCount) {
    if (arr.length > 2) {
      violations.push(
        `开头 ${hookKey} 被复用 ${arr.length} 次（第 ${arr.map((a) => a.no).join("、")} 条），超过「同开头复用 ≤2 次」红线`,
      );
    }
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i].ending;
        const b = arr[j].ending;
        if (a.last && b.last && areMashupEndingsColliding(
          { sourceId: a.last.sourceId, endSec: a.last.trimEndSec, quote: a.clip.endText },
          { sourceId: b.last.sourceId, endSec: b.last.trimEndSec, quote: b.clip.endText },
        )) {
          violations.push(
            `开头 ${hookKey} 在第 ${a.clip.no}、${b.clip.no} 条搭配同一结尾，违反「同开头不得配同一结尾」红线`,
          );
        }
      }
    }
  }

  const dupSkipped = sources.filter((s) => Boolean(s.isDuplicateOfId)).length;
  const blackFixed = sources.filter((s) => !s.isDuplicateOfId && s.activeCrop !== null).length;
  const ctaStripped = sources.filter((s) => !s.isDuplicateOfId && s.ctaDetected).length;
  const avgOrig =
    clips.length > 0
      ? Math.round(clips.reduce((acc, c) => acc + c.originality.totalScore, 0) / clips.length)
      : 0;
  const avgDir =
    clips.length > 0
      ? Math.round(
          clips.reduce((acc, c) => acc + (c.directorQuality?.totalScore ?? c.originality.totalScore), 0) /
            clips.length,
        )
      : 0;

  return {
    passed: violations.length === 0 && clips.length > 0,
    clipCount: clips.length,
    uniqueCombos: comboKeys.size,
    uniqueEndings: uniqueEndingRepresentatives.length,
    durationViolations,
    duplicateSourcesSkipped: dupSkipped,
    blackBarSourcesFixed: blackFixed,
    ctaStrippedCount: ctaStripped,
    avgOriginalityScore: avgOrig,
    avgDirectorQualityScore: avgDir,
    audioPassCount: clips.filter(isMashupClipAudioVerified).length,
    violations,
    warnings,
  };
}

export interface PlanMashupResult {
  clips: MashupClipDto[];
  detectedDramaTitle?: string | null;
  plannerUsed: "local_rules" | "cloud_ai";
  aiModelUsed: string | null;
  aiSummary: string | null;
  aiDegradedReason: string | null;
  directorReport: MashupDirectorReportDto | null;
  diffs: CutMutationDiffDto[];
  warnings: string[];
  validation: MashupValidationSummaryDto;
  healthSummary?: BatchHealthSummaryDto;
  orientationGroups: Array<{ orientation: "portrait" | "landscape"; count: number }>;
  audioGateRounds: number;
  avoidedPublishedCount?: number;
}

export async function planMashupClips(options: {
  dramaTitle: string;
  sources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  outros: OutroItemDto[];
  extraHooks?: AssetBankEntryDto[];
  audioIndex: EpisodeAudioIndex[];
  /** C7: 优先使用按 sourceId 精确对齐的音频包络，避免二阶段去重后数组下标错配 */
  audioBySourceId?: Map<string, EpisodeAudioIndex>;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  energyVecsBySourceId?: Map<string, Float32Array>;
  checkVisualTail?: boolean;
  clipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  softMaxOverrunSec?: number;
  durationMode?: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec?: number;
  depthMode: MashupDepthMode;
  orientationMode: MashupOrientationMode;
  outroSelectionMode?: MashupOutroSelectionMode;
  aiQualityMode?: MashupAiQualityMode;
  splicePolicy?: MashupSplicePolicy;
  useAiRanking: boolean;
  enableTransitionWhoosh: boolean;
  avoidPublishedFingerprints?: PublishedFingerprintRecordDto[];
  lockedClips?: MashupClipDto[];
  onProgress?: (percent: number, message: string, detail?: string) => void;
  signal?: AbortSignal;
}): Promise<PlanMashupResult> {
  const activeSources = options.sources.filter((s) => !s.isDuplicateOfId);
  if (activeSources.length === 0) {
    throw new Error("去重后没有可用视频源");
  }
  const warnings: string[] = [];

  // I8 + Fix Pass A：locked 条目深拷贝快照（事务末尾原样还原，保证内容/分数/健康项字节级冻结）
  const lockedClips: MashupClipDto[] = (options.lockedClips ?? []).map((c) => ({
    ...(JSON.parse(JSON.stringify(c)) as MashupClipDto),
    locked: true,
  }));
  const lockedSnapshotByNo = new Map<number, MashupClipDto>(
    lockedClips.map((c) => [c.no, JSON.parse(JSON.stringify(c)) as MashupClipDto] as const),
  );
  const remainingClipCount = Math.max(0, options.clipCount - lockedClips.length);
  const avoidFps = options.avoidPublishedFingerprints ?? [];
  const lufsBySourceId = new Map<string, number | null>(
    activeSources.map((s) => [s.id, s.loudnessLufs ?? null]),
  );
  const sceneCutsBySourceId = new Map<string, number[]>(
    activeSources.map((s) => [s.id, s.sceneCutTimes ?? []]),
  );
  const audioBySourceId = new Map<string, EpisodeAudioIndex>();
  if (options.audioBySourceId) {
    // C7: 优先使用显式 sourceId→audio 映射
    for (const s of activeSources) {
      const a = options.audioBySourceId.get(s.id);
      if (a) audioBySourceId.set(s.id, a);
    }
  } else {
    // 旧调用方仅传 audioIndex 时：优先按 source 原始顺序映射（仅在数组长度与 activeSources 一致时安全），
    // 否则按 episodeNum 文件名匹配，绝不盲目用去重后数组下标 idx+1 配对。
    const legacyByFileName = new Map<string, EpisodeAudioIndex>();
    for (const a of options.audioIndex) {
      legacyByFileName.set(`ep${a.episodeNum}`, a);
    }
    if (options.audioIndex.length === activeSources.length) {
      activeSources.forEach((s, idx) => {
        const a = options.audioIndex.find((x) => x.episodeNum === idx + 1);
        if (a) audioBySourceId.set(s.id, a);
      });
    } else {
      // 数量不一致时静默放弃旧式配对，宁可无包络也不读错源
      warnings.push(
        `音频索引数量 (${options.audioIndex.length}) 与活跃源数量 (${activeSources.length}) 不一致，已放弃按数组下标配对，请传入 audioBySourceId 以避免错源。`,
      );
    }
  }

  const effBounds = resolveEffectiveDurationBounds({
    durationMode: options.durationMode,
    targetDurationSec: options.targetDurationSec,
    durationToleranceSec: options.durationToleranceSec,
    minDurationSec: options.minDurationSec,
    maxDurationSec: options.maxDurationSec,
    softMaxOverrunSec: options.softMaxOverrunSec,
  });
  const durationMode: MashupDurationMode = effBounds.durationMode;
  const softMaxOverrunSec = effBounds.softMaxOverrunSec;
  const rawMinSec = effBounds.rawMinSec;
  const rawMaxSec = effBounds.rawMaxSec;
  const hardMinSec = effBounds.hardMinSec;
  const softUpperSec = effBounds.softUpperSec;
  const splicePolicy: MashupSplicePolicy = options.splicePolicy ?? "smart_compatible";
  const aiQualityMode: MashupAiQualityMode =
    options.useAiRanking === false ? "fast_rules" : options.aiQualityMode ?? "director_deep";

  const diffs: CutMutationDiffDto[] = [];
  let plannerUsed: "local_rules" | "cloud_ai" = "local_rules";
  let aiModelUsed: string | null = null;
  let aiDegradedReason: string | null = null;
  let screenwriter: ScreenwriterAiJson | null = null;
  const isVisionUsed =
    aiQualityMode === "vision_director" && resolveAiRouteCandidates("vision").length > 0;

  // Stage 1: Screenwriter AI
  if (aiQualityMode !== "fast_rules") {
    options.onProgress?.(74, "首席编剧 AI 正在通读全部多源剧情、精定前贴边界与悬念断崖…");
    const swOutcome = await runScreenwriterAgent({
      dramaTitle: options.dramaTitle,
      sources: activeSources,
      subtitlesBySourceId: options.subtitlesBySourceId,
      aiQualityMode,
      minDurationSec: hardMinSec,
      maxDurationSec: rawMaxSec,
      clipCount: options.clipCount,
      signal: options.signal,
    });
    warnings.push(...swOutcome.failoverLogs);
    if (swOutcome.ok) {
      screenwriter = swOutcome.data;
      plannerUsed = "cloud_ai";
      aiModelUsed = swOutcome.modelUsed;
      applyScreenwriterAnnotationsToSources({
        screenwriter,
        activeSources,
        audioBySourceId,
        diffs,
        subtitlesBySourceId: options.subtitlesBySourceId,
      });
    } else {
      aiDegradedReason = `AI 编剧阶段未成功（已诚实降级到本地规则）：${swOutcome.errorMessage}`;
      warnings.push(aiDegradedReason);
    }
  }

  // Stage 2: Candidate Pools + Matrix Solver per orientation group
  options.onProgress?.(82, "导演求解器正在编排唯一悬念矩阵并锁定严格时长红线…");
  const groups: Array<{ orientation: "portrait" | "landscape"; list: MashupSourceItemDto[] }> = [];
  if (options.orientationMode === "auto_group") {
    const portrait = activeSources.filter((s) => s.effectiveOrientation === "portrait");
    const landscape = activeSources.filter((s) => s.effectiveOrientation === "landscape");
    if (portrait.length > 0) groups.push({ orientation: "portrait", list: portrait });
    if (landscape.length > 0) groups.push({ orientation: "landscape", list: landscape });
  } else {
    const forced = options.orientationMode === "force_landscape" ? "landscape" : "portrait";
    groups.push({ orientation: forced, list: activeSources });
  }

  const { endingsBySource, pcmEndingsBySource, reportEndings } = buildEndingPoolBySource({
    activeSources,
    screenwriter,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
  });

  const allReportHooks: MashupDirectorReportDto["topHooks"] = [];
  const rawClips: MashupClipDto[] = [];
  let usedComboKeys = new Set<string>();
  let usedEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];
  const initialHookUseCount = new Map<string, number>();
  for (const lk of lockedClips) {
    const hookSeg = lk.segments.find((s) => s.role === "hook");
    const lockedHookIds = [
      `hook_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `ff_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `ff_loc_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `open_${lk.hookSourceId}`,
      ...(lk.hookSourceId.startsWith("bank_") ? [lk.hookSourceId] : []),
    ];
    for (const id of lockedHookIds) initialHookUseCount.set(id, (initialHookUseCount.get(id) ?? 0) + 1);
    const lastBody = [...lk.segments].reverse().find((s) => s.role !== "outro");
    if (lastBody) {
      usedEndings.push({
        sourceId: lastBody.sourceId,
        endSec: lastBody.trimEndSec,
        quote: lk.endText || "",
      });
    }
  }

  const maxLockedNo = lockedClips.reduce((max, c) => Math.max(max, c.no), 0);
  let clipNoCounter = maxLockedNo + 1;
  // 缺条诊断：记录各组前贴池/实际排片，用于 finalClips < clipCount 时给出真实瓶颈原因
  const stage2GroupStats: Array<{
    orientation: "portrait" | "landscape";
    target: number;
    produced: number;
    hookPoolSize: number;
    distinctHookSources: number;
    sourceCount: number;
  }> = [];
  // M2: 逐组递减剩余额度，确保总产出永不超过 remainingClipCount
  let leftCount = remainingClipCount;
  for (const grp of groups) {
    if (leftCount <= 0) break;
    const grpTargetCount =
      groups.length === 1
        ? leftCount
        : Math.max(1, Math.min(leftCount, Math.round(remainingClipCount * (grp.list.length / activeSources.length))));
    const canvas = targetCanvasFor(grp.orientation, options.orientationMode);

    const { hookPool, reserveOpenings, reportHooks } = buildHookPoolForGroup({
      groupSources: grp.list,
      groupOrientation: grp.orientation,
      canvas,
      grpTargetCount,
      screenwriter,
      subtitlesBySourceId: options.subtitlesBySourceId,
      audioBySourceId,
      extraHooks: options.extraHooks,
    });
    allReportHooks.push(...reportHooks);

    const bodyArcs = buildBodyArcsForGroup({
      groupSources: grp.list,
      hardMinSec,
      subtitlesBySourceId: options.subtitlesBySourceId,
      audioBySourceId,
    });

    const groupOptions = {
      dramaTitle: options.dramaTitle,
      groupOrientation: grp.orientation,
      groupSources: grp.list,
      orientationMode: options.orientationMode,
      grpTargetCount,
      startClipNo: clipNoCounter,
      hookPool,
      bodyArcs,
      endingsBySource,
      splicePoints: options.splicePoints,
      splicePolicy,
      outros: options.outros,
      outroSelectionMode: options.outroSelectionMode ?? "auto",
      depthMode: options.depthMode,
      enableTransitionWhoosh: options.enableTransitionWhoosh,
      durationMode,
      targetDurationSec: options.targetDurationSec,
      hardMinSec,
      rawMaxSec,
      softUpperSec,
      subtitlesBySourceId: options.subtitlesBySourceId,
      audioBySourceId,
      lufsBySourceId,
      plannerUsed,
      isVisionUsed,
      initialHookUseCount,
      avoidFps,
    };
    // 每轮均从已锁定和先前分组的占用状态重排，丢弃试排产生的占用和缺条告警。
    const solveGroup = () => {
      const state = {
        usedComboKeys: new Set(usedComboKeys), usedEndings: [...usedEndings],
        warnings: [] as string[], diffs: [] as CutMutationDiffDto[],
      };
      const result = solveMashupMatrixForGroup({ ...groupOptions, ...state });
      return { ...result, ...state };
    };
    let solved = solveGroup();
    for (const opening of reserveOpenings) {
      if (solved.clips.length >= grpTargetCount) break;
      if ((initialHookUseCount.get(opening.id) ?? 0) >= 2) continue;
      hookPool.push(opening);
      hookPool.sort((a, b) => b.score - a.score);
      const retry = solveGroup();
      if (retry.clips.length > solved.clips.length && retry.clips.every((c) => c.durationCompliant)) solved = retry;
    }
    usedComboKeys = solved.usedComboKeys;
    usedEndings = solved.usedEndings;
    warnings.push(...solved.warnings);
    diffs.push(...solved.diffs);
    rawClips.push(...solved.clips);
    stage2GroupStats.push({
      orientation: grp.orientation,
      target: grpTargetCount,
      produced: solved.clips.length,
      hookPoolSize: hookPool.length,
      distinctHookSources: new Set(hookPool.map((h) => h.source.id)).size,
      sourceCount: grp.list.length,
    });
    clipNoCounter = solved.nextClipNo;
    leftCount -= solved.clips.length;
  }

  // Stage 3: Critic AI Final Review
  if (plannerUsed === "cloud_ai" && rawClips.length > 0) {
    options.onProgress?.(88, "质检总监 AI 正在逐条终审剧情连贯度、悬念尾与判词…");
    const criticRes = await runDirectorCriticAgent({
      dramaTitle: options.dramaTitle,
      logline: screenwriter?.logline || options.dramaTitle,
      clips: rawClips,
      subtitlesBySourceId: options.subtitlesBySourceId,
      splicePoints: options.splicePoints,
      signal: options.signal,
    });
    warnings.push(...criticRes.failoverLogs);
    if (criticRes.ok) {
      applyCriticReviewsToClips({
        reviews: criticRes.data.clipReviews ?? [],
        clips: rawClips,
        sources: activeSources,
        subtitlesBySourceId: options.subtitlesBySourceId,
        hardMinSec,
        softUpperSec,
        diffs,
      });
    } else {
      warnings.push(`Critic 终审阶段跳过（${criticRes.errorMessage}），保留导演主方案`);
    }
  }

  // Lock numbers before any gate: every diff now addresses the same final clip number.
  const auditedClips: MashupClipDto[] = [...lockedClips, ...rawClips];
  const rejectedSeams = sanitizeClipJoinSeams({
    clips: auditedClips,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
    diffs,
  });
  if (rejectedSeams.size) warnings.push(`跨源前贴或正片入口无完整句间隙，已拒绝 ${rejectedSeams.size} 条不安全接缝`);
  snapClipSeamsToAvoidFlashFrames({
    clips: auditedClips,
    sceneCutsBySourceId,
    audioBySourceId,
    diffs,
  });

  options.onProgress?.(92, "正在执行独立 04 原片 PCM 三轮音频闸门校验…");
  const audited = await auditPlannedMashupTails({
    clips: auditedClips,
    sources: activeSources,
    endingsBySource: pcmEndingsBySource,
    audioBySourceId,
    subtitlesBySourceId: options.subtitlesBySourceId,
    hardMinSec,
    softUpperSec,
    signal: options.signal,
  });
  diffs.push(...audited.diffs);

  const gateAuditedClips = audited.clips;

  // Stage 5: Independent Clip Quality Oracle (5 Raw-Signal Gates + Auto-Repair)
  options.onProgress?.(93, "成片体检官正在执行 5 项独立质检与自动修复…");
  const oracleRes = await auditAndRepairMashupClips({
    clips: gateAuditedClips,
    sources: activeSources,
    splicePoints: options.splicePoints,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
    energyVecsBySourceId: options.energyVecsBySourceId,
    hardMinSec,
    softUpperSec,
    diffs,
    endingsBySource,
    checkVisualTail: options.checkVisualTail ?? true,
    signal: options.signal,
  });
  const finalClips = [...oracleRes.clips].sort((a, b) => a.no - b.no);
  // Fix Pass A：锁定条目在 Oracle / 避让闸门之后原样还原（字节级冻结；若原条目为 blocked 仍保持 blocked 拦截导出）
  for (let i = 0; i < finalClips.length; i++) {
    const snap = finalClips[i].locked ? lockedSnapshotByNo.get(finalClips[i].no) : undefined;
    if (snap) finalClips[i] = JSON.parse(JSON.stringify(snap)) as MashupClipDto;
  }

  // 后置全批结尾防撞自动避让：Oracle 拆换源回退主源 / 收紧片尾后，多条成片可能落到同一个 src@bodyEnd，
  // 或跨源末句台词高度重合；必须在 reconcile 与最终 originality/validation 之前统一化解，避免 Step 3 唯一性禁导出。
  const postGateEndingRepaired = resolvePostGateEndingCollisions({
    clips: finalClips,
    sources: activeSources,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
    endingsBySource,
    hardMinSec,
    softUpperSec,
    diffs,
    warnings,
  });
  if (postGateEndingRepaired > 0) {
    options.onProgress?.(
      94,
      `终检已自动避让 ${postGateEndingRepaired} 条同批重复结尾，保障全批结尾唯一可导出…`,
    );
  }

  // 实际产出 < 目标条数：把真实瓶颈原因清晰写入 warnings（不静默少出片）
  // Final raw-source PCM replay runs after every Oracle fallback and post-gate
  // ending replacement. This prevents a pre-mutation envelope verdict from
  // being carried into the final clip or its health summary.
  options.onProgress?.(95, "final raw PCM recheck after tail mutations");
  const finalPcmAudited = await auditPlannedMashupTails({
    clips: finalClips,
    sources: activeSources,
    endingsBySource: pcmEndingsBySource,
    audioBySourceId,
    subtitlesBySourceId: options.subtitlesBySourceId,
    hardMinSec,
    softUpperSec,
    signal: options.signal,
  });
  diffs.push(...finalPcmAudited.diffs);
  finalClips.splice(0, finalClips.length, ...finalPcmAudited.clips.sort((a, b) => a.no - b.no));
  for (let i = 0; i < finalClips.length; i++) {
    const snap = finalClips[i].locked ? lockedSnapshotByNo.get(finalClips[i].no) : undefined;
    if (snap) finalClips[i] = JSON.parse(JSON.stringify(snap)) as MashupClipDto;
    syncClipAudioHealthFromFinalPcm(finalClips[i]);
  }

  if (finalClips.length < options.clipCount) {
    const shortage = options.clipCount - finalClips.length;
    const detail = stage2GroupStats
      .map(
        (g) =>
          `${g.orientation === "portrait" ? "竖屏组" : "横屏组"}目标 ${g.target} 条仅排出 ${g.produced} 条（活跃源 ${g.sourceCount} 条、可用前贴 ${g.hookPoolSize} 个来自 ${g.distinctHookSources} 条源，同开头复用 ≤2 次上限约 ${g.hookPoolSize * 2} 条，且需满足时长红线/唯一结尾/防撞）`,
      )
      .join("；");
    warnings.push(
      `实际产出 ${finalClips.length} 条，少于目标 ${options.clipCount} 条（少 ${shortage} 条）：${detail || "时长红线、唯一结尾与同开头复用 ≤2 次约束下已无更多合法组合"}。可增加源素材数量或时长，或下调目标条数/放宽时长区间后重试。`,
    );
  }

  // Post-processing reconciliation: sync metadata and final hard health facts after all repairs
  reconcileClipsAfterPostProcessing(
    finalClips,
    activeSources,
    options.subtitlesBySourceId,
    diffs,
    plannerUsed,
    options.splicePoints,
    activeSources,
  );

  // Gate-time IDs are unique above the largest locked number; display IDs may now be compacted
  // only together with every diff that was attributed during the gates.
  // Fix Pass A（Round 2 · Important #1）：锁定条目保留原 clip.no（含编号在内 100% 字节级冻结），
  // 未锁定条目按原 gate 编号升序依次填补最小未占用正整数，diffs.clipNo 同步映射，全批编号严格唯一。
  const noRemap = new Map<number, number>();
  const sortedFinalClips = [...finalClips].sort((a, b) => a.no - b.no);
  const usedNos = new Set<number>(
    sortedFinalClips.filter((c) => c.locked).map((c) => c.no),
  );
  let nextFreeNo = 1;
  for (const clip of sortedFinalClips) {
    if (clip.locked) continue;
    while (usedNos.has(nextFreeNo)) nextFreeNo++;
    if (clip.no !== nextFreeNo) noRemap.set(clip.no, nextFreeNo);
    usedNos.add(nextFreeNo);
  }
  if (noRemap.size > 0) {
    for (const clip of sortedFinalClips) {
      if (clip.locked) continue;
      const nextNo = noRemap.get(clip.no);
      if (nextNo !== undefined) clip.no = nextNo;
    }
    for (const diff of diffs) {
      const nextNo = noRemap.get(diff.clipNo);
      if (nextNo !== undefined) diff.clipNo = nextNo;
    }
  }
  // 按最终展示编号升序归位（锁定条保持原号，未锁条填入空位后整体仍按 no 排序）
  sortedFinalClips.sort((a, b) => a.no - b.no);
  finalClips.splice(0, finalClips.length, ...sortedFinalClips);

  // Reconciliation may turn a formerly safe bridge into a hard reject; summaries must follow it.
  const healthSummary = summarizeBatchHealth(finalClips);

  let avoidedPublishedCount = 0;
  if (avoidFps.length > 0) {
    for (const fp of avoidFps) {
      const hitAny = finalClips.some(
        (c) =>
          matchPublishedMashupSig(c.hookSourceId, c.hookText, fp.hookSig) &&
          matchPublishedMashupSig(c.bodySourceIds[c.bodySourceIds.length - 1] ?? "", c.endText, fp.endSig),
      );
      if (!hitAny) avoidedPublishedCount++;
    }
  }

  refreshMashupClipOriginality(finalClips, options.sources, plannerUsed);
  const validation = validateMashupPlan(finalClips, options.sources, {
    minDurationSec: hardMinSec,
    maxDurationSec: rawMaxSec,
    softMaxOverrunSec,
  });

  const orientCounts = new Map<"portrait" | "landscape", number>();
  for (const c of finalClips) {
    orientCounts.set(c.orientation, (orientCounts.get(c.orientation) ?? 0) + 1);
  }
  const orientationGroups = [...orientCounts.entries()].map(([orientation, count]) => ({
    orientation,
    count,
  }));

  const directorReport: MashupDirectorReportDto | null = screenwriter
    ? {
        logline: screenwriter.logline || `《${options.dramaTitle}》多源高能混剪`,
        mainPlot: screenwriter.mainPlot || "",
        characterConflicts: (screenwriter.characterConflicts ?? []).filter(Boolean),
        storyEntryGroups: screenwriter.storyEntryGroups ?? [],
        topHooks: allReportHooks.slice(0, 12),
        topCliffhangers: reportEndings.slice(0, 16),
        strategySummary:
          screenwriter.strategySummary ||
          `AI 编剧与导演已通读 ${activeSources.length} 条源素材，规划 ${finalClips.length} 条唯一悬念混剪成片。`,
      }
    : null;

  return {
    clips: finalClips,
    detectedDramaTitle: screenwriter?.detectedDramaTitle?.trim() || null,
    plannerUsed,
    aiModelUsed,
    aiSummary:
      directorReport?.strategySummary ||
      `共盘点 ${options.sources.length} 条原片（内容去重 ${validation.duplicateSourcesSkipped} 条、矫正黑边 ${validation.blackBarSourcesFixed} 条、剥离同行片尾 ${validation.ctaStrippedCount} 条），产出 ${finalClips.length} 条混剪（唯一结尾 ${validation.uniqueEndings ?? finalClips.length}/${finalClips.length}、内容导演均分 ${validation.avgDirectorQualityScore ?? 0}、原创度均分 ${validation.avgOriginalityScore}）。`,
    aiDegradedReason,
    directorReport,
    diffs,
    warnings,
    validation,
    healthSummary,
    orientationGroups,
    audioGateRounds: Math.max(audited.rounds, finalPcmAudited.rounds),
    avoidedPublishedCount,
  };
}
