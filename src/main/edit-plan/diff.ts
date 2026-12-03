import type { CepSegment, CepSpec } from "./schemas";

/**
 * 版本对比（SPEC-10 §25.13）。
 *
 * 设计取舍：不做通用的序列 diff（LCS），而是按「素材 + 入点」对齐后再比出点/角色/音频。
 * 理由：剪片段的身份就是「从哪条素材的哪一秒开始」，用文本 LCS 对齐会把「删了一段」
 * 和「改了三段的顺序」混成同一个结论——用户看不出到底动了什么。
 */

export interface DiffSegmentRef {
  index: number;
  assetId: string;
  srcInMs: number;
  srcOutMs: number;
  role: CepSegment["role"];
  audioMode: CepSegment["audioMode"];
}

export interface ChangedSegment {
  leftIndex: number;
  rightIndex: number;
  fields: string[];
}

export interface EditPlanDiff {
  left: { planId: string; planVersion: number; expectedDurationMs: number; specSha256: string };
  right: { planId: string; planVersion: number; expectedDurationMs: number; specSha256: string };
  identicalContent: boolean;
  duration: { leftMs: number; rightMs: number; deltaMs: number };
  segments: {
    added: DiffSegmentRef[];
    removed: DiffSegmentRef[];
    changed: ChangedSegment[];
    reordered: boolean;
    unchanged: number;
  };
  styleChanged: boolean;
  deliveryChanged: boolean;
}

function ref(segment: CepSegment): DiffSegmentRef {
  return {
    index: segment.index,
    assetId: segment.assetId,
    srcInMs: segment.srcInMs,
    srcOutMs: segment.srcOutMs,
    role: segment.role,
    audioMode: segment.audioMode,
  };
}

function identityKey(segment: CepSegment): string {
  return `${segment.assetId}|${segment.srcInMs}`;
}

function changedFields(left: CepSegment, right: CepSegment): string[] {
  const fields: string[] = [];
  if (left.srcOutMs !== right.srcOutMs) fields.push("srcOutMs");
  if (left.role !== right.role) fields.push("role");
  if (left.audioMode !== right.audioMode) fields.push("audioMode");
  return fields;
}

export function diffSegmentLists(
  left: CepSegment[],
  right: CepSegment[]
): EditPlanDiff["segments"] {
  // 1) 先按 identity（assetId + srcInMs）对齐：同一条素材的同一个入点视为「同一个片段的位置」。
  const buckets = new Map<string, number[]>();
  left.forEach((segment, index) => {
    const key = identityKey(segment);
    const list = buckets.get(key) ?? [];
    list.push(index);
    buckets.set(key, list);
  });

  const usedLeft = new Set<number>();
  const pairs: Array<{ leftIndex: number; rightIndex: number }> = [];
  right.forEach((segment, rightIndex) => {
    const candidates = buckets.get(identityKey(segment)) ?? [];
    const leftIndex = candidates.find((candidate) => !usedLeft.has(candidate));
    if (leftIndex === undefined) return;
    usedLeft.add(leftIndex);
    pairs.push({ leftIndex, rightIndex });
  });

  const rightMatched = new Set(pairs.map((pair) => pair.rightIndex));
  const added = right.filter((_, index) => !rightMatched.has(index)).map(ref);
  const removed = left.filter((_, index) => !usedLeft.has(index)).map(ref);

  const changed: ChangedSegment[] = [];
  let unchanged = 0;
  for (const pair of pairs) {
    const fields = changedFields(left[pair.leftIndex], right[pair.rightIndex]);
    if (fields.length === 0) {
      unchanged += 1;
      continue;
    }
    changed.push({ leftIndex: pair.leftIndex, rightIndex: pair.rightIndex, fields });
  }

  // 2) 顺序：只剩「被保留的片段」之间的相对顺序判断，删段不该被误报成重排。
  const orderedPairs = [...pairs].sort((a, b) => a.leftIndex - b.leftIndex);
  const reordered = orderedPairs.some((pair, index) => index > 0 && pair.rightIndex < orderedPairs[index - 1].rightIndex);

  return { added, removed, changed, reordered, unchanged };
}

function sameSpecField(left: CepSpec, right: CepSpec, pick: (spec: CepSpec) => unknown): boolean {
  return JSON.stringify(pick(left)) === JSON.stringify(pick(right));
}

export function diffSpecs(leftSpec: CepSpec, rightSpec: CepSpec): Omit<EditPlanDiff, "left" | "right"> {
  const segments = diffSegmentLists(leftSpec.segments, rightSpec.segments);
  const leftMs = leftSpec.segments.reduce((sum, segment) => sum + (segment.srcOutMs - segment.srcInMs), 0);
  const rightMs = rightSpec.segments.reduce((sum, segment) => sum + (segment.srcOutMs - segment.srcInMs), 0);
  return {
    identicalContent: JSON.stringify(leftSpec) === JSON.stringify(rightSpec),
    duration: { leftMs, rightMs, deltaMs: rightMs - leftMs },
    segments,
    styleChanged: !sameSpecField(leftSpec, rightSpec, (spec) => spec.style),
    deliveryChanged: !sameSpecField(leftSpec, rightSpec, (spec) => spec.delivery),
  };
}
