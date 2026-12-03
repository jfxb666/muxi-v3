/**
 * SPEC-10 §9：三层时间语义与整数换算。
 *
 * - 源时间（source ms）：素材内的绝对毫秒，半开区间 [srcInMs, srcOutMs)；
 * - 时间线时间（timeline ms）：按 segments 顺序累加得到的派生值，**永不落库为真值**；
 * - 帧/微秒：交付时的媒体单位。所有换算都用整数有理数，禁止浮点累积。
 */

import { DeliveryError } from "./errors";

export interface RationalFps {
  fpsNum: number;
  fpsDen: number;
}

/** AAC-LC 1024 samples @ 48000Hz 的帧长（毫秒），音频边界的理论对齐误差。 */
export const AAC_FRAME_MS = (1024 * 1000) / 48000;

/** 白名单帧率：只允许这 7 种，避免 1000/30 这类无法整数表达的值。 */
export const SUPPORTED_FPS: readonly RationalFps[] = [
  { fpsNum: 24, fpsDen: 1 },
  { fpsNum: 25, fpsDen: 1 },
  { fpsNum: 30000, fpsDen: 1001 },
  { fpsNum: 30, fpsDen: 1 },
  { fpsNum: 50, fpsDen: 1 },
  { fpsNum: 60000, fpsDen: 1001 },
  { fpsNum: 60, fpsDen: 1 },
];

export function isSupportedFps(rate: RationalFps): boolean {
  return SUPPORTED_FPS.some((item) => item.fpsNum === rate.fpsNum && item.fpsDen === rate.fpsDen);
}

/** 毫秒 → 帧数（四舍五入到最近帧）：(ms*num + 500*den) div (1000*den)。 */
export function framesForMs(ms: number, rate: RationalFps): number {
  const numerator = ms * rate.fpsNum + 500 * rate.fpsDen;
  const denominator = 1000 * rate.fpsDen;
  return Math.floor(numerator / denominator);
}

/** 一帧的微秒数（向上取整）：剪映 / 容器时间戳用整型 µs。 */
export function frameUs(rate: RationalFps): number {
  return Math.ceil((1_000_000 * rate.fpsDen) / rate.fpsNum);
}

/** 一帧的毫秒数（向上取整）：29.97fps → 34ms，这是逐边界容差的下限。 */
export function frameMs(rate: RationalFps): number {
  return Math.ceil((1000 * rate.fpsDen) / rate.fpsNum);
}

/**
 * 整片时长容差：SPEC-10 §9.7。
 * `max(frameMs, aacMs) + 2 + n*frameMs`——n 是"允许丢几帧"。
 * n=1 → 70ms（29.97fps），n=3 → 138ms，n=30 → 1056ms。
 * 逐边界错位只用 1 帧判 warn，整片超 tolerance 才判 error。
 */
export function toleranceMs(rate: RationalFps, droppedFrames: number): number {
  return Math.ceil(Math.max(frameMs(rate), AAC_FRAME_MS)) + 2 + droppedFrames * frameMs(rate);
}

export interface TimelineSegmentLike {
  srcInMs: number;
  srcOutMs: number;
  speed?: number;
}

export interface DerivedSegment {
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
}

/**
 * 派生时间线：不读取任何持久化的 startMs，只按数组顺序累加。
 * 这保证"同一份 CEP 在任何机器上派生出同一条时间线"（I2 的前提）。
 */
export function deriveTimeline(segments: readonly TimelineSegmentLike[]): DerivedSegment[] {
  let cursor = 0;
  return segments.map((segment, index) => {
    const speed = segment.speed ?? 1;
    const sourceDuration = segment.srcOutMs - segment.srcInMs;
    if (sourceDuration <= 0) {
      // 这里必须抛 DeliveryError：直接冒到 IPC 会被包成 internal_error，
      // 而它其实是调用方可修复的 spec 问题（§7.9 要求落 rejected + validation_json）。
      throw new DeliveryError("spec_invalid", `片段 ${index} 的区间非法：${segment.srcInMs}..${segment.srcOutMs}`, {
        segmentIndex: index,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
      });
    }
    if (speed <= 0) throw new DeliveryError("spec_invalid", `片段 ${index} 的 speed 非法：${speed}`, { segmentIndex: index, speed });
    const durationMs = Math.round(sourceDuration / speed);
    const startMs = cursor;
    cursor += durationMs;
    return { index, startMs, endMs: cursor, durationMs };
  });
}

export interface PlanDurationInput {
  segments: readonly TimelineSegmentLike[];
  outro?: { durationMs: number } | null;
}

/** expectedDurationMs 的真值：Σ段时长 + 片尾时长（片尾不占 segments）。 */
export function deriveExpectedDurationMs(input: PlanDurationInput): number {
  const segments = deriveTimeline(input.segments);
  const segmentTotal = segments.reduce((total, item) => total + item.durationMs, 0);
  return segmentTotal + (input.outro ? input.outro.durationMs : 0);
}

export function deriveTotalMs(input: PlanDurationInput): number {
  return deriveExpectedDurationMs(input);
}
