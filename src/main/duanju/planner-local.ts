import type {
  CutRowDto,
  EpisodeItemDto,
  OutroItemDto,
  PacingStrategy,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import { computeHookGeneBoost } from "./analytics-flywheel";
import { matchesPublishedSignature } from "./dp-pair-solver";
import {
  buildRowFromAnchors,
  type PlannerConfig,
  totalFootageUnderMin,
} from "./planner-shared";

function buildStaggeredTargets(count: number, minBody: number, maxBody: number): number[] {
  const span = Math.max(4, maxBody - minBody);
  const targets: number[] = [];
  const phi = 0.61803398875;
  for (let i = 0; i < count; i++) {
    const frac = (i * phi + 0.17) % 1;
    targets.push(minBody + frac * span);
  }
  return targets;
}

/**
 * 按投流分布策略计算第 slot 条成片的理想起播绝对秒。
 */
export function computeIdealStartForSlot(
  slot: number,
  wantCount: number,
  playableSpan: number,
  strategy: PacingStrategy = "balanced",
): number {
  if (wantCount <= 1 || playableSpan <= 0) return 0;
  if (strategy === "balanced") {
    return (slot / (wantCount - 1)) * playableSpan;
  }
  const frontClipRatio = strategy === "front_70_30" ? 0.7 : 0.6;
  const frontTimeRatio = strategy === "front_70_30" ? 0.42 : 0.5;
  const frontCount = Math.max(1, Math.min(wantCount - 1, Math.round(wantCount * frontClipRatio)));
  const frontSpan = playableSpan * frontTimeRatio;

  if (slot < frontCount) {
    return frontCount > 1 ? (slot / (frontCount - 1)) * frontSpan : 0;
  }
  const backIdx = slot - frontCount;
  const backCount = Math.max(1, wantCount - frontCount);
  const backStart = frontSpan + Math.min(playableSpan * 0.06, 40);
  const backSpan = Math.max(0, playableSpan - backStart);
  return backCount > 1 ? backStart + (backIdx / (backCount - 1)) * backSpan : backStart;
}

/**
 * Adapter 1：零配置本地确定性排片求解器（无需任何 API Key / 网络），支持中英双语打分与前段加权策略。
 */
export function planWithLocalRules(options: {
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  totalDurationSec: number;
  config: PlannerConfig;
}): CutRowDto[] {
  const { episodes, outros, anchors, totalDurationSec, config } = options;
  if (anchors.length < 2) {
    throw new Error("未找到足够的台词/音频句点，请确认视频时长不少于 10 秒");
  }

  const strategy: PacingStrategy = config.pacingStrategy ?? "balanced";
  const avgOutro =
    outros.length > 0
      ? outros.reduce((acc, o) => acc + o.durationSec, 0) / outros.length
      : 0;

  const footageShort = totalFootageUnderMin(totalDurationSec, avgOutro, config.minDurationSec);
  const rawMinBody = Math.max(4, config.minDurationSec - avgOutro);
  const rawMaxBody = Math.max(rawMinBody + 4, config.maxDurationSec - avgOutro);
  const minBody = footageShort
    ? Math.max(8, totalDurationSec * 0.32 - avgOutro)
    : rawMinBody;
  const maxBody = footageShort
    ? Math.max(minBody + 6, totalDurationSec * 0.78 - avgOutro)
    : rawMaxBody;

  const lockedRows = config.lockedRows ?? [];
  const avoidFps = config.avoidPublishedFingerprints ?? [];
  const publishedOpenIds = new Set<string>();
  const publishedEndIds = new Set<string>();
  if (avoidFps.length > 0) {
    for (const a of anchors) {
      if (avoidFps.some((fp) => matchesPublishedSignature(a, fp.hookSig, episodes, "open"))) {
        publishedOpenIds.add(a.id);
      }
      if (avoidFps.some((fp) => matchesPublishedSignature(a, fp.endSig, episodes, "end"))) {
        publishedEndIds.add(a.id);
      }
    }
  }

  const geneBoostByAnchorId = new Map<string, number>();
  for (const a of anchors) {
    const b = computeHookGeneBoost(a.text);
    if (b !== 0) geneBoostByAnchorId.set(a.id, b * 4);
  }

  const maxPlayableStart = Math.max(0, totalDurationSec - minBody - 0.5);
  const playableSpan = Math.max(0, totalDurationSec - (minBody + maxBody) * 0.5);
  const wantCount = Math.max(0, Math.min(config.clipCount - lockedRows.length, Math.max(0, anchors.length - 1)));
  if (wantCount === 0) return [];
  const staggeredTargets = buildStaggeredTargets(wantCount, minBody, maxBody);

  const usedEndTexts = new Set<string>();
  const usedEndIds = new Set<string>();
  const openTextCounts = new Map<string, number>();
  const coverage = new Map<number, number>();
  for (const lk of lockedRows) {
    if (lk.endAnchorId) usedEndIds.add(lk.endAnchorId);
    if (lk.endText) usedEndTexts.add(lk.endText);
    if (lk.openText) openTextCounts.set(lk.openText, (openTextCounts.get(lk.openText) ?? 0) + 1);
    const s0 = Math.floor(lk.startAbsSec);
    const s1 = Math.ceil(lk.endAbsSec);
    for (let s = s0; s < s1; s++) {
      coverage.set(s, (coverage.get(s) ?? 0) + 1);
    }
  }
  const pickedPairs: Array<{ startAnchor: SentenceAnchorDto; endAnchor: SentenceAnchorDto }> = [];

  for (let slot = 0; slot < wantCount; slot++) {
    const targetBody = staggeredTargets[slot];
    const idealStart = computeIdealStartForSlot(slot, wantCount, playableSpan, strategy);
    const windowRadius =
      strategy === "balanced"
        ? Math.max(45, totalDurationSec / Math.max(3, wantCount * 0.65))
        : Math.max(35, totalDurationSec / Math.max(4, wantCount * 0.85));

    const openCandidates = anchors
      .filter((a) => {
        if (a.absStartSec > maxPlayableStart) return false;
        const usedCount = openTextCounts.get(a.text) ?? 0;
        if (usedCount >= (config.maxSameOpening ?? 2)) return false;
        return Math.abs(a.absStartSec - idealStart) <= windowRadius * 1.6;
      })
      .sort((a, b) => {
        const distPenaltyA = (Math.abs(a.absStartSec - idealStart) / Math.max(1, windowRadius)) * 18;
        const distPenaltyB = (Math.abs(b.absStartSec - idealStart) / Math.max(1, windowRadius)) * 18;
        const reuseWeight = strategy === "front_70_30" ? 16 : 26;
        const reusePenaltyA = (openTextCounts.get(a.text) ?? 0) * reuseWeight;
        const reusePenaltyB = (openTextCounts.get(b.text) ?? 0) * reuseWeight;
        const covPenaltyA = (coverage.get(Math.floor(a.absStartSec)) ?? 0) * 11;
        const covPenaltyB = (coverage.get(Math.floor(b.absStartSec)) ?? 0) * 11;
        const pubPenA = publishedOpenIds.has(a.id) ? 45 : 0;
        const pubPenB = publishedOpenIds.has(b.id) ? 45 : 0;
        const geneA = geneBoostByAnchorId.get(a.id) ?? 0;
        const geneB = geneBoostByAnchorId.get(b.id) ?? 0;
        return (
          b.hookScore +
          geneB -
          distPenaltyB -
          reusePenaltyB -
          covPenaltyB -
          pubPenB -
          (a.hookScore + geneA - distPenaltyA - reusePenaltyA - covPenaltyA - pubPenA)
        );
      })
      .slice(0, 14);

    const poolOpens =
      openCandidates.length > 0
        ? openCandidates
        : anchors.filter((a) => a.absStartSec <= maxPlayableStart).slice(0, 14);

    let bestPair: {
      startAnchor: SentenceAnchorDto;
      endAnchor: SentenceAnchorDto;
      score: number;
    } | null = null;

    for (const openAnc of poolOpens) {
      const minEndSec = openAnc.absStartSec + minBody;
      const maxEndSec = openAnc.absStartSec + maxBody;

      const endCandidates = anchors.filter((e) => {
        if (e.absEndSec + 0.38 < minEndSec || e.absEndSec + 0.38 > maxEndSec) return false;
        if (e.id === openAnc.id) return false;
        if (usedEndIds.has(e.id) || usedEndTexts.has(e.text)) return false;
        return true;
      });

      for (const endAnc of endCandidates) {
        const cleanStopBonus = endAnc.postSilenceSec >= 0.35 ? 35 : -25;
        const bodyLen = endAnc.absEndSec + 0.38 - openAnc.absStartSec;
        const targetDiffPenalty = Math.abs(bodyLen - targetBody) * 0.25;

        const midSec = Math.floor((openAnc.absStartSec + endAnc.absEndSec) / 2);
        const midCov = coverage.get(midSec) ?? 0;
        const covPenalty = midCov >= 3 ? (midCov - 2) * 20 : midCov * 4;
        const reusePenalty =
          (openTextCounts.get(openAnc.text) ?? 0) * (strategy === "front_70_30" ? 14 : 22);
        const pubPen =
          (publishedOpenIds.has(openAnc.id) ? 45 : 0) + (publishedEndIds.has(endAnc.id) ? 55 : 0);

        const totalScore =
          openAnc.hookScore +
          (geneBoostByAnchorId.get(openAnc.id) ?? 0) +
          endAnc.cliffhangerScore +
          cleanStopBonus -
          targetDiffPenalty -
          covPenalty -
          reusePenalty -
          pubPen;

        if (!bestPair || totalScore > bestPair.score) {
          bestPair = { startAnchor: openAnc, endAnchor: endAnc, score: totalScore };
        }
      }
    }

    if (!bestPair) {
      for (const openAnc of anchors) {
        if (openAnc.absStartSec > maxPlayableStart) continue;
        if ((openTextCounts.get(openAnc.text) ?? 0) >= (config.maxSameOpening ?? 2)) continue;
        const endAnc = anchors.find(
          (e) =>
            e.absEndSec + 0.38 >= openAnc.absStartSec + minBody &&
            e.absEndSec + 0.38 <= openAnc.absStartSec + maxBody &&
            !usedEndIds.has(e.id) &&
            !usedEndTexts.has(e.text),
        );
        if (endAnc) {
          bestPair = { startAnchor: openAnc, endAnchor: endAnc, score: 0 };
          break;
        }
      }
    }

    if (bestPair) {
      pickedPairs.push({ startAnchor: bestPair.startAnchor, endAnchor: bestPair.endAnchor });
      usedEndIds.add(bestPair.endAnchor.id);
      usedEndTexts.add(bestPair.endAnchor.text);
      openTextCounts.set(
        bestPair.startAnchor.text,
        (openTextCounts.get(bestPair.startAnchor.text) ?? 0) + 1,
      );
      const s0 = Math.floor(bestPair.startAnchor.absStartSec);
      const s1 = Math.ceil(bestPair.endAnchor.absEndSec);
      for (let s = s0; s < s1; s++) {
        coverage.set(s, (coverage.get(s) ?? 0) + 1);
      }
    }
  }

  pickedPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);

  return pickedPairs.map((pair, idx) => {
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    return buildRowFromAnchors({
      no: idx + 1,
      startAnchor: pair.startAnchor,
      endAnchor: pair.endAnchor,
      allAnchors: anchors,
      episodes,
      outro,
    });
  });
}
