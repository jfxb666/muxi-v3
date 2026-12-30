import type {
  ClipRationaleDto,
  CutMutationDiffDto,
  CutRowDto,
  CutRowOrigin,
  DramaDirectorReportDto,
  EpisodeItemDto,
  OutroItemDto,
  PacingStrategy,
  PlanValidationSummaryDto,
  PublishedFingerprintRecordDto,
  RejectedCandidateEvidenceDto,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import { normalizeSharedOpeningTexts } from "../../shared/series-validation";
import { snapEndSec, snapStartSec } from "./audio-envelope";
import { locateAtAbsSec } from "./timeline-probe";

export interface PlannerConfig {
  clipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  pacingStrategy?: PacingStrategy;
  maxSameOpening?: number;
  maxSecondCoverage?: number;
  avoidPublishedFingerprints?: PublishedFingerprintRecordDto[];
  lockedRows?: CutRowDto[];
}

export interface AiPlanResult {
  rows: CutRowDto[];
  aiSummary: string | null;
  detectedDramaTitle?: string | null;
  reusedDirectorBatches?: number;
  directorReport?: DramaDirectorReportDto | null;
  aiReadEpisodes?: number;
  fallbackRowNumbers?: number[];
  diffs?: CutMutationDiffDto[];
  warnings?: string[];
}

export function clampQualityScore(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(1, Math.min(10, n)) * 10) / 10;
}

const STRONG_OPEN_RE =
  /[？?！!]|(竟然|居然|真相|跪下|退婚|离婚|别动|凭什么|滚|谁敢|divorce|broke in|killed|murder|blade|transfer|not cleared|police|attorney|secret|truth|lying|evidence)/i;
const STRONG_END_RE =
  /[？?！!…]|(其实|原来|没想到|真相|是谁|别怪|完了|不可能|body|van|daylight|who|why|where|block|exit|verify|objection|real team|incomplete|disposal|removal)/i;

function deriveLocalOpenQuality(anchor: SentenceAnchorDto): { score: number; reason: string } {
  const score = clampQualityScore(5.2 + anchor.hookScore / 22, 7.0);
  const t = anchor.text;
  if (STRONG_OPEN_RE.test(t)) {
    return { score: Math.max(score, 7.9), reason: "强情绪冲突/悬念开局，前 3 秒易抓留存" };
  }
  if (t.length >= 6 && !t.includes("台词段")) {
    return { score, reason: "对白清晰起句，已提前留白不吃字" };
  }
  return { score: Math.min(score, 6.8), reason: "人声能量起始句群，自然开口无截断" };
}

function deriveLocalEndQuality(
  anchor: SentenceAnchorDto,
  audioOk: boolean,
): { score: number; reason: string } {
  const base = 5.0 + anchor.cliffhangerScore / 22 + (audioOk ? 1.1 : -1.0);
  const score = clampQualityScore(base, 7.0);
  const t = anchor.text;
  if (audioOk && STRONG_END_RE.test(t)) {
    return { score: Math.max(score, 8.2), reason: "强反转/悬念句尾 + 真静音戛然而止" };
  }
  if (audioOk) {
    return { score, reason: "完整句尾且留白充足，收口干脆利落" };
  }
  return { score: Math.min(score, 5.8), reason: "句尾停顿略短，建议点击前/后一句微调" };
}

export function totalFootageUnderMin(
  totalSec: number,
  avgOutro: number,
  minDurSec: number,
): boolean {
  return totalSec + avgOutro < minDurSec;
}

export function pacingPromptHint(strategy: PacingStrategy | undefined, clipCount: number): string {
  if (strategy === "front_70_30") {
    const front = Math.round(clipCount * 0.7);
    return `分布策略【黄金前段 7:3】：前 ${front} 条重点聚焦全剧前 40% 黄金集数（允许最炸裂的 2-3 个黄金开头各复用 2 次但必须配完全不同的悬念结尾），后 ${clipCount - front} 条选后段高潮反转；`;
  }
  if (strategy === "front_60_40") {
    const front = Math.round(clipCount * 0.6);
    return `分布策略【前段加权 6:4】：前 ${front} 条落在全剧前半程，后 ${clipCount - front} 条落在后半程；`;
  }
  return `分布策略【全剧均匀覆盖】：按时间轴错落覆盖全剧精华片段，避免局部过度扎堆；`;
}

/**
 * 将一对 (开头锚点, 结尾锚点) + 片尾 装配为带精确音频卡点与质量评分的 CutRowDto。
 */
export function buildRowFromAnchors(options: {
  no: number;
  title?: string;
  openTextOverride?: string;
  endTextOverride?: string;
  openZh?: string;
  endZh?: string;
  origin?: CutRowOrigin;
  openScore?: number;
  endScore?: number;
  openReason?: string;
  endReason?: string;
  storyArc?: string;
  rationale?: ClipRationaleDto;
  startAnchor: SentenceAnchorDto;
  endAnchor: SentenceAnchorDto;
  allAnchors: SentenceAnchorDto[];
  episodes: EpisodeItemDto[];
  outro: OutroItemDto | null;
}): CutRowDto {
  const { no, startAnchor, endAnchor, allAnchors, episodes, outro } = options;
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const startEp = epByNum.get(startAnchor.episodeNum) ?? episodes[0];
  const endEp = epByNum.get(endAnchor.episodeNum) ?? episodes[episodes.length - 1];

  const startIdx = allAnchors.findIndex((a) => a.id === startAnchor.id);
  const prevAnchor = startIdx > 0 ? allAnchors[startIdx - 1] : undefined;

  const { startAbsSec, startLeadSec } = snapStartSec(startAnchor, prevAnchor, startEp);
  const endSnap = snapEndSec(endAnchor, endEp);

  const safeEndAbs = Math.max(startAbsSec + 1.0, endSnap.endAbsSec);
  const bodyDurationSec = Math.round((safeEndAbs - startAbsSec) * 100) / 100;
  const outroDurationSec = outro ? Math.round(outro.durationSec * 100) / 100 : 0;
  const totalDurationSec = Math.round((bodyDurationSec + outroDurationSec) * 100) / 100;

  const startLoc = locateAtAbsSec(episodes, startAbsSec);
  const endLoc = locateAtAbsSec(episodes, safeEndAbs);

  const openText = options.openTextOverride?.trim() || startAnchor.text;
  const endText = options.endTextOverride?.trim() || endAnchor.text;

  const cleanSlug = openText
    .slice(0, 14)
    .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "")
    .slice(0, 10);
  const cleanTitle =
    options.title?.trim() ||
    `第${startLoc.episode.episodeNum}-${endLoc.episode.episodeNum}集_${cleanSlug || `成片${no}`}`;

  const localOpenQ = deriveLocalOpenQuality(startAnchor);
  const localEndQ = deriveLocalEndQuality(endAnchor, endSnap.ok);

  return {
    no,
    title: cleanTitle,
    startAbsSec,
    endAbsSec: safeEndAbs,
    bodyDurationSec,
    outroId: outro?.id ?? null,
    outroFileName: outro?.fileName ?? null,
    outroDurationSec,
    totalDurationSec,
    startEpisodeNum: startLoc.episode.episodeNum,
    startLocalSec: startLoc.localSec,
    endEpisodeNum: endLoc.episode.episodeNum,
    endLocalSec: endLoc.localSec,
    openText,
    endText,
    ...(options.openZh?.trim() ? { openZh: options.openZh.trim() } : {}),
    ...(options.endZh?.trim() ? { endZh: options.endZh.trim() } : {}),
    startAnchorId: startAnchor.id,
    endAnchorId: endAnchor.id,
    postSpeechGapSec: endSnap.postSpeechGapSec,
    startLeadSec,
    audioCheckOk: endSnap.ok,
    audioNote: endSnap.note,
    origin: options.origin ?? "local_fallback",
    openScore:
      options.openScore !== undefined
        ? clampQualityScore(options.openScore, localOpenQ.score)
        : localOpenQ.score,
    endScore:
      options.endScore !== undefined
        ? clampQualityScore(options.endScore, localEndQ.score)
        : localEndQ.score,
    openReason: options.openReason?.trim() || localOpenQ.reason,
    endReason: options.endReason?.trim() || localEndQ.reason,
    storyArc: options.storyArc?.trim() || undefined,
    ...(options.rationale ? { rationale: options.rationale } : {}),
  };
}

export function normalizeQuoteKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

export function isNearDuplicateQuote(a: string, b: string): boolean {
  const ka = normalizeQuoteKey(a);
  const kb = normalizeQuoteKey(b);
  if (!ka || !kb) return ka === kb;
  if (ka === kb) return true;
  const [shorter, longer] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  if (shorter.length >= 12 && longer.includes(shorter)) {
    return true;
  }
  if (shorter.length >= 18) {
    for (let i = 0; i <= shorter.length - 18; i += 4) {
      if (longer.includes(shorter.slice(i, i + 18))) return true;
    }
    if (longer.includes(shorter.slice(-18))) return true;
  }
  return false;
}

/**
 * 反幻觉判词校验与证据补全：
 * - 校验每条 rationale.rejectedOpenCandidates 的 anchorId 是否真实存在于 anchors；
 * - 若 AI 编造了不存在的 anchorId 或漏填对比，则丢弃假引文并自动从同区间 (±75s) 选取真实未入选锚点补齐客观证据；
 * - 返回修正后的 rows 与被拦截伪造引用数量。
 */
export function verifyAndEnrichRationales(options: {
  rows: CutRowDto[];
  anchors: SentenceAnchorDto[];
  episodes: EpisodeItemDto[];
  poolOpenCandidates?: Array<{
    anchorId: string;
    score: number;
    zhTranslation?: string;
    reason?: string;
  }>;
}): { rows: CutRowDto[]; strippedHallucinations: number } {
  const { anchors, episodes, poolOpenCandidates = [] } = options;
  const anchorById = new Map(anchors.map((a) => [a.id, a]));
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const selectedOpenIds = new Set(options.rows.map((r) => r.startAnchorId).filter(Boolean) as string[]);
  const selectedOpenTexts = options.rows.map((r) => r.openText);
  const poolById = new Map(poolOpenCandidates.map((p) => [p.anchorId, p]));
  let strippedHallucinations = 0;

  const localSecOf = (a: SentenceAnchorDto): number => {
    const ep = epByNum.get(a.episodeNum);
    return Math.round(Math.max(0, a.absStartSec - (ep?.absStartSec ?? 0)) * 10) / 10;
  };

  const rows = options.rows.map((row) => {
    const next: CutRowDto = { ...row };
    const existing = row.rationale;
    const verifiedRejected: RejectedCandidateEvidenceDto[] = [];
    const usedRejIds = new Set<string>(row.startAnchorId ? [row.startAnchorId] : []);
    const usedQuotes: string[] = [row.openText];

    for (const rej of existing?.rejectedOpenCandidates ?? []) {
      const realAnc = anchorById.get(rej.anchorId);
      if (!realAnc) {
        strippedHallucinations++;
        continue;
      }
      if (usedRejIds.has(realAnc.id)) continue;
      if (usedQuotes.some((q) => isNearDuplicateQuote(q, realAnc.text))) continue;
      usedRejIds.add(realAnc.id);
      usedQuotes.push(realAnc.text);
      verifiedRejected.push({
        anchorId: realAnc.id,
        episodeNum: realAnc.episodeNum,
        localSec: localSecOf(realAnc),
        absSec: Math.round(realAnc.absStartSec * 100) / 100,
        quote: realAnc.text,
        ...(rej.zhTranslation?.trim() ? { zhTranslation: rej.zhTranslation.trim() } : {}),
        score: clampQualityScore(rej.score, Math.max(4.5, (row.openScore ?? 8.0) - 1.2)),
        whyWeaker: rej.whyWeaker?.trim() || "同区间备选句，前 3 秒冲突强度与悬念缺口弱于选中句",
        verified: true,
      });
    }

    if (verifiedRejected.length < 2) {
      const nearby = anchors
        .filter(
          (a) =>
            !usedRejIds.has(a.id) &&
            !selectedOpenIds.has(a.id) &&
            a.text.trim().length >= 4 &&
            !a.text.includes("台词段") &&
            Math.abs(a.absStartSec - row.startAbsSec) >= 2.0 &&
            Math.abs(a.absStartSec - row.startAbsSec) <= 85 &&
            !usedQuotes.some((q) => isNearDuplicateQuote(q, a.text)) &&
            !selectedOpenTexts.some((t) => isNearDuplicateQuote(t, a.text)),
        )
        .sort((a, b) => {
          const inPoolA = poolById.has(a.id) ? 1 : 0;
          const inPoolB = poolById.has(b.id) ? 1 : 0;
          if (inPoolA !== inPoolB) return inPoolB - inPoolA;
          return Math.abs(a.absStartSec - row.startAbsSec) - Math.abs(b.absStartSec - row.startAbsSec);
        });

      for (const a of nearby) {
        if (verifiedRejected.length >= 2) break;
        if (usedQuotes.some((q) => isNearDuplicateQuote(q, a.text))) continue;
        usedRejIds.add(a.id);
        usedQuotes.push(a.text);
        const p = poolById.get(a.id);
        const baseScore = p ? p.score : clampQualityScore(4.8 + a.hookScore / 26, 6.4);
        const isShort = a.text.split(/\s+/).filter(Boolean).length <= 2 && a.text.length <= 16;
        const gap = ((row.openScore ?? 8.0) - baseScore).toFixed(1);
        verifiedRejected.push({
          anchorId: a.id,
          episodeNum: a.episodeNum,
          localSec: localSecOf(a),
          absSec: Math.round(a.absStartSec * 100) / 100,
          quote: a.text,
          ...(p?.zhTranslation ? { zhTranslation: p.zhTranslation } : {}),
          score: baseScore,
          whyWeaker: isShort
            ? "句子过短缺少独立语境与冲突主体，前 3 秒容易让观众划走"
            : Number(gap) > 0.2
            ? `钩子得分比入选句低 ${gap} 分，情绪爆点与信息缺口相对平缓`
            : "同区间备选句，因全局去重与时间错落约束让位于更强冲突开场",
          verified: true,
        });
      }
    }

    const openReason = row.openReason || "前 3 秒冲突清晰、起句无截断";
    const endReason = row.endReason || `句尾留白 +${row.postSpeechGapSec.toFixed(2)}s 戛然而止`;
    const bestRej = verifiedRejected[0];
    const autoCompare = bestRej
      ? `对比同区间候选 EP${bestRej.episodeNum}@${bestRej.localSec.toFixed(1)}s（${bestRej.score.toFixed(1)} 分）：${bestRej.whyWeaker}；而本条入选句（${(row.openScore ?? 8.0).toFixed(1)} 分）前 3 秒冲突与信息密度更扎实。`
      : "当前区间暂无更强的未入选冲突句，本条为最优起句。";
    const syncedWhyEnd = existing?.whyEndCliffhanger?.trim()
      ? existing.whyEndCliffhanger
          .trim()
          .replace(/（当前实测句尾留白 \+\d+\.\d+s/g, `（当前实测句尾留白 +${row.postSpeechGapSec.toFixed(2)}s`)
      : `${endReason}（当前实测句尾留白 +${row.postSpeechGapSec.toFixed(2)}s，卡点自然无拖尾）`;

    const formatHookCategory = (arc?: string): string => {
      const cleaned = (arc ?? "").trim();
      if (!cleaned) return "冲突钩子";
      if (cleaned.length <= 28) return cleaned;
      const clause = cleaned.split(/[，。；、]/).find((s) => s.trim().length >= 4);
      return clause ? clause.trim() : cleaned.slice(0, 28);
    };

    next.rationale = {
      hookCategory: existing?.hookCategory?.trim() || formatHookCategory(row.storyArc),
      ...(existing?.openZhTranslation || row.openZh
        ? { openZhTranslation: (existing?.openZhTranslation || row.openZh)?.trim() }
        : {}),
      ...(existing?.endZhTranslation || row.endZh
        ? { endZhTranslation: (existing?.endZhTranslation || row.endZh)?.trim() }
        : {}),
      whyOpenWorks: existing?.whyOpenWorks?.trim() || openReason,
      whyBetterThanAlternatives: existing?.whyBetterThanAlternatives?.trim() || autoCompare,
      rejectedOpenCandidates: verifiedRejected,
      whyEndCliffhanger: syncedWhyEnd,
      ...(existing?.crossClipEcho?.trim() ? { crossClipEcho: existing.crossClipEcho.trim() } : {}),
    };
    if (!next.openZh && next.rationale.openZhTranslation) {
      next.openZh = next.rationale.openZhTranslation;
    }
    if (!next.endZh && next.rationale.endZhTranslation) {
      next.endZh = next.rationale.endZhTranslation;
    }
    return next;
  });

  return { rows: normalizeSharedOpeningTexts(rows).rows, strippedHallucinations };
}

/**
 * 移植自 04_validate_plan.py 的全量硬规则校验器。
 */
export function validateCutPlan(
  rows: CutRowDto[],
  config: PlannerConfig,
  totalFootageSec: number,
): PlanValidationSummaryDto {
  const maxSameOpening = config.maxSameOpening ?? 2;
  const maxSecondCoverage = config.maxSecondCoverage ?? 5;
  const violations: string[] = [];
  const warnings: string[] = [];

  if (rows.length === 0) {
    return {
      passed: false,
      clipCount: 0,
      minTotalSec: 0,
      maxTotalSec: 0,
      uniqueOpenings: 0,
      uniqueEndings: 0,
      maxOpeningReuse: 0,
      peakSecondCoverage: 0,
      audioPassCount: 0,
      violations: ["排片表为空"],
      warnings: [],
    };
  }

  const maxOutro = Math.max(0, ...rows.map((r) => r.outroDurationSec));
  const footageShort = totalFootageSec + maxOutro < config.minDurationSec;
  const effMin = footageShort ? Math.max(8, Math.floor(totalFootageSec * 0.25)) : config.minDurationSec;
  const effMax = footageShort ? Math.ceil(totalFootageSec + maxOutro + 5) : config.maxDurationSec;
  if (footageShort) {
    warnings.push(
      `当前原片总长仅 ${(totalFootageSec / 60).toFixed(1)} 分钟，小于设定的单条下限 ${(config.minDurationSec / 60).toFixed(1)} 分钟，已自动按演示短片比例缩放时长窗口。`,
    );
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (i > 0 && r.startAbsSec < rows[i - 1].startAbsSec - 0.02) {
      violations.push(`第 ${r.no} 条起点 (${r.startAbsSec.toFixed(1)}s) 早于第 ${rows[i - 1].no} 条起点`);
    }
    if (r.totalDurationSec < effMin - 0.5) {
      violations.push(`第 ${r.no} 条总时长 ${r.totalDurationSec.toFixed(1)}s 低于下限 ${effMin}s`);
    }
    if (r.totalDurationSec > effMax + 0.5) {
      violations.push(`第 ${r.no} 条总时长 ${r.totalDurationSec.toFixed(1)}s 超出上限 ${effMax}s`);
    }
    if (!r.audioCheckOk) {
      warnings.push(`第 ${r.no} 条：${r.audioNote}`);
    }
  }

  const openCounts = new Map<string, number>();
  const endCounts = new Map<string, number>();
  for (const r of rows) {
    openCounts.set(r.openText, (openCounts.get(r.openText) ?? 0) + 1);
    endCounts.set(r.endText, (endCounts.get(r.endText) ?? 0) + 1);
  }

  const maxOpeningReuse = Math.max(0, ...openCounts.values());
  for (const [open, count] of openCounts.entries()) {
    if (count > maxSameOpening) {
      violations.push(`开头「${open.slice(0, 16)}」复用了 ${count} 次（上限 ${maxSameOpening} 次）`);
    }
    if (count > 1) {
      const groupEnds = rows.filter((r) => r.openText === open).map((r) => r.endText);
      if (new Set(groupEnds).size < groupEnds.length) {
        violations.push(`同一开头「${open.slice(0, 16)}」绑定了重复结尾`);
      }
    }
  }

  for (const [end, count] of endCounts.entries()) {
    if (count > 1) {
      violations.push(`结尾钩子「${end.slice(0, 18)}」出现了 ${count} 次（要求结尾全局唯一）`);
    }
  }

  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const overlap =
        Math.min(rows[i].endAbsSec, rows[j].endAbsSec) -
        Math.max(rows[i].startAbsSec, rows[j].startAbsSec);
      if (overlap > 0) {
        const minBody = Math.min(rows[i].bodyDurationSec, rows[j].bodyDurationSec);
        const ratio = minBody > 0 ? (overlap / minBody) * 100 : 0;
        if (ratio > 70) {
          const sameEnd = rows[i].endText === rows[j].endText;
          const sameOpen = rows[i].openText === rows[j].openText;
          if (sameEnd || (sameOpen && maxOpeningReuse > maxSameOpening)) {
            violations.push(`第 ${rows[i].no}/${rows[j].no} 条重叠 ${ratio.toFixed(0)}% 且首尾重复`);
          }
        }
      }
    }
  }

  const coverage = new Map<number, number>();
  for (const r of rows) {
    const s0 = Math.floor(r.startAbsSec);
    const s1 = Math.ceil(r.endAbsSec);
    for (let s = s0; s < s1; s++) {
      coverage.set(s, (coverage.get(s) ?? 0) + 1);
    }
  }
  const peakSecondCoverage = coverage.size > 0 ? Math.max(...coverage.values()) : 0;
  if (peakSecondCoverage > maxSecondCoverage && !footageShort) {
    warnings.push(`局部秒钟最高覆盖 ${peakSecondCoverage} 次（建议 ≤${maxSecondCoverage} 次）`);
  }

  const totals = rows.map((r) => r.totalDurationSec);
  const audioPassCount = rows.filter((r) => r.audioCheckOk).length;

  return {
    passed: violations.length === 0,
    clipCount: rows.length,
    minTotalSec: Math.round(Math.min(...totals) * 100) / 100,
    maxTotalSec: Math.round(Math.max(...totals) * 100) / 100,
    uniqueOpenings: openCounts.size,
    uniqueEndings: endCounts.size,
    maxOpeningReuse,
    peakSecondCoverage,
    audioPassCount,
    violations,
    warnings,
  };
}
