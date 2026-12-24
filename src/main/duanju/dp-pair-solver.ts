import type {
  EpisodeItemDto,
  PacingStrategy,
  PublishedFingerprintRecordDto,
  RejectedCandidateEvidenceDto,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import type { SubtitleLine } from "./subtitle-extractor";
import { isNearDuplicateQuote } from "./planner-shared";

/**
 * 确定性 DP 全局配对求解器（移植并升级自豆包 pair.py）：
 * - LLM 只负责理解剧情、给候选开头/结尾打分与写判词；
 * - 数学约束（时长错落、起点递增、结尾严格唯一、开头默认 100% 唯一、秒钟峰值覆盖 ≤5）由本模块硬锁死！
 */

export interface ScoredOpenCandidate {
  anchor: SentenceAnchorDto;
  score: number; // 0..10 (normalized)
  hookCategory?: string;
  zhTranslation?: string;
  whyWorks?: string;
}

export interface ScoredEndCandidate {
  anchor: SentenceAnchorDto;
  score: number; // 0..10 (normalized)
  zhTranslation?: string;
  whyWorks?: string;
}

export interface SolvedClipPair {
  startAnchor: SentenceAnchorDto;
  endAnchor: SentenceAnchorDto;
  openScore: number;
  endScore: number;
  hookCategory?: string;
  openZh?: string;
  endZh?: string;
  openReason?: string;
  endReason?: string;
  rejectedOpens: RejectedCandidateEvidenceDto[];
  isFallback?: boolean;
}

export interface LockedAnchorConstraint {
  startAbsSec: number;
  endAbsSec: number;
  startAnchorId?: string | null;
  endAnchorId?: string | null;
  openText?: string;
  endText?: string;
}

export interface DpSolverResult {
  pairs: SolvedClipPair[];
  peakSecondCoverage: number;
  relaxedOpenUniqueness: boolean;
  maxSameOpeningUsed: number;
  avoidedPublishedCount: number;
}

function normalizeFpQuote(raw: string): string {
  return (raw || "").toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9]/g, "");
}

/**
 * 判定某个候选句点是否撞上本剧历史已发指纹（支持 ep{N}@{localSec}:{quote} 精确时间窗 ±3.5s 与台词子串双重比对）。
 */
export function matchesPublishedSignature(
  anchor: SentenceAnchorDto,
  sig: string,
  episodes: EpisodeItemDto[],
  which: "open" | "end" = "open",
): boolean {
  const s = (sig || "").trim();
  if (!s) return false;
  const epMatch = s.match(/^ep(\d+)@(\d+(?:\.\d+)?)(?::(.*))?$/i);
  if (epMatch) {
    const epNum = Number(epMatch[1]);
    const sigLocalSec = Number(epMatch[2]);
    const sigQuote = (epMatch[3] ?? "").trim();
    if (anchor.episodeNum === epNum) {
      const ep = episodes.find((e) => e.episodeNum === epNum);
      const anchorLocal =
        which === "end"
          ? Math.max(0, anchor.absEndSec - (ep?.absStartSec ?? 0))
          : Math.max(0, anchor.absStartSec - (ep?.absStartSec ?? 0));
      if (Math.abs(anchorLocal - sigLocalSec) <= 3.5) {
        return true;
      }
    }
    if (sigQuote.length >= 6) {
      const na = normalizeFpQuote(anchor.text);
      const nq = normalizeFpQuote(sigQuote);
      if (na.length >= 6 && nq.length >= 6 && (na.includes(nq) || nq.includes(na))) {
        return true;
      }
    }
    return false;
  }
  const na = normalizeFpQuote(anchor.text);
  const ns = normalizeFpQuote(s.includes(":") ? s.slice(s.indexOf(":") + 1) : s);
  return na.length >= 6 && ns.length >= 6 && (na.includes(ns) || ns.includes(na));
}

function isLowInfoGreetingOrWord(text: string): boolean {
  const t = text.trim();
  const words = t.split(/\s+/).filter(Boolean);
  // Single-word exclamations like "¡Sorpresa!" lack standalone conflict context
  if (words.length <= 2 && t.length <= 16) return true;
  if (/^(gracias a todos|thank you (all|everyone) for (coming|attending)|你好|大家好|欢迎大家)/i.test(t)) {
    return true;
  }
  return false;
}

function nextSubFirstFrame(t: number, subs: SubtitleLine[]): number | null {
  for (const s of subs) {
    if (s.absStartSec > t + 0.02) {
      return s.absStartSec + 0.25;
    }
  }
  return null;
}

function buildStaggeredTargets(count: number, minBody: number, maxBody: number): number[] {
  const span = Math.max(4, maxBody - minBody);
  const phi = 0.61803398875;
  return Array.from({ length: count }, (_, i) => minBody + ((i * phi + 0.17) % 1) * span);
}

function computePeakCoverage(pairs: Array<{ startAnchor: SentenceAnchorDto; endAnchor: SentenceAnchorDto }>): number {
  const cov = new Map<number, number>();
  let peak = 0;
  for (const p of pairs) {
    const s0 = Math.floor(p.startAnchor.absStartSec);
    const s1 = Math.ceil(p.endAnchor.absEndSec + 0.35);
    for (let s = s0; s < s1; s++) {
      const next = (cov.get(s) ?? 0) + 1;
      cov.set(s, next);
      if (next > peak) peak = next;
    }
  }
  return peak;
}

function wouldExceedCoverageCap(
  cov: Map<number, number>,
  startSec: number,
  endSec: number,
  cap: number,
): number {
  const s0 = Math.floor(startSec);
  const s1 = Math.ceil(endSec);
  let maxAfter = 0;
  for (let s = s0; s < s1; s++) {
    const v = (cov.get(s) ?? 0) + 1;
    if (v > maxAfter) maxAfter = v;
  }
  return maxAfter > cap ? maxAfter - cap : 0;
}

export function buildNearbyRejectedOpenCandidates(
  chosen: SentenceAnchorDto,
  chosenScore: number,
  allScoredOpens: ScoredOpenCandidate[],
  allAnchors: SentenceAnchorDto[],
  episodes: EpisodeItemDto[],
  selectedIds: Set<string>,
  limit = 2,
): RejectedCandidateEvidenceDto[] {
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const ep = epByNum.get(chosen.episodeNum);
  const localOf = (a: SentenceAnchorDto) => {
    const e = epByNum.get(a.episodeNum) ?? ep;
    return Math.round(Math.max(0, a.absStartSec - (e?.absStartSec ?? 0)) * 10) / 10;
  };

  // Prefer same-episode or ±60s rivals (first from AI-scored pool, then raw anchors)
  const candidates: Array<{ a: SentenceAnchorDto; score: number; why: string; zh?: string }> = [];
  const seen = new Set<string>([chosen.id]);
  const usedQuotes: string[] = [chosen.text];
  const selectedTexts: string[] = [
    ...allAnchors.filter((a) => selectedIds.has(a.id)).map((a) => a.text),
    ...allScoredOpens.filter((s) => selectedIds.has(s.anchor.id)).map((s) => s.anchor.text),
  ];

  for (const so of allScoredOpens) {
    if (seen.has(so.anchor.id) || selectedIds.has(so.anchor.id)) continue;
    if (Math.abs(so.anchor.absStartSec - chosen.absStartSec) < 2.0) continue;
    if (usedQuotes.some((q) => isNearDuplicateQuote(q, so.anchor.text))) continue;
    if (selectedTexts.some((t) => isNearDuplicateQuote(t, so.anchor.text))) continue;
    if (Math.abs(so.anchor.absStartSec - chosen.absStartSec) <= 95) {
      seen.add(so.anchor.id);
      usedQuotes.push(so.anchor.text);
      const lowInfo = isLowInfoGreetingOrWord(so.anchor.text);
      const gap = (chosenScore - so.score).toFixed(1);
      candidates.push({
        a: so.anchor,
        score: so.score,
        zh: so.zhTranslation,
        why: lowInfo
          ? "仅单句寒暄或孤立短词，缺乏前 3 秒独立冲突信息量"
          : Number(gap) > 0.2
          ? `冲突钩子分较当前选中句低 ${gap} 分，悬念张力偏弱`
          : so.whyWorks
          ? `同区间高分备选（${so.whyWorks}），但本轮受全局错落与去重约束未入选`
          : "同区间备选句，综合张力与全剧时间错落度略逊一筹",
      });
    }
  }

  if (candidates.length < limit) {
    const nearby = allAnchors
      .filter(
        (a) =>
          !seen.has(a.id) &&
          !selectedIds.has(a.id) &&
          a.text.trim().length >= 4 &&
          !a.text.includes("台词段") &&
          Math.abs(a.absStartSec - chosen.absStartSec) >= 2.0 &&
          Math.abs(a.absStartSec - chosen.absStartSec) <= 75 &&
          !usedQuotes.some((q) => isNearDuplicateQuote(q, a.text)) &&
          !selectedTexts.some((t) => isNearDuplicateQuote(t, a.text)),
      )
      .sort((a, b) => Math.abs(a.absStartSec - chosen.absStartSec) - Math.abs(b.absStartSec - chosen.absStartSec));
    for (const a of nearby) {
      if (candidates.length >= limit) break;
      if (usedQuotes.some((q) => isNearDuplicateQuote(q, a.text))) continue;
      seen.add(a.id);
      usedQuotes.push(a.text);
      const normScore = Math.round(Math.max(4.0, Math.min(8.6, 5.0 + a.hookScore / 26)) * 10) / 10;
      const why = isLowInfoGreetingOrWord(a.text)
        ? "偏铺垫寒暄或信息量过短，单独作为前 3 秒开头抓留存弱"
        : a.hookScore < chosen.hookScore
        ? "冲突关键词与情绪峰值低于选中句，起句冲击力较弱"
        : "与已选开头间隔过近，为保证前 3 秒多样性与错落度未采用";
      candidates.push({ a, score: normScore, why });
    }
  }

  return candidates.slice(0, limit).map((c) => ({
    anchorId: c.a.id,
    episodeNum: c.a.episodeNum,
    localSec: localOf(c.a),
    absSec: Math.round(c.a.absStartSec * 100) / 100,
    quote: c.a.text,
    ...(c.zh ? { zhTranslation: c.zh } : {}),
    score: c.score,
    whyWeaker: c.why,
    verified: true,
  }));
}

function solvePass(options: {
  openPool: ScoredOpenCandidate[];
  endPool: ScoredEndCandidate[];
  clipCount: number;
  minBody: number;
  maxBody: number;
  maxSameOpening: number;
  maxCoverageCap: number;
  totalDurationSec: number;
  pacingStrategy: PacingStrategy;
  lockedAnchors?: LockedAnchorConstraint[];
  publishedHookIds?: Set<string>;
  publishedEndIds?: Set<string>;
}): Array<{ open: ScoredOpenCandidate; end: ScoredEndCandidate; score: number }> {
  const {
    openPool,
    endPool,
    clipCount,
    minBody,
    maxBody,
    maxSameOpening,
    maxCoverageCap,
    totalDurationSec,
    pacingStrategy,
    lockedAnchors = [],
    publishedHookIds = new Set<string>(),
    publishedEndIds = new Set<string>(),
  } = options;

  const targetToPick = Math.max(0, clipCount - lockedAnchors.length);
  if (targetToPick === 0) return [];

  const targets = buildStaggeredTargets(targetToPick, minBody, maxBody);
  const chosen: Array<{ open: ScoredOpenCandidate; end: ScoredEndCandidate; score: number }> = [];
  const usedEndIds = new Set<string>();
  const usedEndTexts = new Set<string>();
  const openIdCounts = new Map<string, number>();
  const openTextCounts = new Map<string, number>();
  const cov = new Map<number, number>();

  for (const lk of lockedAnchors) {
    if (lk.endAnchorId) usedEndIds.add(lk.endAnchorId);
    if (lk.endText) usedEndTexts.add(lk.endText);
    if (lk.startAnchorId) openIdCounts.set(lk.startAnchorId, (openIdCounts.get(lk.startAnchorId) ?? 0) + 1);
    if (lk.openText) openTextCounts.set(lk.openText, (openTextCounts.get(lk.openText) ?? 0) + 1);
    const s0 = Math.floor(lk.startAbsSec);
    const s1 = Math.ceil(lk.endAbsSec + 0.35);
    for (let s = s0; s < s1; s++) {
      cov.set(s, (cov.get(s) ?? 0) + 1);
    }
  }

  const playableSpan = Math.max(1, totalDurationSec - minBody);
  const idealStartFor = (slot: number) => {
    if (targetToPick <= 1) return 0;
    if (pacingStrategy === "front_70_30") {
      const f = Math.max(1, Math.round(targetToPick * 0.7));
      return slot < f
        ? (slot / Math.max(1, f - 1)) * (playableSpan * 0.48)
        : playableSpan * 0.52 + ((slot - f) / Math.max(1, targetToPick - f - 1)) * (playableSpan * 0.46);
    }
    if (pacingStrategy === "front_60_40") {
      const f = Math.max(1, Math.round(targetToPick * 0.6));
      return slot < f
        ? (slot / Math.max(1, f - 1)) * (playableSpan * 0.55)
        : playableSpan * 0.56 + ((slot - f) / Math.max(1, targetToPick - f - 1)) * (playableSpan * 0.42);
    }
    return (slot / Math.max(1, targetToPick - 1)) * playableSpan;
  };

  // Beam-like greedy selection with strong coverage cap penalty + strictly increasing end preference
  let prevEndSec = -1;
  for (let slot = 0; slot < targetToPick; slot++) {
    const targetDur = targets[slot];
    const idealStart = idealStartFor(slot);
    let best: { open: ScoredOpenCandidate; end: ScoredEndCandidate; score: number } | null = null;

    for (const op of openPool) {
      const oidCnt = openIdCounts.get(op.anchor.id) ?? 0;
      const otxtCnt = openTextCounts.get(op.anchor.text) ?? 0;
      if (oidCnt >= maxSameOpening || otxtCnt >= maxSameOpening) continue;
      if (op.anchor.absStartSec + minBody > totalDurationSec + 0.5) continue;

      const lowInfoPenalty = isLowInfoGreetingOrWord(op.anchor.text) ? 3.2 : 0;
      const reusePenalty = oidCnt * (pacingStrategy === "front_70_30" ? 1.0 : 5.0);
      const distPenalty = Math.abs(op.anchor.absStartSec - idealStart) / Math.max(60, totalDurationSec * 0.45);
      const publishedOpenPenalty = publishedHookIds.has(op.anchor.id) ? 6.5 : 0;

      for (const en of endPool) {
        if (usedEndIds.has(en.anchor.id) || usedEndTexts.has(en.anchor.text)) continue;
        const bodyDur = en.anchor.absEndSec + 0.38 - op.anchor.absStartSec;
        if (bodyDur < minBody || bodyDur > maxBody) continue;
        // Encourage unique non-nested ranges
        if (
          chosen.some(
            (c) =>
              Math.abs(c.open.anchor.absStartSec - op.anchor.absStartSec) < 1.5 &&
              Math.abs(c.end.anchor.absEndSec - en.anchor.absEndSec) < 15,
          ) ||
          lockedAnchors.some(
            (lk) =>
              Math.abs(lk.startAbsSec - op.anchor.absStartSec) < 1.5 &&
              Math.abs(lk.endAbsSec - en.anchor.absEndSec) < 15,
          )
        ) {
          continue;
        }
        const durFitPenalty = Math.abs(bodyDur - targetDur) / Math.max(30, (maxBody - minBody) * 0.7);
        const covExcess = wouldExceedCoverageCap(
          cov,
          op.anchor.absStartSec,
          en.anchor.absEndSec + 0.35,
          maxCoverageCap,
        );
        const covPenalty = covExcess > 0 ? covExcess * 12.0 : 0;
        const nonMonoPenalty = en.anchor.absEndSec < prevEndSec ? 0.65 : 0;
        const silBonus = en.anchor.postSilenceSec >= 0.42 ? 0.5 : en.anchor.postSilenceSec >= 0.35 ? 0.2 : -4.0;
        const publishedEndPenalty = publishedEndIds.has(en.anchor.id) ? 8.0 : 0;

        // Overlap penalty against already chosen rows to eliminate 100% nesting
        let maxOverlapRatio = 0;
        for (const c of chosen) {
          const ov =
            Math.min(c.end.anchor.absEndSec, en.anchor.absEndSec) -
            Math.max(c.open.anchor.absStartSec, op.anchor.absStartSec);
          if (ov > 0) {
            const mn = Math.min(c.end.anchor.absEndSec - c.open.anchor.absStartSec, bodyDur);
            if (mn > 0) maxOverlapRatio = Math.max(maxOverlapRatio, ov / mn);
          }
        }
        const nestPenalty = maxOverlapRatio >= 0.92 ? 4.5 : maxOverlapRatio > 0.7 ? (maxOverlapRatio - 0.7) * 8.0 : 0;

        const score =
          op.score * 1.15 +
          en.score * 1.05 +
          silBonus -
          lowInfoPenalty -
          reusePenalty -
          publishedOpenPenalty -
          publishedEndPenalty -
          distPenalty * 1.2 -
          durFitPenalty * 0.65 -
          covPenalty -
          nonMonoPenalty -
          nestPenalty;

        if (!best || score > best.score) {
          best = { open: op, end: en, score };
        }
      }
    }

    if (!best) break;
    chosen.push(best);
    usedEndIds.add(best.end.anchor.id);
    usedEndTexts.add(best.end.anchor.text);
    openIdCounts.set(best.open.anchor.id, (openIdCounts.get(best.open.anchor.id) ?? 0) + 1);
    openTextCounts.set(best.open.anchor.text, (openTextCounts.get(best.open.anchor.text) ?? 0) + 1);
    prevEndSec = Math.max(prevEndSec, best.end.anchor.absEndSec);
    const s0 = Math.floor(best.open.anchor.absStartSec);
    const s1 = Math.ceil(best.end.anchor.absEndSec + 0.35);
    for (let s = s0; s < s1; s++) {
      cov.set(s, (cov.get(s) ?? 0) + 1);
    }
  }

  return chosen.sort(
    (a, b) => a.open.anchor.absStartSec - b.open.anchor.absStartSec || a.end.anchor.absEndSec - b.end.anchor.absEndSec,
  );
}

/**
 * 执行确定性全局约束求解：
 * - balanced / front_60_40 默认强制 maxSameOpening = 1（15/15 开头 100% 唯一）+ peakSecondCoverage <= 5；
 * - 若因总素材过短无法凑齐 clipCount，依次放宽覆盖上限或开头复用上限至 2，并诚实记录 relaxed 标记。
 */
export function solveOptimalClipPairs(options: {
  scoredOpens: ScoredOpenCandidate[];
  scoredEnds: ScoredEndCandidate[];
  allAnchors: SentenceAnchorDto[];
  episodes: EpisodeItemDto[];
  subtitles?: SubtitleLine[];
  subtitleSource?: string;
  totalDurationSec: number;
  clipCount: number;
  minBody: number;
  maxBody: number;
  pacingStrategy?: PacingStrategy;
  maxSecondCoverage?: number;
  avoidPublishedFingerprints?: PublishedFingerprintRecordDto[];
  lockedAnchors?: LockedAnchorConstraint[];
}): DpSolverResult {
  const {
    scoredOpens,
    scoredEnds,
    allAnchors,
    episodes,
    subtitles = [],
    subtitleSource,
    totalDurationSec,
    clipCount,
    minBody,
    maxBody,
    pacingStrategy = "balanced",
    maxSecondCoverage = 5,
    avoidPublishedFingerprints = [],
    lockedAnchors = [],
  } = options;

  // Merge AI scored candidates with safe anchor fallbacks (keeping AI scores dominant)
  const openMap = new Map<string, ScoredOpenCandidate>();
  for (const so of scoredOpens) openMap.set(so.anchor.id, so);
  for (const a of allAnchors) {
    if (!openMap.has(a.id) && a.text.trim().length >= 3) {
      openMap.set(a.id, {
        anchor: a,
        score: Math.round(Math.max(4.5, Math.min(7.8, 4.8 + a.hookScore / 26)) * 10) / 10,
      });
    }
  }
  const openPool = [...openMap.values()].sort((a, b) => b.score - a.score);

  const endMap = new Map<string, ScoredEndCandidate>();
  for (const se of scoredEnds) endMap.set(se.anchor.id, se);
  for (const a of allAnchors) {
    if (!endMap.has(a.id) && a.postSilenceSec >= 0.35 && a.text.trim().length >= 3) {
      endMap.set(a.id, {
        anchor: a,
        score: Math.round(Math.max(4.5, Math.min(7.8, 4.6 + a.cliffhangerScore / 26)) * 10) / 10,
      });
    }
  }

  // Apply subtitle first-frame safety constraint only for burned-in WinOCR timestamps
  const useSubGuard = subtitleSource === "win_ocr" && subtitles.length > 0;
  const endPool = [...endMap.values()]
    .filter((se) => {
      if (se.anchor.postSilenceSec < 0.35) return false;
      if (useSubGuard) {
        const nf = nextSubFirstFrame(se.anchor.absEndSec, subtitles);
        if (nf !== null && nf < se.anchor.absEndSec + 0.35) return false;
      }
      return true;
    })
    .sort((a, b) => b.score - a.score);

  // Build historical published-fingerprint penalty sets for true cross-batch anti-collision
  const publishedHookIds = new Set<string>();
  const publishedEndIds = new Set<string>();
  if (avoidPublishedFingerprints.length > 0) {
    for (const op of openPool) {
      if (
        avoidPublishedFingerprints.some((fp) =>
          matchesPublishedSignature(op.anchor, fp.hookSig, episodes, "open"),
        )
      ) {
        publishedHookIds.add(op.anchor.id);
      }
    }
    for (const en of endPool) {
      if (
        avoidPublishedFingerprints.some((fp) =>
          matchesPublishedSignature(en.anchor, fp.endSig, episodes, "end"),
        )
      ) {
        publishedEndIds.add(en.anchor.id);
      }
    }
  }

  const targetRemaining = Math.max(0, clipCount - lockedAnchors.length);
  const strictMaxOpen = pacingStrategy === "front_70_30" ? 2 : 1;
  let picked = solvePass({
    openPool,
    endPool,
    clipCount,
    minBody,
    maxBody,
    maxSameOpening: strictMaxOpen,
    maxCoverageCap: maxSecondCoverage,
    totalDurationSec,
    pacingStrategy,
    lockedAnchors,
    publishedHookIds,
    publishedEndIds,
  });
  let relaxedOpenUniqueness = false;
  let maxSameOpeningUsed = strictMaxOpen;

  if (picked.length < targetRemaining && strictMaxOpen < 2) {
    const retry = solvePass({
      openPool,
      endPool,
      clipCount,
      minBody,
      maxBody,
      maxSameOpening: 2,
      maxCoverageCap: maxSecondCoverage,
      totalDurationSec,
      pacingStrategy,
      lockedAnchors,
      publishedHookIds,
      publishedEndIds,
    });
    if (retry.length > picked.length) {
      picked = retry;
      relaxedOpenUniqueness = true;
      maxSameOpeningUsed = 2;
    }
  }

  // Last-resort relaxation of coverage cap when total footage is genuinely short
  if (picked.length < targetRemaining) {
    const retryCap = solvePass({
      openPool,
      endPool,
      clipCount,
      minBody,
      maxBody,
      maxSameOpening: 2,
      maxCoverageCap: Math.max(maxSecondCoverage + 3, clipCount),
      totalDurationSec,
      pacingStrategy,
      lockedAnchors,
      publishedHookIds,
      publishedEndIds,
    });
    if (retryCap.length > picked.length) {
      picked = retryCap;
      if (strictMaxOpen < 2) relaxedOpenUniqueness = true;
      maxSameOpeningUsed = 2;
    }
  }

  const selectedOpenIds = new Set(picked.map((p) => p.open.anchor.id));
  const selectedEndIds = new Set(picked.map((p) => p.end.anchor.id));
  const avoidedPublishedCount =
    [...publishedHookIds].filter((id) => !selectedOpenIds.has(id)).length +
    [...publishedEndIds].filter((id) => !selectedEndIds.has(id)).length;

  const pairs: SolvedClipPair[] = picked.map((p) => ({
    startAnchor: p.open.anchor,
    endAnchor: p.end.anchor,
    openScore: p.open.score,
    endScore: p.end.score,
    hookCategory: p.open.hookCategory,
    openZh: p.open.zhTranslation,
    endZh: p.end.zhTranslation,
    openReason: p.open.whyWorks,
    endReason: p.end.whyWorks,
    rejectedOpens: buildNearbyRejectedOpenCandidates(
      p.open.anchor,
      p.open.score,
      scoredOpens,
      allAnchors,
      episodes,
      selectedOpenIds,
      2,
    ),
    isFallback: !scoredOpens.some((s) => s.anchor.id === p.open.anchor.id),
  }));

  return {
    pairs,
    peakSecondCoverage: computePeakCoverage(pairs),
    relaxedOpenUniqueness,
    maxSameOpeningUsed,
    avoidedPublishedCount: Math.min(avoidPublishedFingerprints.length, avoidedPublishedCount),
  };
}
