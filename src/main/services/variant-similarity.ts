// 单一去重默认值：数据库列默认值、展示/校验路径与工作流建批的兜底都读它，
// 避免同一条产品规则在多处写出不同的数字。
export const DEFAULT_DEDUPE_THRESHOLD = 0.65;

export interface CompositionSegment {
  candidateId: string;
  assetId: string;
  startMs: number;
  endMs: number;
  orderIndex: number;
}

export interface VariantComposition {
  id: string;
  segments: CompositionSegment[];
}

export interface SimilarityResult {
  score: number;
  duplicate: boolean;
  reasons: string[];
}

function durationOf(segments: CompositionSegment[]): number {
  return segments.reduce((sum, segment) => sum + Math.max(0, segment.endMs - segment.startMs), 0);
}

function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function intervalIou(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const overlap = overlapMs(aStart, aEnd, bStart, bEnd);
  const union = Math.max(aEnd, bEnd) - Math.min(aStart, bStart);
  return union > 0 ? overlap / union : 0;
}

export function computeVariantSimilarity(
  a: VariantComposition,
  b: VariantComposition,
  threshold = DEFAULT_DEDUPE_THRESHOLD
): SimilarityResult {
  const aCandidates = new Set(a.segments.map((segment) => segment.candidateId));
  const bCandidates = new Set(b.segments.map((segment) => segment.candidateId));
  const union = new Set([...aCandidates, ...bCandidates]);
  const intersection = [...aCandidates].filter((id) => bCandidates.has(id));
  const candidateOverlap = union.size > 0 ? intersection.length / union.size : 0;

  const aDuration = durationOf(a.segments);
  const bDuration = durationOf(b.segments);
  const maxDuration = Math.max(aDuration, bDuration, 1);
  let sharedRange = 0;
  for (const segmentA of a.segments) {
    for (const segmentB of b.segments) {
      if (segmentA.assetId !== segmentB.assetId) continue;
      sharedRange += overlapMs(segmentA.startMs, segmentA.endMs, segmentB.startMs, segmentB.endMs);
    }
  }
  const rangeOverlap = Math.min(1, sharedRange / maxDuration);

  const aFirst = [...a.segments].sort((x, y) => x.orderIndex - y.orderIndex)[0];
  const bFirst = [...b.segments].sort((x, y) => x.orderIndex - y.orderIndex)[0];
  const openingSimilarity =
    aFirst && bFirst && aFirst.assetId === bFirst.assetId
      ? intervalIou(aFirst.startMs, aFirst.endMs, bFirst.startMs, bFirst.endMs)
      : 0;

  const durationSimilarity =
    aDuration > 0 && bDuration > 0 ? 1 - Math.abs(aDuration - bDuration) / Math.max(aDuration, bDuration) : 0;

  const score = Math.min(
    1,
    0.45 * candidateOverlap + 0.3 * rangeOverlap + 0.15 * openingSimilarity + 0.1 * durationSimilarity
  );

  const reasons: string[] = [];
  if (candidateOverlap >= 0.99) reasons.push("使用相同候选片段");
  if (rangeOverlap >= 0.8) reasons.push("时间段高度重叠");
  if (openingSimilarity >= 0.8) reasons.push("开头镜头相同");
  if (durationSimilarity >= 0.95) reasons.push("总时长几乎一致");

  return { score: Math.round(score * 100) / 100, duplicate: score >= threshold, reasons };
}

export function findDuplicatePairs(
  variants: VariantComposition[],
  threshold = DEFAULT_DEDUPE_THRESHOLD
): Array<{ aId: string; bId: string; score: number; reasons: string[] }> {
  const pairs: Array<{ aId: string; bId: string; score: number; reasons: string[] }> = [];
  for (let i = 0; i < variants.length; i++) {
    for (let j = i + 1; j < variants.length; j++) {
      const result = computeVariantSimilarity(variants[i], variants[j], threshold);
      if (result.duplicate) {
        pairs.push({
          aId: variants[i].id,
          bId: variants[j].id,
          score: result.score,
          reasons: result.reasons,
        });
      }
    }
  }
  return pairs;
}
