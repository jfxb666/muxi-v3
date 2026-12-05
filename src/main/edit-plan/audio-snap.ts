import type { CepSegment, CepSpec } from "./schemas";

/**
 * 音频落点吸附（旧版 `audio-snap` 阶段的等价物，SPEC §26.7）。
 *
 * 旧版在写草稿之前会把切点挪到最近的静音区间里：差 100ms 的切点听起来是"切早了"，
 * 挪进静音里就听不出来。新版此前直接用方案里的原始时间码，等于把这步丢了。
 *
 * 这里刻意做成**纯函数**：给一份 spec 和每个素材的静音区间，返回建议的 spec 与
 * 每条改动。要不要采纳由调用方决定——吸附会改时长，时长一变就可能撞批次预算，
 * 所以它不能悄悄发生。
 */

export interface SilenceRange {
  startMs: number;
  endMs: number;
}

export interface SnapChange {
  segmentIndex: number;
  edge: "in" | "out";
  fromMs: number;
  toMs: number;
  deltaMs: number;
  /** 吸附到哪个静音区间（供界面显示「往前 80ms，落在 12.4–12.9s 的静音里」）。 */
  silence: SilenceRange;
}

export interface SnapResult {
  spec: CepSpec;
  changes: SnapChange[];
  /** 想挪但挪不了的原因（会改到别的素材、没有静音、超出容差）。 */
  skipped: Array<{ segmentIndex: number; edge: "in" | "out"; reason: string }>;
}

export interface SnapOptions {
  /** 切点最多能挪多远；超过就不动，避免把剪辑意图改掉。 */
  toleranceMs?: number;
  /** 吸附后单段的最短时长（与 CEP 的 MIN_SEGMENT_MS 对齐）。 */
  minSegmentMs?: number;
}

const DEFAULT_TOLERANCE_MS = 300;
const DEFAULT_MIN_SEGMENT_MS = 500;

function nearestSilence(ranges: readonly SilenceRange[], atMs: number, toleranceMs: number): SilenceRange | null {
  let best: SilenceRange | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const range of ranges) {
    // 已经在静音里就不动：硬切点落在静音中段时，挪反而引入新的偏移。
    if (atMs > range.startMs && atMs < range.endMs) return null;
    const distance = atMs <= range.startMs ? range.startMs - atMs : atMs - range.endMs;
    if (distance > toleranceMs || distance >= bestDistance) continue;
    best = range;
    bestDistance = distance;
  }
  return best;
}

function snappedTarget(range: SilenceRange, atMs: number): number {
  // 落在静音区间内部（留 5ms 余量），而不是贴边：贴边容易被容器精度吃掉。
  const margin = Math.min(5, Math.max(0, Math.floor((range.endMs - range.startMs) / 4)));
  return atMs <= range.startMs ? range.startMs + margin : range.endMs - margin;
}

/**
 * 把每一段的入点/出点吸到同一素材最近的静音区间里。
 *
 * 只动同一段自己的边界，不跨段协调：跨段协调会把两条素材的边界绑在一起，
 * 结果是一处不可吸附就整段不动，等于什么都没做。
 */
export function snapSpecToSilence(
  spec: CepSpec,
  silencesByAsset: Record<string, readonly SilenceRange[]>,
  options: SnapOptions = {}
): SnapResult {
  const toleranceMs = options.toleranceMs ?? DEFAULT_TOLERANCE_MS;
  const minSegmentMs = options.minSegmentMs ?? DEFAULT_MIN_SEGMENT_MS;
  const changes: SnapChange[] = [];
  const skipped: SnapResult["skipped"] = [];

  const segments: CepSegment[] = spec.segments.map((segment, index) => {
    const ranges = silencesByAsset[segment.assetId];
    if (!ranges || ranges.length === 0) {
      skipped.push({ segmentIndex: index, edge: "in", reason: "该素材没有静音区间数据" });
      return segment;
    }
    let srcInMs = segment.srcInMs;
    let srcOutMs = segment.srcOutMs;

    const inSilence = nearestSilence(ranges, segment.srcInMs, toleranceMs);
    if (inSilence) {
      const target = snappedTarget(inSilence, segment.srcInMs);
      if (srcOutMs - target >= minSegmentMs) {
        changes.push({
          segmentIndex: index,
          edge: "in",
          fromMs: srcInMs,
          toMs: target,
          deltaMs: target - srcInMs,
          silence: inSilence,
        });
        srcInMs = target;
      } else {
        skipped.push({ segmentIndex: index, edge: "in", reason: "吸附后该段会短于最短时长" });
      }
    }

    const outSilence = nearestSilence(ranges, segment.srcOutMs, toleranceMs);
    if (outSilence) {
      const target = snappedTarget(outSilence, segment.srcOutMs);
      if (target - srcInMs >= minSegmentMs) {
        changes.push({
          segmentIndex: index,
          edge: "out",
          fromMs: srcOutMs,
          toMs: target,
          deltaMs: target - srcOutMs,
          silence: outSilence,
        });
        srcOutMs = target;
      } else {
        skipped.push({ segmentIndex: index, edge: "out", reason: "吸附后该段会短于最短时长" });
      }
    }

    if (srcInMs === segment.srcInMs && srcOutMs === segment.srcOutMs) return segment;
    return { ...segment, srcInMs, srcOutMs };
  });

  return { spec: { ...spec, segments }, changes, skipped };
}
