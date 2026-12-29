import type {
  MashupMidSplicePointDto,
  MashupSourceItemDto,
} from "../../shared/duanju-ipc";
import { decodeMono16kPcm } from "../media/ffmpeg";
import type { EpisodeAudioIndex } from "./audio-envelope";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 跨源换源对齐深模块（MashupSpliceAligner）：
 * 窄接口 = 测试面：`align(源A, 源B) -> 已验证换源点[]`
 * 内部收敛：文本归一化与 n-gram 匹配 + 10Hz 对数响度能量包络 + 邻域多句确认 +
 * 全局 RANSAC 线性离群剔除 + 跨源倍速重采样音轨波形互相关精校。
 */

export function normalizeAlignmentText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fffa-z0-9]/g, "")
    .replace(/(内容由ai生成|画面为ai生成|热门漫剧|点击下方|观看全集)/g, "")
    .trim();
}

export function buildGrams(norm: string, n = 3): Set<string> {
  const out = new Set<string>();
  if (norm.length < n) return out;
  for (let i = 0; i <= norm.length - n; i++) {
    out.add(norm.slice(i, i + n));
  }
  return out;
}

export function countSharedGrams(a: Set<string>, b: Set<string>): number {
  let c = 0;
  for (const g of a) {
    if (b.has(g)) c++;
  }
  return c;
}

export function jaccardGrams(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const shared = countSharedGrams(a, b);
  return shared / Math.max(1, a.size + b.size - shared);
}

/**
 * 判断两条台词是否指向同一句话（允许 OCR/转写少量错字与截断前缀）。
 * 供换源剧情连贯性校验、RANSAC 前后句确认与体检官共用，避免三处阈值口径漂移。
 */
export function subtitleLinesCorrespond(a: string, b: string): boolean {
  const na = normalizeAlignmentText(a);
  const nb = normalizeAlignmentText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length < 4 || nb.length < 4) {
    return na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na));
  }
  const ga = buildGrams(na, 3);
  const gb = buildGrams(nb, 3);
  if (ga.size > 0 && gb.size > 0) {
    const shared = countSharedGrams(ga, gb);
    const ratio = shared / Math.max(1, Math.min(ga.size, gb.size));
    if (shared >= 3 && ratio >= 0.45) return true;
  }
  if (na.length >= 6 && nb.includes(na.slice(0, 6))) return true;
  if (nb.length >= 6 && na.includes(nb.slice(0, 6))) return true;
  return false;
}

export interface SpliceContinuityResult {
  /** 向后兼容字段：verified 时为 true，failed/insufficient_evidence 时为 false（缺字幕索引时例外保持 true 走音频兜底） */
  ok: boolean;
  /** verified=已验证连续 / failed=已证明不连续 / insufficient_evidence=证据不足（整源无字幕索引时才交给音频核验） */
  status: "verified" | "failed" | "insufficient_evidence";
  reason: string;
}

/**
 * 跨源换源「下一句话连贯性」独立校验（三端共用：对齐器 / 链求解器 / 体检官）：
 * 1. 换源切点两侧的锚定台词必须是同一句（防止同关键词/重复台词误配）；
 * 2. 切点 B 不得越过 B 源紧随其后的整句台词（防止音频对齐漂移/字幕跨度过大导致丢句）；
 * 3. A 源切点后的下一句与 B 源切点后的下一句必须剧情对应（防止切成「很后面的话」）。
 * 字幕索引不足时返回 ok: true（交给 10Hz 音轨互相关兜底），不误杀无字幕素材。
 */
export function evaluateSpliceContinuity(options: {
  sourceAId: string;
  cutA: number;
  sourceBId: string;
  cutB: number;
  matchedText?: string;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
}): SpliceContinuityResult {
  const { sourceAId, cutA, sourceBId, cutB, matchedText, subtitlesBySourceId } = options;
  const cleanLines = (sourceId: string): SubtitleLine[] =>
    (subtitlesBySourceId.get(sourceId) ?? [])
      .filter((l) => {
        const dur = l.absEndSec - l.absStartSec;
        return dur >= 0.1 && dur <= 4.8 && normalizeAlignmentText(l.text).length >= 3;
      })
      .slice()
      .sort((x, y) => x.absStartSec - y.absStartSec);

  const linesA = cleanLines(sourceAId);
  const linesB = cleanLines(sourceBId);
  if (linesA.length === 0 || linesB.length === 0) {
    // 整源无字幕索引：证据不足，交给 10Hz 音轨互相关兜底（保持 ok:true 向后兼容）。
    return { ok: true, status: "insufficient_evidence", reason: "无字幕索引，跳过剧情连贯校验" };
  }

  const findAnchor = (
    lines: SubtitleLine[],
    cut: number,
    isSideA: boolean,
  ): { idx: number; line: SubtitleLine } | null => {
    const matchedNorm = matchedText ? normalizeAlignmentText(matchedText) : "";
    if (matchedNorm.length >= 3) {
      let best: { idx: number; line: SubtitleLine; dist: number } | null = null;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.absEndSec < cut - 9 || l.absStartSec > cut + 5) continue;
        if (!subtitleLinesCorrespond(l.text, matchedText!)) continue;
        const dist = isSideA
          ? Math.abs(l.absEndSec - cut)
          : Math.min(Math.abs(l.absStartSec - cut), Math.abs(l.absEndSec - cut));
        if (!best || dist < best.dist) best = { idx: i, line: l, dist };
      }
      if (best) return { idx: best.idx, line: best.line };
    }
    let fallback: { idx: number; line: SubtitleLine } | null = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.absEndSec <= cut + (isSideA ? 0.6 : 0.8) && l.absEndSec >= cut - 9) {
        fallback = { idx: i, line: l };
      }
    }
    return fallback;
  };

  const aAnchor = findAnchor(linesA, cutA, true);
  const bAnchor = findAnchor(linesB, cutB, false);
  if (!aAnchor || !bAnchor) {
    // C2: 两侧均有字幕索引却在切点附近找不到锚点，绝不能 fail-open 判为连续！
    const missing: string[] = [];
    if (!aAnchor) missing.push(`A 源切点 ${cutA.toFixed(2)}s 附近`);
    if (!bAnchor) missing.push(`B 源切点 ${cutB.toFixed(2)}s 附近`);
    return {
      ok: false,
      status: "insufficient_evidence",
      reason: "切点附近缺少字幕锚点，无法验证下一句连贯性",
    };
  }

  if (!subtitleLinesCorrespond(aAnchor.line.text, bAnchor.line.text)) {
    const bothMatch =
      !!matchedText &&
      subtitleLinesCorrespond(aAnchor.line.text, matchedText) &&
      subtitleLinesCorrespond(bAnchor.line.text, matchedText);
    if (!bothMatch) {
      return {
        ok: false,
        status: "failed" as const,
        reason: `换源处两侧对白并非同一句（A「${aAnchor.line.text.slice(0, 14)}」≠ B「${bAnchor.line.text.slice(0, 14)}」）`,
      };
    }
  }

  const aNext = linesA[aAnchor.idx + 1] ?? null;
  const bNext = linesB[bAnchor.idx + 1] ?? null;

  if (bNext && bNext.absStartSec < cutB - 0.75) {
    return {
      ok: false,
      status: "failed" as const,
      reason: `换源点越过了 B 源下一句「${bNext.text.slice(0, 14)}」（切入 ${cutB.toFixed(2)}s > 下句起点 ${bNext.absStartSec.toFixed(2)}s），会丢句跳剧情`,
    };
  }

  if (cutA < aAnchor.line.absStartSec - 1.5 || cutA > aAnchor.line.absEndSec + 3.0) {
    return {
      ok: false,
      status: "failed" as const,
      reason: `切点 A 距锚定对白结束偏差过大 (${(cutA - aAnchor.line.absEndSec).toFixed(2)}s)`,
    };
  }
  if (cutB < bAnchor.line.absStartSec - 2.5 || cutB > bAnchor.line.absEndSec + 3.5) {
    return {
      ok: false,
      status: "failed" as const,
      reason: `切点 B 距锚定对白结束偏差过大 (${(cutB - bAnchor.line.absEndSec).toFixed(2)}s)`,
    };
  }

  const aNextSoon = Boolean(aNext && aNext.absStartSec - cutA <= 20);
  const bNextLocal = Boolean(bNext && bNext.absStartSec - cutB <= 20);
  if (aNextSoon && bNext && !bNextLocal) {
    return {
      ok: false,
      status: "failed" as const,
      reason: `A 源下一句紧接切点，但 B 源下一句「${bNext.text.slice(0, 14)}」拖到 ${(bNext.absStartSec - cutB).toFixed(1)}s 之后，疑似跳到后面剧情`,
    };
  }
  if (aNextSoon && bNextLocal && aNext && bNext) {
    if (!subtitleLinesCorrespond(aNext.text, bNext.text)) {
      return {
        ok: false,
        status: "failed" as const,
        reason: `换源后下一句不衔接：A 延续「${aNext.text.slice(0, 14)}」，B 却接到「${bNext.text.slice(0, 14)}」`,
      };
    }
  }

  return { ok: true, status: "verified", reason: "换源前后对白连续衔接" };
}

export async function compute10HzEnergyVector(
  filePath: string,
  maxSec: number,
  signal?: AbortSignal,
): Promise<Float32Array> {
  try {
    const pcm = await decodeMono16kPcm(filePath, { startSec: 0, durationSec: maxSec, signal });
    const hop = 1600; // 100ms = 10Hz
    const n = Math.floor(pcm.length / hop);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const base = i * hop;
      for (let k = 0; k < hop; k++) {
        const v = pcm[base + k] / 32768;
        sum += v * v;
      }
      out[i] = Math.sqrt(sum / hop);
    }
    return out;
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) {
      throw new Error("TASK_CANCELLED");
    }
    throw err;
  }
}

export function pearsonWindow(
  a: Float32Array,
  offA: number,
  b: Float32Array,
  offB: number,
  len: number,
): number {
  if (offA + len > a.length || offB + len > b.length || len < 15) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < len; i++) {
    sumA += a[offA + i];
    sumB += b[offB + i];
  }
  const meanA = sumA / len;
  const meanB = sumB / len;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < len; i++) {
    const da = a[offA + i] - meanA;
    const db = b[offB + i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 1e-9 ? num / den : 0;
}

export function bestSlidingPearson(a: Float32Array, b: Float32Array, maxLagSteps = 20): number {
  const minLen = Math.min(a.length, b.length, 800);
  const winLen = Math.min(minLen - maxLagSteps, 360);
  if (winLen < 50) return 0;
  let best = 0;
  for (let lag = -maxLagSteps; lag <= maxLagSteps; lag += 2) {
    const offA = lag >= 0 ? lag : 0;
    const offB = lag >= 0 ? 0 : -lag;
    if (offA + winLen > a.length || offB + winLen > b.length) continue;
    const r = pearsonWindow(a, offA, b, offB, winLen);
    if (r > best) best = r;
  }
  return best;
}

function findPostSilenceAfter(
  timeSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  durationSec: number,
): number {
  if (!audioEp || audioEp.runs.length === 0) return 0.4;
  for (let i = 0; i < audioEp.runs.length; i++) {
    const r = audioEp.runs[i];
    if (r.absEndSec >= timeSec - 0.5 && r.absStartSec <= timeSec + 0.5) {
      const next = audioEp.runs[i + 1];
      if (!next) return Math.max(0.3, durationSec - r.absEndSec);
      return Math.max(0, next.absStartSec - r.absEndSec);
    }
  }
  return 0.35;
}

function snapSymmetricPostSpeechSilence(
  endSec: number,
  gapSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  minSec: number,
  maxSec: number,
): number {
  let cut = endSec + Math.min(0.12, gapSec * 0.45);
  if (audioEp && audioEp.runs.length > 0) {
    const runIdx = audioEp.runs.findIndex(
      (r) => r.absEndSec >= endSec - 0.5 && r.absStartSec <= endSec + 0.4,
    );
    if (runIdx >= 0) {
      const r = audioEp.runs[runIdx];
      const nextR = audioEp.runs[runIdx + 1];
      const safeEnd = r.absEndSec + Math.min(0.1, Math.max(0.03, gapSec * 0.4));
      cut = nextR ? Math.min(safeEnd, Math.max(r.absEndSec + 0.02, nextR.absStartSec - 0.04)) : safeEnd;
    }
  }
  return Math.round(Math.min(maxSec, Math.max(minSec, cut)) * 100) / 100;
}

function refineCutWithinLocalSilence(
  targetSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  minSec: number,
  maxSec: number,
  maxShiftSec = 0.25,
): number {
  let cut = Math.min(maxSec, Math.max(minSec, targetSec));
  if (audioEp && audioEp.runs.length > 0) {
    const inside = audioEp.runs.find((r) => cut > r.absStartSec + 0.04 && cut < r.absEndSec - 0.04);
    if (inside) {
      const toEnd = inside.absEndSec + 0.04 - cut;
      const toStart = cut - (inside.absStartSec - 0.04);
      if (toEnd <= maxShiftSec && toEnd <= toStart) {
        cut = inside.absEndSec + 0.04;
      } else if (toStart <= maxShiftSec) {
        cut = inside.absStartSec - 0.04;
      }
    }
  }
  return Math.round(Math.min(maxSec, Math.max(minSec, cut)) * 100) / 100;
}

/**
 * 10Hz 对数响度包络跨源波形精校（支持相对倍速重采样）：
 * 以切点前后共 8s 跨接窗口 [tA - 5s, tA + 3s] 做时间缩放后的皮尔逊相关性滑动搜索，
 * 既能把字幕时间戳误差锁定回 ±0.1s，也能在切点后出现镜头/剪辑分支时立即拉低 r 并拦断错误换源。
 */
export function verifyAndAlignSpliceAudio(
  vecA: Float32Array,
  vecB: Float32Array,
  tA: number,
  tBEst: number,
  slopeBoverA: number,
): { alignedB: number; peakR: number } | null {
  if (vecA.length < 40 || vecB.length < 40) return null;
  if (!Number.isFinite(slopeBoverA) || slopeBoverA < 0.7 || slopeBoverA > 1.45) return null;

  const durA = vecA.length / 10;
  const postSec = Math.max(1.0, Math.min(3.0, durA - tA - 0.2));
  const preSec = Math.max(2.5, Math.min(8.0 - postSec, tA - 0.1));
  const totalSecA = preSec + postSec;
  if (totalSecA < 4.5) return null;

  const sA0 = Math.max(0, Math.round((tA - preSec) * 10));
  const wA = Math.round(totalSecA * 10);
  if (sA0 + wA > vecA.length) return null;

  const wB = Math.round(wA / slopeBoverA);
  if (wB < 30 || wB >= vecB.length) return null;

  // Build slope-rescaled log-RMS template from A (dA / dB = slopeBoverA)
  const pat = new Float32Array(wB);
  let sumX = 0;
  for (let i = 0; i < wB; i++) {
    const pos = sA0 + i * slopeBoverA;
    const lo = Math.min(vecA.length - 1, Math.floor(pos));
    const hi = Math.min(vecA.length - 1, lo + 1);
    const frac = pos - Math.floor(pos);
    const val = vecA[lo] * (1 - frac) + vecA[hi] * frac;
    const logV = Math.log10(Math.max(0, val) + 1e-4);
    pat[i] = logV;
    sumX += logV;
  }
  const meanX = sumX / wB;
  let denX = 0;
  for (let i = 0; i < wB; i++) {
    const dx = pat[i] - meanX;
    pat[i] = dx;
    denX += dx * dx;
  }
  if (denX < 1e-8) return null;

  const preStepsB = (tA * 10 - sA0) / slopeBoverA;
  const estStartB = Math.round(tBEst * 10 - preStepsB);
  const searchMin = Math.max(0, estStartB - 100);
  const searchMax = Math.min(vecB.length - wB, estStartB + 100);
  if (searchMin > searchMax) return null;

  // Precompute log-RMS for search slice of B
  const bSliceStart = searchMin;
  const bSliceEnd = searchMax + wB;
  const logB = new Float32Array(bSliceEnd - bSliceStart);
  for (let i = 0; i < logB.length; i++) {
    logB[i] = Math.log10(Math.max(0, vecB[bSliceStart + i]) + 1e-4);
  }

  const corrAt = (startIdx: number): number => {
    const base = startIdx - bSliceStart;
    let sumY = 0;
    for (let i = 0; i < wB; i++) sumY += logB[base + i];
    const meanY = sumY / wB;
    let num = 0;
    let denY = 0;
    for (let i = 0; i < wB; i++) {
      const dy = logB[base + i] - meanY;
      num += pat[i] * dy;
      denY += dy * dy;
    }
    const den = Math.sqrt(denX * denY);
    return den > 1e-9 ? num / den : 0;
  };

  // 逐点计算 [searchMin, searchMax] 相关度曲线：真实短剧对白存在近似周期节律（句长+停顿 ~4–5s），
  // 合成/节律高度规则的对白会让 ±10s 窗口内出现多个几乎并列的周期相关峰；
  // 纯 argmax 会为了 +0.005 的噪声抖动跳到 4 秒外的周期重影，把切入点锁到错误台词上。
  const corrCurve = new Float32Array(searchMax - searchMin + 1);
  let bestIdx = searchMin;
  let bestR = -2;
  for (let idx = searchMin; idx <= searchMax; idx++) {
    const r = corrAt(idx);
    corrCurve[idx - searchMin] = r;
    if (r > bestR) {
      bestR = r;
      bestIdx = idx;
    }
  }

  // 近邻偏好 tie-breaker：字幕锚点 + 全局线性预测点给出的 estStartB 附近（±1.5s）若已有高相关峰，
  // 只有当远处峰值比近处峰值显著更强（优势 > 0.03，足以排除周期并列抖动）时，才采信远处偏移峰。
  const NEAR_ANCHOR_STEPS = 15; // ±1.5s
  const PERIODIC_TIE_MARGIN = 0.03;
  const nearLo = Math.max(searchMin, estStartB - NEAR_ANCHOR_STEPS);
  const nearHi = Math.min(searchMax, estStartB + NEAR_ANCHOR_STEPS);
  let nearIdx = estStartB;
  let nearR = -2;
  for (let idx = nearLo; idx <= nearHi; idx++) {
    const r = corrCurve[idx - searchMin];
    if (r > nearR) {
      nearR = r;
      nearIdx = idx;
    }
  }
  if (
    nearR > -2 &&
    Math.abs(bestIdx - estStartB) > NEAR_ANCHOR_STEPS &&
    bestR - nearR < PERIODIC_TIE_MARGIN
  ) {
    bestIdx = nearIdx;
    bestR = nearR;
  }

  // Sub-100ms 3-point parabolic refinement around peak
  let refinedIdx = bestIdx;
  if (bestIdx > searchMin && bestIdx < searchMax) {
    const rPrev = corrCurve[bestIdx - 1 - searchMin];
    const rNext = corrCurve[bestIdx + 1 - searchMin];
    const denom = rPrev - 2 * bestR + rNext;
    if (denom < -1e-6) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (rPrev - rNext)) / denom));
      refinedIdx = bestIdx + delta;
    }
  }

  const alignedB = Math.round(((refinedIdx + preStepsB) / 10) * 100) / 100;
  return { alignedB, peakR: Math.round(bestR * 1000) / 1000 };
}

/**
 * 构建经过「长跨度异常字幕过滤 + 邻域多句序列确认 + 全局 RANSAC 线性离群剔除 + 10Hz 音轨波形精校」的跨源换源点表。
 * 保证每条兼容换源点在 A→B 与 B→A 双向切换时均落在同一句间静音中点，彻底杜绝跳剧情、倒带与复读。
 */
export function buildVerifiedSplicePoints(options: {
  activeSources: MashupSourceItemDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  energyVecsBySourceId?: Map<string, Float32Array>;
}): { splicePoints: MashupMidSplicePointDto[]; pairSlopes: Map<string, number> } {
  const { activeSources, subtitlesBySourceId, audioBySourceId, energyVecsBySourceId } = options;
  const splicePoints: MashupMidSplicePointDto[] = [];
  const pairSlopes = new Map<string, number>();

  interface PreLine {
    line: SubtitleLine;
    norm: string;
    g3: Set<string>;
  }

  const prepLines = (src: MashupSourceItemDto): PreLine[] => {
    const raw = subtitlesBySourceId.get(src.id) ?? [];
    const out: PreLine[] = [];
    for (const l of raw) {
      if (l.absEndSec < src.bodyStartSec + 12 || l.absEndSec > src.bodyEndSec - 8) continue;
      // Reject collapsed/merged long Whisper blocks (>4.8s) whose absEndSec drifts 5–20s past actual dialogue!
      if (l.absEndSec - l.absStartSec > 4.8) continue;
      const norm = normalizeAlignmentText(l.text);
      if (norm.length < 5) continue;
      out.push({ line: l, norm, g3: buildGrams(norm, 3) });
    }
    return out;
  };

  const textSim = (a: PreLine, b: PreLine): number => {
    const shared = countSharedGrams(a.g3, b.g3);
    const minG = Math.max(1, Math.min(a.g3.size, b.g3.size));
    const ratio = shared / minG;
    const sub6 =
      (a.norm.length >= 6 && b.norm.includes(a.norm.slice(0, 6))) ||
      (b.norm.length >= 6 && a.norm.includes(b.norm.slice(0, 6)));
    if ((shared >= 3 && ratio >= 0.45) || sub6) {
      return ratio + (sub6 ? 0.25 : 0);
    }
    return 0;
  };

  const preBySrc = new Map<string, PreLine[]>();
  for (const s of activeSources) preBySrc.set(s.id, prepLines(s));

  for (let i = 0; i < activeSources.length; i++) {
    const a = activeSources[i];
    const preA = preBySrc.get(a.id) ?? [];
    const audioA = audioBySourceId.get(a.id);
    const vecA = energyVecsBySourceId?.get(a.id);

    for (let j = i + 1; j < activeSources.length; j++) {
      const b = activeSources[j];
      if (b.effectiveOrientation !== a.effectiveOrientation) continue;
      const preB = preBySrc.get(b.id) ?? [];
      if (preA.length === 0 || preB.length === 0) continue;
      const audioB = audioBySourceId.get(b.id);
      const vecB = energyVecsBySourceId?.get(b.id);
      const hasAudioVecs = Boolean(vecA && vecA.length >= 40 && vecB && vecB.length >= 40);

      interface RawMatch {
        idxA: number;
        idxB: number;
        la: SubtitleLine;
        lb: SubtitleLine;
        gapA: number;
        gapB: number;
        support: number;
        sim: number;
      }

      /**
       * 前后句连贯预确认：同一句对白命中后，两侧紧接着的下一句（局部 20s 内）必须也指向同一句，
       * 否则典型是重复口头禅/关键词误配（后续剧情完全分叉），直接淘汰，避免污染 RANSAC。
       */
      const continuationConfirms = (idxA: number, idxB: number): boolean => {
        const la = preA[idxA]?.line;
        const lb = preB[idxB]?.line;
        if (!la || !lb) return true;
        const aNext = preA[idxA + 1]?.line;
        const bNext = preB[idxB + 1]?.line;
        const aNextLocal = aNext && aNext.absStartSec - la.absEndSec <= 20;
        const bNextLocal = bNext && bNext.absStartSec - lb.absEndSec <= 20;
        if (aNext && aNext.absStartSec - la.absEndSec <= 12 && bNext && !bNextLocal) {
          return false;
        }
        if (aNextLocal && bNextLocal && aNext && bNext) {
          return subtitleLinesCorrespond(aNext.text, bNext.text);
        }
        return true;
      };

      const rawMatches: RawMatch[] = [];
      for (let idxA = 0; idxA < preA.length; idxA++) {
        const pa = preA[idxA];
        let bestIdxB = -1;
        let bestScore = -1;
        let bestSupport = 0;
        let bestSim = 0;

        for (let idxB = 0; idxB < preB.length; idxB++) {
          const pb = preB[idxB];
          const sim = textSim(pa, pb);
          if (sim <= 0) continue;
          if (!continuationConfirms(idxA, idxB)) continue;

          // Chronological neighborhood confirmation within ±3/±4 lines & ±14/±16s
          let support = 0;
          const aLo = Math.max(0, idxA - 3);
          const aHi = Math.min(preA.length - 1, idxA + 3);
          const bLo = Math.max(0, idxB - 4);
          const bHi = Math.min(preB.length - 1, idxB + 4);
          for (let i2 = aLo; i2 <= aHi; i2++) {
            if (i2 === idxA) continue;
            const dA = preA[i2].line.absEndSec - pa.line.absEndSec;
            if (Math.abs(dA) > 14 || Math.abs(dA) < 0.3) continue;
            let hitNeighbor = false;
            for (let j2 = bLo; j2 <= bHi; j2++) {
              if (j2 === idxB) continue;
              const dB = preB[j2].line.absEndSec - pb.line.absEndSec;
              if (dA * dB <= 0 || Math.abs(dB) > 16) continue;
              const localRatio = dA / dB;
              if (localRatio < 0.7 || localRatio > 1.45) continue;
              if (textSim(preA[i2], preB[j2]) > 0) {
                hitNeighbor = true;
                break;
              }
            }
            if (hitNeighbor) support++;
          }

          const score = support * 2.0 + sim;
          if (score > bestScore) {
            bestScore = score;
            bestIdxB = idxB;
            bestSupport = support;
            bestSim = sim;
          }
        }

        if (bestIdxB < 0) continue;
        const la = pa.line;
        const lb = preB[bestIdxB].line;
        const gapA = findPostSilenceAfter(la.absEndSec, audioA, a.durationSec);
        const gapB = findPostSilenceAfter(lb.absEndSec, audioB, b.durationSec);

        // Deduplicate closely spaced matches (<6s in A) keeping stronger support/sim
        const prevM = rawMatches[rawMatches.length - 1];
        if (prevM && la.absEndSec - prevM.la.absEndSec < 6.0) {
          if (bestSupport * 2 + bestSim > prevM.support * 2 + prevM.sim) {
            rawMatches[rawMatches.length - 1] = {
              idxA,
              idxB: bestIdxB,
              la,
              lb,
              gapA,
              gapB,
              support: bestSupport,
              sim: bestSim,
            };
          }
        } else if (rawMatches.length < 48) {
          rawMatches.push({ idxA, idxB: bestIdxB, la, lb, gapA, gapB, support: bestSupport, sim: bestSim });
        }
      }

      if (rawMatches.length === 0) continue;

      // Global RANSAC linear timeline fit: tB = invSlope * tA + intercept (slopeBoverA = 1 / invSlope = dA / dB)
      let bestModel: {
        invSlope: number;
        intercept: number;
        inliers: RawMatch[];
        supportSum: number;
        medRes: number;
      } | null = null;

      for (let m1 = 0; m1 < rawMatches.length; m1++) {
        for (let m2 = m1 + 1; m2 < rawMatches.length; m2++) {
          const dA = rawMatches[m2].la.absEndSec - rawMatches[m1].la.absEndSec;
          const dB = rawMatches[m2].lb.absEndSec - rawMatches[m1].lb.absEndSec;
          if (dA < 16 || dB < 12) continue;
          const sBoverA = dA / dB;
          if (sBoverA < 0.72 || sBoverA > 1.38) continue;
          const invSlope = dB / dA;
          const intercept = rawMatches[m1].lb.absEndSec - invSlope * rawMatches[m1].la.absEndSec;

          const inliers: RawMatch[] = [];
          const residuals: number[] = [];
          let supportSum = 0;
          for (const rm of rawMatches) {
            const res = Math.abs(rm.lb.absEndSec - (invSlope * rm.la.absEndSec + intercept));
            if (res <= 3.2) {
              inliers.push(rm);
              residuals.push(res);
              supportSum += rm.support;
            }
          }
          if (inliers.length < 2) continue;
          residuals.sort((x, y) => x - y);
          const medRes = residuals[Math.floor(residuals.length / 2)];
          if (
            !bestModel ||
            inliers.length > bestModel.inliers.length ||
            (inliers.length === bestModel.inliers.length && supportSum > bestModel.supportSum) ||
            (inliers.length === bestModel.inliers.length &&
              supportSum === bestModel.supportSum &&
              medRes < bestModel.medRes)
          ) {
            bestModel = { invSlope, intercept, inliers, supportSum, medRes };
          }
        }
      }

      let slopeBoverA = 1.0;
      let verifiedMatches: RawMatch[] = [];
      let hasLinearConsensus = false;

      if (bestModel && bestModel.inliers.length >= 3) {
        hasLinearConsensus = true;
        // Refine slope using median pairwise slope across inliers for maximum stability
        const inlierSlopes: number[] = [];
        const ins = bestModel.inliers;
        for (let m1 = 0; m1 < ins.length; m1++) {
          for (let m2 = m1 + 1; m2 < ins.length; m2++) {
            const dA = ins[m2].la.absEndSec - ins[m1].la.absEndSec;
            const dB = ins[m2].lb.absEndSec - ins[m1].lb.absEndSec;
            if (dA >= 16 && dB >= 12) {
              const s = dA / dB;
              if (s >= 0.72 && s <= 1.38) inlierSlopes.push(s);
            }
          }
        }
        if (inlierSlopes.length > 0) {
          inlierSlopes.sort((x, y) => x - y);
          slopeBoverA = Math.round(inlierSlopes[Math.floor(inlierSlopes.length / 2)] * 100) / 100;
        } else {
          slopeBoverA = Math.round((1 / bestModel.invSlope) * 100) / 100;
        }
        const refinedInvSlope = 1 / slopeBoverA;
        const intercepts = ins.map((rm) => rm.lb.absEndSec - refinedInvSlope * rm.la.absEndSec).sort((x, y) => x - y);
        const refinedIntercept = intercepts[Math.floor(intercepts.length / 2)];

        pairSlopes.set(`${a.id}|${b.id}`, slopeBoverA);
        pairSlopes.set(`${b.id}|${a.id}`, Math.round((1 / slopeBoverA) * 100) / 100);

        verifiedMatches = rawMatches.filter(
          (rm) => Math.abs(rm.lb.absEndSec - (refinedInvSlope * rm.la.absEndSec + refinedIntercept)) <= 3.2,
        );
      } else {
        // Without a 2-point global linear fit, require neighborhood confirmation (or strong audio check later)
        verifiedMatches = rawMatches.filter((rm) => rm.support >= 1);
      }

      if (verifiedMatches.length === 0) continue;

      // Thin verified matches to >= 12s spacing in A, preferring stronger support + cleaner silence
      const thinned: RawMatch[] = [];
      for (const rm of verifiedMatches) {
        const prevM = thinned[thinned.length - 1];
        if (prevM && rm.la.absEndSec - prevM.la.absEndSec < 12.0) {
          const curScore = rm.support * 2 + Math.min(0.6, Math.min(rm.gapA, rm.gapB));
          const prevScore = prevM.support * 2 + Math.min(0.6, Math.min(prevM.gapA, prevM.gapB));
          if (curScore > prevScore) thinned[thinned.length - 1] = rm;
        } else if (thinned.length < 24) {
          thinned.push(rm);
        }
      }

      const speedDelta = Math.round(Math.abs(slopeBoverA - 1.0) * 100) / 100;
      const minAudioCorr = hasLinearConsensus ? 0.62 : 0.75;

      for (const rm of thinned) {
        const minGap = Math.min(rm.gapA, rm.gapB);
        if (minGap < 0.22) continue;

        // Symmetric shared-silence exit/entry point in A right after rm.la
        const cutA = snapSymmetricPostSpeechSilence(
          rm.la.absEndSec,
          rm.gapA,
          audioA,
          a.bodyStartSec + 10,
          a.bodyEndSec,
        );

        let cutB = snapSymmetricPostSpeechSilence(
          rm.lb.absEndSec,
          rm.gapB,
          audioB,
          b.bodyStartSec,
          b.bodyEndSec - 10,
        );
        let audioCorr: number | undefined;

        let outOfBoundsAligned = false;
        let audioRealigned = false;
        const textSnappedCutB = cutB;
        if (hasAudioVecs && vecA && vecB) {
          const audioMatch = verifyAndAlignSpliceAudio(vecA, vecB, cutA, rm.lb.absEndSec, slopeBoverA);
          if (audioMatch) {
            audioCorr = audioMatch.peakR;
            const driftFromText = Math.abs(audioMatch.alignedB - rm.lb.absEndSec);
            if (audioMatch.peakR >= minAudioCorr && driftFromText > 4.5) {
              // 波形峰值离字幕锚点超过 4.5s，基本是重复语音节律误配，不能据此把切入点拨到很后面
              audioCorr = 0;
            } else if (audioMatch.peakR >= minAudioCorr) {
              // Never clamp an audio-locked point by >0.25s into b.bodyEndSec - 10; drop if too close to tail/head!
              if (audioMatch.alignedB < b.bodyStartSec || audioMatch.alignedB > b.bodyEndSec - 10) {
                outOfBoundsAligned = true;
              } else {
                cutB = refineCutWithinLocalSilence(
                  audioMatch.alignedB,
                  audioB,
                  b.bodyStartSec,
                  b.bodyEndSec - 10,
                  0.25,
                );
                audioRealigned = cutB !== textSnappedCutB;
              }
            }
          }
        }

        if (outOfBoundsAligned || cutB < b.bodyStartSec || cutB > b.bodyEndSec - 10) continue;

        // 下一句话连贯性闸门：音轨精校若把 B 源切入点拨过后续整句，退回文本吸附点；仍不连贯则整点淘汰。
        const reasons: string[] = [];
        let continuity = evaluateSpliceContinuity({
          sourceAId: a.id,
          cutA,
          sourceBId: b.id,
          cutB,
          matchedText: rm.la.text,
          subtitlesBySourceId,
        });
        if (!continuity.ok && audioRealigned) {
          // 原峰只验证了被否决的切入点。保留字幕点用于诊断，禁止把原峰分数移给它参与排片。
          reasons.push(`音轨精校点剧情不连贯（${continuity.reason}），字幕回退点未经音轨验证`);
          audioCorr = undefined;
          cutB = textSnappedCutB;
          continuity = evaluateSpliceContinuity({
            sourceAId: a.id,
            cutA,
            sourceBId: b.id,
            cutB,
            matchedText: rm.la.text,
            subtitlesBySourceId,
          });
        }
        if (!continuity.ok) continue;

        const nearCutA = (a.sceneCutTimes ?? []).some((t) => Math.abs(t - cutA) <= 0.85);
        const nearCutB = (b.sceneCutTimes ?? []).some((t) => Math.abs(t - cutB) <= 0.85);
        const nearSceneCut = nearCutA || nearCutB;

        if (speedDelta > 0.14) reasons.push(`倍速差 ${Math.round(speedDelta * 100)}% (>14%)`);
        if (a.qualityTier === "low" || b.qualityTier === "low") reasons.push("含低清源");
        if (minGap < 0.24) reasons.push(`句尾静音仅 ${minGap.toFixed(2)}s`);
        if (audioCorr !== undefined && audioCorr < minAudioCorr) {
          reasons.push(`音轨波形不连续 (r=${audioCorr.toFixed(3)}<${minAudioCorr})`);
        }
        const compatible = reasons.length === 0;

        splicePoints.push({
          sourceIdA: a.id,
          timeA: cutA,
          sourceIdB: b.id,
          timeB: cutB,
          matchedText: rm.la.text.slice(0, 52),
          postSilenceSec: Math.round(minGap * 100) / 100,
          speedRatioDelta: speedDelta,
          ...(audioCorr !== undefined ? { audioCorr } : {}),
          nearSceneCut,
          compatible,
          ...(reasons.length > 0 ? { incompatReason: reasons.join("；") } : {}),
        });
      }
    }
  }

  return { splicePoints, pairSlopes };
}
