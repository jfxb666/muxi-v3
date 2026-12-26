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
  buildHookPoolForGroup,
  targetCanvasFor,
} from "./mashup-candidate-pools";
import {
  computeDirectorQualityScore,
  computeOriginalityScore,
  areMashupEndingsColliding,
  evaluateHookToBodyLink,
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
  findRealEndTextForSegment,
  sanitizeClipJoinSeams,
  snapClipSeamsToAvoidFlashFrames,
} from "./mashup-seam-gate";
import { computeWallClockDurationSec } from "./mashup-policy";
import type { SubtitleLine } from "./subtitle-extractor";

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
    const hookSeg = clip.segments.find((s) => s.role === "hook");
    const bodySeg = clip.segments.find((s) => s.role === "body");
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");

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
              isFlashForward: clip.hookOrigin === "local_flash_forward" || clip.hookOrigin === "ai_flash_forward",
              ...(hookSrc.storyEntryGroup ? { bestEntryGroup: hookSrc.storyEntryGroup } : {}),
            },
            body: bodySrc,
            arcStartSec: bodySeg.trimStartSec,
            subtitlesBySourceId,
            splicePoints,
            groupSources,
          });
          clip.hookToBodyBridge = link.bridge;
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

      // 5) 完整重算 directorQuality（含 durationCompliance / narrativeCoherence / totalScore / level）
      if (clip.directorQuality) {
        const hookScore = Math.min(10, (clip.originality.totalScore / 100) * 10 + 2);
        const endingScore = Math.min(10, 6.5 + clip.originality.totalScore / 40);
        clip.directorQuality = computeDirectorQualityScore({
          hookScore,
          hookDurationSec: clip.hookDurationSec ?? 0,
          endingScore,
          hasDistinctHook: Boolean(hookSrcObj?.hasDistinctHook || clip.hookOrigin?.includes("flash_forward")),
          entryMatched: clip.hookToBodyBridge?.relation === "entry_group_matched",
          speedDeltaMax: Math.max(0, ...clip.segments.flatMap((seg, idx, segs) => {
            if (seg.role !== "body" || segs[idx + 1]?.role !== "body_splice") return [];
            const next = segs[idx + 1];
            return splicePoints.filter((sp) =>
              ((sp.sourceIdA === seg.sourceId && sp.sourceIdB === next.sourceId) ||
                (sp.sourceIdB === seg.sourceId && sp.sourceIdA === next.sourceId)) &&
              Math.abs((sp.sourceIdA === seg.sourceId ? sp.timeA : sp.timeB) - seg.trimEndSec) <= 3,
            ).map((sp) => sp.speedRatioDelta ?? 0);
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

    // Refresh endText only when the end was actually changed by repairs, or when it's a placeholder
    const endChanged = clipDiffs.some((d) => d.field === "endAbsSec" || d.field === "midSplice");
    const endIsPlaceholder = !clip.endText || clip.endText === "悬念自然收尾";
    if (lastBody && (endChanged || endIsPlaceholder)) {
      clip.endText = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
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
    if (!c.audioCheckOk) {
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
    audioPassCount: clips.filter((c) => c.audioCheckStatus === "pass" && c.audioCheckOk).length,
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

  // I8: 深拷贝冻结 locked clips，确保 Oracle/gate 永远无法修改用户已锁定的条目
  const lockedClips: MashupClipDto[] = (options.lockedClips ?? []).map((c) => ({
    ...c,
    locked: true,
    segments: c.segments.map((s) => ({ ...s })),
    dedupRecipe: { ...c.dedupRecipe },
    originality: { ...c.originality, breakdown: c.originality.breakdown.map((b) => ({ ...b })) },
    ...(c.directorQuality ? { directorQuality: { ...c.directorQuality, notes: [...c.directorQuality.notes] } } : {}),
    ...(c.candidateEndings ? { candidateEndings: c.candidateEndings.map((ce) => ({ ...ce })) } : {}),
    ...(c.hookToBodyBridge ? { hookToBodyBridge: { ...c.hookToBodyBridge } } : {}),
  }));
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

  const durationMode: MashupDurationMode = options.durationMode ?? "strict_range";
  const softMaxOverrunSec = options.softMaxOverrunSec ?? 20;
  const rawMinSec =
    durationMode === "target_exact" && options.targetDurationSec
      ? Math.max(options.minDurationSec, options.targetDurationSec - (options.durationToleranceSec ?? 15))
      : options.minDurationSec;
  const rawMaxSec =
    durationMode === "target_exact" && options.targetDurationSec
      ? options.targetDurationSec + (options.durationToleranceSec ?? 15)
      : Math.max(rawMinSec + 15, options.maxDurationSec);

  const hardMinSec = Math.round(rawMinSec);
  const softUpperSec = Math.round(rawMaxSec + softMaxOverrunSec);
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

  const { endingsBySource, reportEndings } = buildEndingPoolBySource({
    activeSources,
    screenwriter,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
  });

  const allReportHooks: MashupDirectorReportDto["topHooks"] = [];
  const rawClips: MashupClipDto[] = [];
  const usedComboKeys = new Set<string>();
  const usedEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];
  const initialHookUseCount = new Map<string, number>();
  for (const lk of lockedClips) {
    const hookSeg = lk.segments.find((s) => s.role === "hook");
    const lockedHookIds = [
      `hook_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `ff_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `ff_loc_${lk.hookSourceId}_${(hookSeg?.trimStartSec ?? 0).toFixed(1)}`,
      `open_${lk.hookSourceId}`,
      ...(lk.hookSourceId.startsWith("bank_") ? [`bank_${lk.hookSourceId}`] : []),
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
  // M2: 逐组递减剩余额度，确保总产出永不超过 remainingClipCount
  let leftCount = remainingClipCount;
  for (const grp of groups) {
    if (leftCount <= 0) break;
    const grpTargetCount =
      groups.length === 1
        ? leftCount
        : Math.max(1, Math.min(leftCount, Math.round(remainingClipCount * (grp.list.length / activeSources.length))));
    const canvas = targetCanvasFor(grp.orientation, options.orientationMode);

    const { hookPool, reportHooks } = buildHookPoolForGroup({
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

    const solved = solveMashupMatrixForGroup({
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
      lufsBySourceId,
      plannerUsed,
      isVisionUsed,
      usedComboKeys,
      usedEndings,
      initialHookUseCount,
      avoidFps,
      warnings,
    });
    rawClips.push(...solved.clips);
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
  sanitizeClipJoinSeams({
    clips: auditedClips,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
    diffs,
  });
  snapClipSeamsToAvoidFlashFrames({
    clips: auditedClips,
    sceneCutsBySourceId,
    audioBySourceId,
    diffs,
  });

  options.onProgress?.(92, "正在执行独立 04 原片 PCM 三轮音频闸门校验…");
  const audited = await auditMashupClipsOnRawPcm({
    clips: auditedClips,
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
    checkVisualTail: options.checkVisualTail ?? true,
    signal: options.signal,
  });
  const finalClips = [...oracleRes.clips].sort((a, b) => a.no - b.no);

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
  const noRemap = new Map<number, number>();
  const sortedFinalClips = [...finalClips].sort((a, b) => a.no - b.no);
  sortedFinalClips.forEach((clip, idx) => {
    if (clip.no !== idx + 1) noRemap.set(clip.no, idx + 1);
  });
  if (noRemap.size > 0) {
    for (const clip of sortedFinalClips) {
      const nextNo = noRemap.get(clip.no);
      if (nextNo !== undefined) clip.no = nextNo;
    }
    for (const diff of diffs) {
      const nextNo = noRemap.get(diff.clipNo);
      if (nextNo !== undefined) diff.clipNo = nextNo;
    }
    finalClips.splice(0, finalClips.length, ...sortedFinalClips);
  }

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
    audioGateRounds: audited.rounds,
    avoidedPublishedCount,
  };
}
