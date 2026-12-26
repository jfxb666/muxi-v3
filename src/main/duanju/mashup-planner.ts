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
  snapEndingToLastSpeechRun,
  targetCanvasFor,
  type EndingCandidate,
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

const ENDING_PLACEHOLDER_QUOTES = new Set([
  "悬念自然收尾",
  "正片自然收尾",
  "人工修改后结尾（无字幕索引可提取真实末句）",
]);

function resolveClipEndingIdentityForCollision(
  clip: MashupClipDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
): { sourceId: string; endSec: number; quote: string } | null {
  const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
  if (!lastBody) return null;
  const subs = subtitlesBySourceId.get(lastBody.sourceId) ?? [];
  const real = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
  const quote =
    !ENDING_PLACEHOLDER_QUOTES.has(real)
      ? real
      : subs.length === 0 && clip.endText && !ENDING_PLACEHOLDER_QUOTES.has(clip.endText)
        ? clip.endText
        : real;
  return { sourceId: lastBody.sourceId, endSec: lastBody.trimEndSec, quote };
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
export function resolvePostGateEndingCollisions(options: {
  clips: MashupClipDto[];
  sources: MashupSourceItemDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  endingsBySource?: Map<string, EndingCandidate[]>;
  hardMinSec: number;
  softUpperSec: number;
  diffs: CutMutationDiffDto[];
}): number {
  const {
    clips,
    sources,
    subtitlesBySourceId,
    audioBySourceId,
    hardMinSec,
    softUpperSec,
    diffs,
  } = options;
  const srcById = new Map(sources.map((s) => [s.id, s]));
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

    const tryCandidate = (
      rawEnd: number,
      hintQuote: string | undefined,
    ): { endSec: number; quote: string } | null => {
      if (!Number.isFinite(rawEnd)) return null;
      if (!(rawEnd > lastBody.trimStartSec + 15) || rawEnd > src.bodyEndSec) return null;
      const snapped = snapEndingToLastSpeechRun(
        rawEnd,
        lastBody.trimStartSec + 15,
        src.bodyEndSec,
        audioEp,
      );
      if (!(snapped > lastBody.trimStartSec + 15) || snapped > src.bodyEndSec) return null;
      const newTotal = Math.round((otherOut + (snapped - lastBody.trimStartSec) / speed) * 100) / 100;
      if (newTotal < hardMinSec - 0.5 || newTotal > softUpperSec + 0.5) return null;
      // 对齐后的尾点必须落在真实静音区、不切人声、不越下一句
      const audioVerdict = evaluatePrecomputedEndingAudioForResolvedCut(
        lastBody.sourceId,
        snapped,
        audioBySourceId,
      );
      if (audioVerdict && !audioVerdict.ok) return null;
      let quote = findRealEndTextForSegment({ ...lastBody, trimEndSec: snapped }, subtitlesBySourceId);
      if (
        ENDING_PLACEHOLDER_QUOTES.has(quote) &&
        hintQuote &&
        hintQuote.trim() &&
        !ENDING_PLACEHOLDER_QUOTES.has(hintQuote.trim())
      ) {
        quote = hintQuote.trim().slice(0, 72);
      }
      const identity = { sourceId: lastBody.sourceId, endSec: snapped, quote };
      if (collidesWithBatch(identity)) return null;
      return { endSec: snapped, quote };
    };

    // 第一优先：clip.candidateEndings（同源）→ endingsBySource（同源，必要时现场生成）
    const poolCandidates: Array<{ endSec: number; quote: string; score: number; tier: number }> = [];
    for (const ce of clip.candidateEndings ?? []) {
      if (ce.sourceId !== lastBody.sourceId) continue;
      if (!Number.isFinite(ce.endSec)) continue;
      poolCandidates.push({
        endSec: ce.endSec,
        quote: ce.text ?? "",
        score: Number.isFinite(ce.score) ? ce.score : 7.5,
        tier: 0,
      });
    }
    for (const e of getEndingPoolForSource(src)) {
      if (e.sourceId !== lastBody.sourceId) continue;
      if (!Number.isFinite(e.endSec)) continue;
      poolCandidates.push({
        endSec: e.endSec,
        quote: e.quote ?? "",
        score: Number.isFinite(e.score) ? e.score : 7.0,
        tier: 1,
      });
    }
    poolCandidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (b.score !== a.score) return b.score - a.score;
      return Math.abs(a.endSec - originalEnd) - Math.abs(b.endSec - originalEnd);
    });

    let chosen: { endSec: number; quote: string } | null = null;
    for (const cand of poolCandidates) {
      const res = tryCandidate(cand.endSec, cand.quote);
      if (res) {
        chosen = res;
        break;
      }
    }

    // 第二优先（极短素材同源备选仍无解）：在 [minValidEnd, bodyEndSec] 内按字幕句尾/音频静音 run/静音网格扫描，
    // 挑选离原尾最近且不碰撞的合法句尾。
    if (!chosen && maxValidEnd > minValidEnd) {
      const scanCandidates: Array<{ endSec: number; quote: string; score: number; tier: number }> = [];
      for (const l of subtitlesBySourceId.get(lastBody.sourceId) ?? []) {
        if (l.absEndSec + 0.25 > lastBody.trimStartSec + 15 && l.absEndSec + 0.25 <= src.bodyEndSec) {
          scanCandidates.push({ endSec: l.absEndSec + 0.25, quote: l.text, score: 6.8, tier: 2 });
        }
      }
      if (audioEp) {
        for (const r of audioEp.runs) {
          if (r.absEndSec + 0.28 > lastBody.trimStartSec + 15 && r.absEndSec + 0.28 <= src.bodyEndSec) {
            scanCandidates.push({ endSec: r.absEndSec + 0.28, quote: "", score: 6.8, tier: 2 });
          }
        }
      }
      for (let t = minValidEnd + 0.5; t <= maxValidEnd; t += 0.5) {
        scanCandidates.push({ endSec: Math.round(t * 100) / 100, quote: "", score: 6.0, tier: 3 });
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
        break;
      }
    }

    if (chosen) {
      const oldEnd = lastBody.trimEndSec;
      lastBody.trimEndSec = chosen.endSec;
      lastBody.durationSec = Math.round((chosen.endSec - lastBody.trimStartSec) * 100) / 100;
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      const realAfter = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
      clip.endText = !ENDING_PLACEHOLDER_QUOTES.has(realAfter)
        ? realAfter
        : chosen.quote || realAfter;
      clip.durationCompliant =
        clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;

      // 按预计算包络/静音更新音频闸门状态与时长健康项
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
        const nextChecks = clip.health.checks.map((c) => {
          if (c.gate === "duration_bounds") return durationCheck;
          if (c.gate === "audio_cut_clean" && audioVerdict) {
            return audioVerdict.ok
              ? {
                  gate: "audio_cut_clean" as const,
                  label: c.label,
                  status: "pass" as const,
                  metric: "静音区实测通过",
                  message: audioVerdict.note,
                }
              : {
                  gate: "audio_cut_clean" as const,
                  label: c.label,
                  status: "repaired_warn" as const,
                  metric: audioVerdict.status === "failed" ? "需复核" : "未实测",
                  message: audioVerdict.note,
                };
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
  });
  if (postGateEndingRepaired > 0) {
    options.onProgress?.(
      94,
      `终检已自动避让 ${postGateEndingRepaired} 条同批重复结尾，保障全批结尾唯一可导出…`,
    );
  }

  // 实际产出 < 目标条数：把真实瓶颈原因清晰写入 warnings（不静默少出片）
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
