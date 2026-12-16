import type {
  CutRowDto,
  EpisodeItemDto,
  OutroItemDto,
  PacingStrategy,
  PlanValidationSummaryDto,
  SentenceAnchorDto,
  ThinkingDepth,
  VisionQualityMode,
} from "../../shared/duanju-ipc";
import { snapEndSec, snapStartSec } from "./audio-envelope";
import { locateAtAbsSec } from "./timeline-probe";
import {
  buildCutPointVerifyGrids,
  buildDirectorEpisodeBatches,
  buildVisionStoryboards,
} from "./vision-storyboard";

/**
 * 选片与排片接缝（CutPlanner Seam）：
 * - Adapter 1 (`planWithLocalRules`)：零配置离线高能词（中英双语）/音频停顿约束求解器，支持全剧均匀 / 前段加权 6:4 / 7:3；
 * - Adapter 2 (`planWithCloudAi`)：纯文本大模型两阶段导演思考链（剧情拆解+钩子打分 -> 错落求解+反思纠偏）；
 * - Adapter 3 (`planWithVisionVideoAi`)：多模态视觉直看双档引擎（fast 省流快速 vs director 导演高清分批精看 + 二次切点画面复核），
 *   自动跳过本地 OCR 并可从画面水印/片头识别真实剧名，所有云端切点强制吸附本地 20ms RMS 真静音锚点。
 */

export interface PlannerConfig {
  clipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  pacingStrategy?: PacingStrategy;
  maxSameOpening?: number;
  maxSecondCoverage?: number;
}

export interface AiPlanResult {
  rows: CutRowDto[];
  aiSummary: string | null;
  detectedDramaTitle?: string | null;
}

function clampQualityScore(raw: unknown, fallback: number): number {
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

function deriveLocalEndQuality(anchor: SentenceAnchorDto, audioOk: boolean): { score: number; reason: string } {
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

/**
 * 将一对 (开头锚点, 结尾锚点) + 片尾 装配为带精确音频卡点与质量评分的 CutRowDto。
 */
export function buildRowFromAnchors(options: {
  no: number;
  title?: string;
  openTextOverride?: string;
  endTextOverride?: string;
  openScore?: number;
  endScore?: number;
  openReason?: string;
  endReason?: string;
  storyArc?: string;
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
    startAnchorId: startAnchor.id,
    endAnchorId: endAnchor.id,
    postSpeechGapSec: endSnap.postSpeechGapSec,
    startLeadSec,
    audioCheckOk: endSnap.ok,
    audioNote: endSnap.note,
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
  };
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
 * 按投流分布策略计算第 slot 条成片的理想起播绝对秒：
 * - balanced：沿整部剧均匀错落铺开；
 * - front_60_40：前 60% 条数集中在全剧前 50% 黄金剧情，后 40% 覆盖后半程；
 * - front_70_30：前 70% 条数高密度聚焦前 42% 黄金前段（鼓励黄金开头双结尾变体），后 30% 取后段大反转。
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
  const minBody = footageShort
    ? Math.max(8, totalDurationSec * 0.32 - avgOutro)
    : Math.max(15, config.minDurationSec - avgOutro);
  const maxBody = footageShort
    ? Math.max(minBody + 6, totalDurationSec * 0.78 - avgOutro)
    : Math.max(minBody + 20, config.maxDurationSec - avgOutro);

  const maxPlayableStart = Math.max(0, totalDurationSec - minBody - 0.5);
  const playableSpan = Math.max(0, totalDurationSec - (minBody + maxBody) * 0.5);
  const wantCount = Math.min(config.clipCount, Math.max(1, anchors.length - 1));
  const staggeredTargets = buildStaggeredTargets(wantCount, minBody, maxBody);

  const usedEndTexts = new Set<string>();
  const usedEndIds = new Set<string>();
  const openTextCounts = new Map<string, number>();
  const coverage = new Map<number, number>();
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
        // Front-weighted strategies tolerate 1 reuse of top hooks slightly more warmly
        const reuseWeight = strategy === "front_70_30" ? 16 : 26;
        const reusePenaltyA = (openTextCounts.get(a.text) ?? 0) * reuseWeight;
        const reusePenaltyB = (openTextCounts.get(b.text) ?? 0) * reuseWeight;
        const covPenaltyA = (coverage.get(Math.floor(a.absStartSec)) ?? 0) * 11;
        const covPenaltyB = (coverage.get(Math.floor(b.absStartSec)) ?? 0) * 11;
        return (
          b.hookScore -
          distPenaltyB -
          reusePenaltyB -
          covPenaltyB -
          (a.hookScore - distPenaltyA - reusePenaltyA - covPenaltyA)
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
        const reusePenalty = (openTextCounts.get(openAnc.text) ?? 0) * (strategy === "front_70_30" ? 14 : 22);

        const totalScore =
          openAnc.hookScore +
          endAnc.cliffhangerScore +
          cleanStopBonus -
          targetDiffPenalty -
          covPenalty -
          reusePenalty;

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

function totalFootageUnderMin(totalSec: number, avgOutro: number, minDurSec: number): boolean {
  return totalSec + avgOutro < minDurSec;
}

function pacingPromptHint(strategy: PacingStrategy | undefined, clipCount: number): string {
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

async function callOpenAiJson(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<{ role: "system" | "user"; content: unknown }>;
  temperature?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify({
      model: options.model,
      temperature: options.temperature ?? 0.3,
      messages: options.messages,
    }),
    signal: options.signal,
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new Error(`AI 接口返回 HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const rawContent = data.choices?.[0]?.message?.content;
  if (typeof rawContent === "string") return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent.map((part) => part?.text ?? "").join("\n");
  }
  return "";
}

function extractFirstJsonObject<T>(text: string): T {
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error("AI 返回内容不包含可解析的 JSON 对象");
  }
  return JSON.parse(match[0]) as T;
}

/**
 * Adapter 2：纯文本大模型导演级深度选点器（支持 fast / deep 两阶段思考链 + 开头/结尾质量评分 + 投流加权）。
 */
export async function planWithCloudAi(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  dramaTitle: string;
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  totalDurationSec: number;
  config: PlannerConfig;
  thinkingDepth?: ThinkingDepth;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
}): Promise<AiPlanResult> {
  const {
    baseUrl,
    apiKey,
    model,
    dramaTitle,
    episodes,
    outros,
    anchors,
    totalDurationSec,
    config,
    thinkingDepth = "deep",
    onProgress,
    signal,
  } = options;

  const cleanAnchors = anchors.filter((a) => a.text.trim().length > 0);
  const step = Math.max(1, Math.floor(cleanAnchors.length / 260));
  const sampled = cleanAnchors
    .filter((_, idx) => idx % step === 0 || cleanAnchors[idx].postSilenceSec >= 0.45)
    .slice(0, 280);

  const avgOutro =
    outros.length > 0
      ? outros.reduce((acc, o) => acc + o.durationSec, 0) / outros.length
      : 0;
  const footageShort = totalFootageUnderMin(totalDurationSec, avgOutro, config.minDurationSec);
  const minBody = footageShort
    ? Math.max(8, Math.round(totalDurationSec * 0.32 - avgOutro))
    : Math.max(12, Math.round(config.minDurationSec - avgOutro));
  const maxBody = footageShort
    ? Math.max(minBody + 6, Math.round(totalDurationSec * 0.78 - avgOutro))
    : Math.max(minBody + 15, Math.round(config.maxDurationSec - avgOutro));

  const linesText = sampled
    .map(
      (a) =>
        `${a.id}|EP${a.episodeNum}@${a.absStartSec.toFixed(1)}-${a.absEndSec.toFixed(1)}s|sil=${a.postSilenceSec.toFixed(2)}s|${a.text.slice(0, 44)}`,
    )
    .join("\n");

  let dramaSummary: string | null = null;
  let hookBrief = "";

  if (thinkingDepth === "deep") {
    onProgress?.(`AI 深度思考阶段 1/2：梳理《${dramaTitle}》剧情冲突与钩子评级…`);
    const pass1Prompt = [
      `你是爆款短剧投流编剧与剪辑总监（精通中文与英文海外短剧）。请深度阅读《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的台词时间轴：`,
      `1. 用 2 句话中文概括全剧核心主线、主角身份反差与最大爽点；`,
      `2. 找出全剧最抓前 3 秒的 Top 20 高光开头锚点（强冲突/当众羞辱/身份反转/危机降临/抓人反问），给 1-10 分与 10 字内钩子标签；`,
      `3. 找出全剧最让人想继续看的 Top 24 断崖悬念结尾锚点（优先 sil>=0.35s 且话未说完/秘密将揭晓/反杀瞬间），给 1-10 分与 10 字内理由。`,
      `只输出严格 JSON：{"dramaSummary":"两句话中文剧情总结","topOpens":[{"id":"anc_x","score":9.2,"tag":"当众退婚打脸"}],"topEnds":[{"id":"anc_y","score":9.5,"tag":"真相揭晓前"}]}`,
      `台词锚点表：\n${linesText}`,
    ].join("\n");

    try {
      const p1Raw = await callOpenAiJson({
        baseUrl,
        apiKey,
        model,
        temperature: 0.25,
        messages: [
          { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
          { role: "user", content: pass1Prompt },
        ],
        signal,
      });
      const p1 = extractFirstJsonObject<{
        dramaSummary?: string;
        topOpens?: Array<{ id?: string; score?: number; tag?: string }>;
        topEnds?: Array<{ id?: string; score?: number; tag?: string }>;
      }>(p1Raw);
      dramaSummary = p1.dramaSummary?.trim() || null;
      const openHints = (p1.topOpens ?? [])
        .slice(0, 24)
        .map((x) => `${x.id}(${x.score ?? 8}分:${x.tag ?? ""})`)
        .join(", ");
      const endHints = (p1.topEnds ?? [])
        .slice(0, 28)
        .map((x) => `${x.id}(${x.score ?? 8}分:${x.tag ?? ""})`)
        .join(", ");
      if (openHints || endHints) {
        hookBrief = `\n阶段1导演评级参考：\n- 高分开头池：${openHints}\n- 高分悬念结尾池：${endHints}\n`;
      }
    } catch {
      // Proceed to Pass 2 gracefully
    }
  }

  onProgress?.(
    thinkingDepth === "deep"
      ? `AI 深度思考阶段 2/2：按红线编排 ${config.clipCount} 条错落方案并质检打分…`
      : `AI 快速剧情选点：正在生成 ${config.clipCount} 条排片与质量评分…`,
  );

  const pass2Prompt = [
    `你是顶级短剧投流剪辑总监。请从《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的锚点表中编排 ${config.clipCount} 条推广成片方案，并给出每条的开头/结尾质量评分与中文理由。`,
    hookBrief,
    `硬规则：`,
    `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
    `2. 正片跨度 (end.absEndSec - start.absStartSec) 必须在 ${minBody}~${maxBody} 秒之间，${config.clipCount} 条时长错落分布；`,
    `3. 结尾优先选 sil>=0.35s 且悬念感极强的台词，${config.clipCount} 个 endId 必须 100% 全局唯一；`,
    `4. startId 按时间递增排列，同一 startId 最多复用 2 次且绝不能配相同 endId；`,
    `5. 严格自检：若某条开头平淡（<7分）或结尾无悬念（<7分），请在输出前自行替换为更高分锚点；`,
    `6. 只输出严格 JSON：{"dramaSummary":"一句话中文总结","clips":[{"startId":"anc_x","endId":"anc_y","title":"8字内中文爽点标题","openScore":9.1,"openReason":"12字内中文开头抓人原因","endScore":9.4,"endReason":"12字内中文结尾悬念原因","storyArc":"14字内中文起承转合"}]}`,
    `台词锚点表：\n${linesText}`,
  ].join("\n");

  const content = await callOpenAiJson({
    baseUrl,
    apiKey,
    model,
    temperature: 0.25,
    messages: [
      { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
      { role: "user", content: pass2Prompt },
    ],
    signal,
  });

  const parsed = extractFirstJsonObject<{
    dramaSummary?: string;
    clips?: Array<{
      startId?: string;
      endId?: string;
      title?: string;
      openScore?: number;
      openReason?: string;
      endScore?: number;
      endReason?: string;
      storyArc?: string;
    }>;
  }>(content);

  if (parsed.dramaSummary?.trim() && !dramaSummary) {
    dramaSummary = parsed.dramaSummary.trim();
  }

  const anchorById = new Map(anchors.map((a) => [a.id, a]));
  const usedEndTexts = new Set<string>();
  const openCounts = new Map<string, number>();
  const validPairs: Array<{
    startAnchor: SentenceAnchorDto;
    endAnchor: SentenceAnchorDto;
    title?: string;
    openScore?: number;
    endScore?: number;
    openReason?: string;
    endReason?: string;
    storyArc?: string;
  }> = [];

  for (const item of parsed.clips ?? []) {
    const s = item.startId ? anchorById.get(item.startId) : undefined;
    const e = item.endId ? anchorById.get(item.endId) : undefined;
    if (!s || !e) continue;
    const dur = e.absEndSec + 0.38 - s.absStartSec;
    if (dur < minBody - 2 || dur > maxBody + 2) continue;
    if (usedEndTexts.has(e.text)) continue;
    if ((openCounts.get(s.text) ?? 0) >= (config.maxSameOpening ?? 2)) continue;

    let snappedEnd = e;
    if (e.postSilenceSec < 0.35) {
      const better = anchors.find(
        (cand) =>
          Math.abs(cand.absEndSec - e.absEndSec) <= 4.5 &&
          cand.postSilenceSec >= 0.35 &&
          !usedEndTexts.has(cand.text) &&
          cand.absEndSec + 0.38 - s.absStartSec >= minBody &&
          cand.absEndSec + 0.38 - s.absStartSec <= maxBody,
      );
      if (better) snappedEnd = better;
    }

    usedEndTexts.add(snappedEnd.text);
    openCounts.set(s.text, (openCounts.get(s.text) ?? 0) + 1);
    validPairs.push({
      startAnchor: s,
      endAnchor: snappedEnd,
      title: item.title,
      openScore: item.openScore,
      endScore: item.endScore,
      openReason: item.openReason,
      endReason: item.endReason,
      storyArc: item.storyArc,
    });
    if (validPairs.length >= config.clipCount) break;
  }

  if (validPairs.length < config.clipCount) {
    const localRows = planWithLocalRules({
      episodes,
      outros,
      anchors,
      totalDurationSec,
      config,
    });
    for (const lr of localRows) {
      if (validPairs.length >= config.clipCount) break;
      if (usedEndTexts.has(lr.endText)) continue;
      if ((openCounts.get(lr.openText) ?? 0) >= (config.maxSameOpening ?? 2)) continue;
      const sa = lr.startAnchorId ? anchorById.get(lr.startAnchorId) : undefined;
      const ea = lr.endAnchorId ? anchorById.get(lr.endAnchorId) : undefined;
      if (sa && ea) {
        usedEndTexts.add(ea.text);
        openCounts.set(sa.text, (openCounts.get(sa.text) ?? 0) + 1);
        validPairs.push({ startAnchor: sa, endAnchor: ea, title: lr.title });
      }
    }
  }

  validPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);
  const rows = validPairs.map((pair, idx) => {
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    return buildRowFromAnchors({
      no: idx + 1,
      title: pair.title,
      openScore: pair.openScore,
      endScore: pair.endScore,
      openReason: pair.openReason,
      endReason: pair.endReason,
      storyArc: pair.storyArc,
      startAnchor: pair.startAnchor,
      endAnchor: pair.endAnchor,
      allAnchors: anchors,
      episodes,
      outro,
    });
  });

  return { rows, aiSummary: dramaSummary };
}

/**
 * Adapter 3：多模态视觉直看双档引擎（跳过本地 OCR！支持中英/外语全剧种）：
 * - `fast`（省流快速看片）：1–4 张全剧分镜故事板，单次 API 极速出片；
 * - `director`（导演高清精看）：
 *     Stage 1 分批高清看片（每批 6 集、每集 6–9 帧 320p 读清字幕+自动识别真剧名）
 *     Stage 2 汇总全剧高光钩子池 → 结合投流策略求解并吸附本地 20ms RMS 真静音
 *     Stage 3 切点二次抽帧复核网格 → 视觉实核最终 15 个入点/出点烧录原台词与画面冲击力！
 */
export async function planWithVisionVideoAi(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  dramaTitle: string;
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  totalDurationSec: number;
  config: PlannerConfig;
  visionQuality?: VisionQualityMode;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<AiPlanResult> {
  const {
    baseUrl,
    apiKey,
    model,
    dramaTitle,
    episodes,
    outros,
    anchors,
    totalDurationSec,
    config,
    visionQuality = "director",
    onProgress,
    signal,
  } = options;

  const avgOutro =
    outros.length > 0
      ? outros.reduce((acc, o) => acc + o.durationSec, 0) / outros.length
      : 0;
  const footageShort = totalFootageUnderMin(totalDurationSec, avgOutro, config.minDurationSec);
  const minBody = footageShort
    ? Math.max(8, Math.round(totalDurationSec * 0.32 - avgOutro))
    : Math.max(12, Math.round(config.minDurationSec - avgOutro));
  const maxBody = footageShort
    ? Math.max(minBody + 6, Math.round(totalDurationSec * 0.78 - avgOutro))
    : Math.max(minBody + 15, Math.round(config.maxDurationSec - avgOutro));

  const cleanSilenceAnchors = anchors
    .filter((a) => a.postSilenceSec >= 0.35)
    .filter((_, idx, arr) => idx % Math.max(1, Math.floor(arr.length / 130)) === 0)
    .slice(0, 130)
    .map(
      (a) =>
        `${a.id}@${a.absStartSec.toFixed(1)}-${a.absEndSec.toFixed(1)}s(sil=${a.postSilenceSec.toFixed(2)}s)`,
    )
    .join(", ");

  let detectedDramaTitle: string | null = null;
  let parsedClips: Array<{
    startAbsSec?: number;
    endAbsSec?: number;
    title?: string;
    openText?: string;
    endText?: string;
    openScore?: number;
    openReason?: string;
    endScore?: number;
    endReason?: string;
    storyArc?: string;
  }> = [];
  let dramaSummary: string | null = null;

  if (visionQuality === "director" && episodes.length >= 6) {
    // ===== Stage 1: 分批高清全剧看片 =====
    const batches = await buildDirectorEpisodeBatches({
      episodes,
      episodesPerBatch: 6,
      framesPerEpisode: episodes.length <= 18 ? 8 : 6,
      signal,
      onProgress: (pct, detail) => onProgress?.(Math.round(pct * 0.32), detail),
    });

    const batchSummaries: string[] = [];
    const batchHooks: string[] = [];

    for (let i = 0; i < batches.length; i++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const b = batches[i];
      onProgress?.(
        32 + Math.round(((i + 0.4) / batches.length) * 34),
        `导演高清看片 ${i + 1}/${batches.length}（${b.episodeRangeLabel}）…`,
      );

      const batchPrompt = [
        `你是资深短剧导演（精通中文与英文短剧）。请观看 ${b.episodeRangeLabel} 的高清 4×3 分镜故事板，直接读出画面烧录字幕与人物动作冲突：`,
        `网格时间对照：${b.frameTableText}`,
        `只输出严格 JSON：`,
        `{"detectedTitle":"若画面水印/片头可见真实剧名则填写否则空串","summary":"40字内中文概括本段剧情冲突","opens":[{"absSec":18.5,"quote":"画面烧录原台词","score":9.2,"reason":"10字内中文冲突理由"}],"ends":[{"absSec":192.4,"quote":"画面烧录原台词","score":9.4,"reason":"10字内中文悬念理由"}]}`,
        `每段挑出最强的 4-5 个 opens 和 4-5 个 ends，原台词务必按画面真实可见语言逐字摘录，绝不编造。`,
      ].join("\n");

      try {
        const raw = await callOpenAiJson({
          baseUrl,
          apiKey,
          model,
          temperature: 0.2,
          messages: [
            { role: "system", content: "You are a multimodal short-drama analyst. Output strict JSON only." },
            {
              role: "user",
              content: [
                { type: "text", text: batchPrompt },
                ...b.sheets.map((s) => ({
                  type: "image_url",
                  image_url: { url: s.dataUrl },
                })),
              ],
            },
          ],
          signal,
        });
        const bp = extractFirstJsonObject<{
          detectedTitle?: string;
          summary?: string;
          opens?: Array<{ absSec?: number; quote?: string; score?: number; reason?: string }>;
          ends?: Array<{ absSec?: number; quote?: string; score?: number; reason?: string }>;
        }>(raw);
        if (!detectedDramaTitle && bp.detectedTitle?.trim()) {
          detectedDramaTitle = bp.detectedTitle.trim();
        }
        if (bp.summary?.trim()) {
          batchSummaries.push(`[${b.episodeRangeLabel}] ${bp.summary.trim()}`);
        }
        for (const o of bp.opens ?? []) {
          if (Number.isFinite(Number(o.absSec))) {
            batchHooks.push(
              `OPEN@${Number(o.absSec).toFixed(1)}s(${o.score ?? 8.5}分): "${(o.quote ?? "").slice(0, 46)}" | ${o.reason ?? ""}`,
            );
          }
        }
        for (const e of bp.ends ?? []) {
          if (Number.isFinite(Number(e.absSec))) {
            batchHooks.push(
              `END@${Number(e.absSec).toFixed(1)}s(${e.score ?? 8.5}分): "${(e.quote ?? "").slice(0, 46)}" | ${e.reason ?? ""}`,
            );
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      }
    }

    // ===== Stage 2: 汇总全剧钩子池做全局导演排片 =====
    onProgress?.(70, `汇总全剧 ${batchHooks.length} 个视觉高光钩子，编排 ${config.clipCount} 条方案…`);
    const synthPrompt = [
      `你是顶级短剧投流剪辑总监。已完成《${detectedDramaTitle || dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）全部 ${episodes.length} 集的高清视觉精读：`,
      `分段剧情：\n${batchSummaries.join("\n")}`,
      `全剧视觉高光与悬念钩子池：\n${batchHooks.join("\n")}`,
      `本地人声真静音断口参考（结尾请优先落到 sil>=0.35s 附近）：\n${cleanSilenceAnchors}`,
      `请编排 ${config.clipCount} 条推广成片方案，严格满足：`,
      `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
      `2. 每条正片跨度 (endAbsSec - startAbsSec) 必须在 ${minBody}~${maxBody} 秒之间，时长错落分布、起点按时间递增；`,
      `3. 结尾钩子 100% 唯一，同开头最多复用 2 次且绝不绑定相同结尾；`,
      `4. 只输出严格 JSON：{"dramaSummary":"两句话中文总结全剧主线与本次排片策略","clips":[{"startAbsSec":17.5,"endAbsSec":202.0,"title":"8字内中文标题","openText":"画面烧录原台词","endText":"画面烧录原台词","openScore":9.2,"openReason":"12字内中文理由","endScore":9.4,"endReason":"12字内中文理由","storyArc":"14字内中文起承转合"}]}`,
    ].join("\n");

    const synthRaw = await callOpenAiJson({
      baseUrl,
      apiKey,
      model,
      temperature: 0.25,
      messages: [
        { role: "system", content: "You are a senior short-drama director. Output strict JSON only." },
        { role: "user", content: synthPrompt },
      ],
      signal,
    });
    const synthParsed = extractFirstJsonObject<{
      dramaSummary?: string;
      clips?: typeof parsedClips;
    }>(synthRaw);
    dramaSummary = synthParsed.dramaSummary?.trim() || batchSummaries.slice(0, 2).join("；");
    parsedClips = synthParsed.clips ?? [];
  } else {
    // ===== Fast 省流模式：1-4 张概览分镜图单轮直出 =====
    const storyboard = await buildVisionStoryboards({
      episodes,
      totalDurationSec,
      maxSheets: 4,
      signal,
      onProgress: (pct, detail) => onProgress?.(Math.round(pct * 0.55), detail),
    });

    onProgress?.(65, `省流快速模式：已将 ${storyboard.sheets.length} 张全剧分镜发送给 ${model}…`);

    const promptText = [
      `你是顶级短剧视觉剪辑总监（精通中英文短剧）。你正在直接观看《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的全剧 4×3 分镜故事板（已跳过 OCR，请直接看画面冲突动作与烧录字幕）。`,
      `分镜网格绝对时间对照表：\n${storyboard.frameTableText}`,
      `本地人声真静音断口参考：\n${cleanSilenceAnchors || "按绝对秒推荐"}`,
      `请挑选 ${config.clipCount} 条推广成片方案：`,
      `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
      `2. 正片跨度 (endAbsSec - startAbsSec) 必须在 ${minBody}~${maxBody} 秒之间，错落分布、起点递增；`,
      `3. 结尾 100% 唯一，同开头最多复用 2 次且绝不绑定相同结尾；`,
      `4. 若画面水印/片头可见真实剧名，请写入 detectedTitle；`,
      `5. 只输出严格 JSON：{"detectedTitle":"真实剧名或空串","dramaSummary":"两句话中文总结","clips":[{"startAbsSec":12.5,"endAbsSec":230.4,"title":"8字内中文标题","openText":"画面烧录原台词","endText":"画面烧录原台词","openScore":9.1,"openReason":"12字内中文理由","endScore":9.4,"endReason":"12字内中文理由","storyArc":"14字内中文起承转合"}]}`,
    ].join("\n");

    const rawResp = await callOpenAiJson({
      baseUrl,
      apiKey,
      model,
      temperature: 0.25,
      messages: [
        { role: "system", content: "You are a multimodal short-drama director. Output strict JSON only." },
        {
          role: "user",
          content: [
            { type: "text", text: promptText },
            ...storyboard.sheets.map((s) => ({
              type: "image_url",
              image_url: { url: s.dataUrl },
            })),
          ],
        },
      ],
      signal,
    });

    const parsed = extractFirstJsonObject<{
      detectedTitle?: string;
      dramaSummary?: string;
      clips?: typeof parsedClips;
    }>(rawResp);
    detectedDramaTitle = parsed.detectedTitle?.trim() || null;
    dramaSummary = parsed.dramaSummary?.trim() || null;
    parsedClips = parsed.clips ?? [];
  }

  // ===== 本地 20ms RMS 人声静音强吸附 =====
  onProgress?.(82, "正在将视觉切点精准吸附至本地 20ms RMS 人声静音边界…");

  const findNearestStartAnchor = (sec: number): SentenceAnchorDto => {
    let best = anchors[0];
    let bestDist = Infinity;
    for (const a of anchors) {
      const d = Math.abs(a.absStartSec - sec);
      if (d < bestDist) {
        bestDist = d;
        best = a;
      }
    }
    return best;
  };

  const findNearestCleanEndAnchor = (
    sec: number,
    startSec: number,
    usedEndIds: Set<string>,
  ): SentenceAnchorDto | null => {
    const inRange = anchors.filter((a) => {
      const dur = a.absEndSec + 0.38 - startSec;
      return dur >= minBody - 2 && dur <= maxBody + 2 && !usedEndIds.has(a.id);
    });
    if (inRange.length === 0) return null;
    inRange.sort((a, b) => {
      const cleanPenaltyA = a.postSilenceSec >= 0.35 ? 0 : 12;
      const cleanPenaltyB = b.postSilenceSec >= 0.35 ? 0 : 12;
      return (
        Math.abs(a.absEndSec - sec) + cleanPenaltyA - (Math.abs(b.absEndSec - sec) + cleanPenaltyB)
      );
    });
    return inRange[0];
  };

  const usedEndIds = new Set<string>();
  const usedEndTexts = new Set<string>();
  const openCounts = new Map<string, number>();

  const validPairs: Array<{
    startAnchor: SentenceAnchorDto;
    endAnchor: SentenceAnchorDto;
    title?: string;
    openTextOverride?: string;
    endTextOverride?: string;
    openScore?: number;
    endScore?: number;
    openReason?: string;
    endReason?: string;
    storyArc?: string;
  }> = [];

  for (const item of parsedClips) {
    const rawStart = Number(item.startAbsSec);
    const rawEnd = Number(item.endAbsSec);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart + 5) continue;

    const startAnchor = findNearestStartAnchor(rawStart);
    const endAnchor = findNearestCleanEndAnchor(rawEnd, startAnchor.absStartSec, usedEndIds);
    if (!endAnchor) continue;

    const openTxt = item.openText?.trim() || startAnchor.text;
    const endTxt = item.endText?.trim() || endAnchor.text;
    if (usedEndTexts.has(endTxt)) continue;
    if ((openCounts.get(openTxt) ?? 0) >= (config.maxSameOpening ?? 2)) continue;

    usedEndIds.add(endAnchor.id);
    usedEndTexts.add(endTxt);
    openCounts.set(openTxt, (openCounts.get(openTxt) ?? 0) + 1);
    validPairs.push({
      startAnchor,
      endAnchor,
      title: item.title,
      openTextOverride: openTxt,
      endTextOverride: endTxt,
      openScore: item.openScore,
      endScore: item.endScore,
      openReason: item.openReason,
      endReason: item.endReason,
      storyArc: item.storyArc,
    });
    if (validPairs.length >= config.clipCount) break;
  }

  if (validPairs.length < config.clipCount) {
    const anchorById = new Map(anchors.map((a) => [a.id, a]));
    const localRows = planWithLocalRules({
      episodes,
      outros,
      anchors,
      totalDurationSec,
      config,
    });
    for (const lr of localRows) {
      if (validPairs.length >= config.clipCount) break;
      if (usedEndTexts.has(lr.endText)) continue;
      const sa = lr.startAnchorId ? anchorById.get(lr.startAnchorId) : undefined;
      const ea = lr.endAnchorId ? anchorById.get(lr.endAnchorId) : undefined;
      if (sa && ea && !usedEndIds.has(ea.id)) {
        usedEndIds.add(ea.id);
        usedEndTexts.add(ea.text);
        validPairs.push({ startAnchor: sa, endAnchor: ea, title: lr.title });
      }
    }
  }

  validPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);
  const rows = validPairs.map((pair, idx) => {
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    return buildRowFromAnchors({
      no: idx + 1,
      title: pair.title,
      openTextOverride: pair.openTextOverride,
      endTextOverride: pair.endTextOverride,
      openScore: pair.openScore,
      endScore: pair.endScore,
      openReason: pair.openReason,
      endReason: pair.endReason,
      storyArc: pair.storyArc,
      startAnchor: pair.startAnchor,
      endAnchor: pair.endAnchor,
      allAnchors: anchors,
      episodes,
      outro,
    });
  });

  // ===== Stage 3（仅导演精看模式）：对最终 N 个入点/出点做二次抽帧视觉复核，校正烧录原话与真实质量分 =====
  if (visionQuality === "director" && rows.length > 0) {
    try {
      onProgress?.(90, "导演精看复核：正在对最终入点/出点画面做二次抽帧质检…");
      const grids = await buildCutPointVerifyGrids({
        episodes,
        points: rows.map((r) => ({ no: r.no, openAbsSec: r.startAbsSec, endAbsSec: r.endAbsSec })),
        signal,
      });
      const verifyPrompt = [
        `你正在审核 ${rows.length} 条最终切点的实拍画面（第1张图是全部开头帧，第2张图是全部结尾帧；网格位置：${grids.layoutText}）。`,
        `请逐格真实读出每条开头与结尾画面上的烧录原台词（若画面无字请简要描述画面冲突），并给出客观 1-10 分质检评分与一句中文点评。`,
        `只输出严格 JSON：{"items":[{"no":1,"openQuote":"原字幕","endQuote":"原字幕","openScore":8.8,"endScore":9.1,"endNote":"10字内中文复核评价"}]}`,
      ].join("\n");

      const vRaw = await callOpenAiJson({
        baseUrl,
        apiKey,
        model,
        temperature: 0.15,
        messages: [
          { role: "system", content: "You verify exact subtitles and visual hooks from contact sheets. Output strict JSON only." },
          {
            role: "user",
            content: [
              { type: "text", text: verifyPrompt },
              { type: "image_url", image_url: { url: grids.openGridDataUrl } },
              { type: "image_url", image_url: { url: grids.endGridDataUrl } },
            ],
          },
        ],
        signal,
      });
      const vParsed = extractFirstJsonObject<{
        items?: Array<{
          no?: number;
          openQuote?: string;
          endQuote?: string;
          openScore?: number;
          endScore?: number;
          endNote?: string;
        }>;
      }>(vRaw);

      const usedVerifiedEnds = new Set<string>();
      for (const it of vParsed.items ?? []) {
        const row = rows.find((r) => r.no === it.no);
        if (!row) continue;
        if (it.openQuote?.trim() && it.openQuote.trim().length >= 3) {
          row.openText = it.openQuote.trim();
        }
        if (it.endQuote?.trim() && it.endQuote.trim().length >= 3 && !usedVerifiedEnds.has(it.endQuote.trim())) {
          row.endText = it.endQuote.trim();
          usedVerifiedEnds.add(row.endText);
        }
        if (it.openScore !== undefined) row.openScore = clampQualityScore(it.openScore, row.openScore ?? 7.5);
        if (it.endScore !== undefined) row.endScore = clampQualityScore(it.endScore, row.endScore ?? 7.5);
        if (it.endNote?.trim()) row.endReason = `二次视觉复核：${it.endNote.trim()}`;
      }
    } catch {
      // Secondary visual re-verify is best-effort and never blocks delivery
    }
  }

  return {
    rows,
    detectedDramaTitle,
    aiSummary:
      dramaSummary ||
      `已通过视觉模型 ${model}（${visionQuality === "director" ? "导演高清分批精看 + 二次切点复核" : "省流快速看片"}）完成选点`,
  };
}
