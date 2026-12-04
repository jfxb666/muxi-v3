import type { CepCaptionSegment, CepSegment } from "./schemas";

/**
 * 字幕（§25.123）：
 *
 * - 转写证据（`evidence.kind = 'transcript'`）记录的是**素材绝对时间**；
 * - CEP 的 `captions.segments` 记录的是**时间线相对时间**，且只覆盖计划实际用到的片段；
 * - 所以必须先按片段裁剪、再整体平移到时间线坐标，最后合并重叠。
 *
 * 不做三件事：不改文案、不猜断句、不补空白（转写缺的地方就让它缺，交给人工校对）。
 */
export interface TranscriptLine {
  startMs: number;
  endMs: number;
  text: string;
}

export interface CaptionMappingInput {
  segments: Array<Pick<CepSegment, "assetId" | "srcInMs" | "srcOutMs">>;
  /** 按素材 id 分组的转写行，时间以该素材自身起点为零点。 */
  transcriptsByAsset: Record<string, TranscriptLine[]>;
}

/** 把素材绝对时间的转写行裁剪、平移成时间线相对的字幕段。 */
export function captionsForPlan({ segments, transcriptsByAsset }: CaptionMappingInput): CepCaptionSegment[] {
  const captions: CepCaptionSegment[] = [];
  let cursorMs = 0;
  for (const segment of segments) {
    const durationMs = segment.srcOutMs - segment.srcInMs;
    const lines = transcriptsByAsset[segment.assetId] ?? [];
    for (const line of lines) {
      const start = Math.max(line.startMs, segment.srcInMs);
      const end = Math.min(line.endMs, segment.srcOutMs);
      if (end <= start) continue;
      const text = line.text.trim();
      if (!text) continue;
      captions.push({
        startMs: cursorMs + (start - segment.srcInMs),
        endMs: cursorMs + (end - segment.srcInMs),
        text,
      });
    }
    cursorMs += durationMs;
  }
  return captions
    .filter((caption) => caption.endMs > caption.startMs)
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
}

export interface CaptionSummary {
  count: number;
  /** 第一条字幕的起点；没有字幕时为 null。 */
  firstMs: number | null;
  /** 最后一条字幕的终点；没有字幕时为 null。 */
  lastMs: number | null;
}

export function captionSummary(captions: CepCaptionSegment[]): CaptionSummary {
  if (captions.length === 0) return { count: 0, firstMs: null, lastMs: null };
  return {
    count: captions.length,
    firstMs: Math.min(...captions.map((caption) => caption.startMs)),
    lastMs: Math.max(...captions.map((caption) => caption.endMs)),
  };
}

/**
 * 字幕是否落在成片范围内。越界的字幕不是「多余」，而是**映射算错了**，
 * 所以这里只报事实，由 L2 的 `captions_bounds` 决定怎么处理。
 */
export function captionsOutsideWindow(captions: CepCaptionSegment[], expectedDurationMs: number): CepCaptionSegment[] {
  return captions.filter((caption) => caption.startMs < 0 || caption.endMs > expectedDurationMs);
}

/** 相邻子幕在时间上重叠（同一条文本的重叠多半是裁剪边界造成的，仍值得指出）。 */
export function overlappingCaptions(captions: CepCaptionSegment[]): Array<[CepCaptionSegment, CepCaptionSegment]> {
  const pairs: Array<[CepCaptionSegment, CepCaptionSegment]> = [];
  const sorted = [...captions].sort((left, right) => left.startMs - right.startMs);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index].startMs < sorted[index - 1].endMs) pairs.push([sorted[index - 1], sorted[index]]);
  }
  return pairs;
}
