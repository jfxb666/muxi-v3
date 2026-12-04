/**
 * 段级微调：把某一段的**出点**前后挪一点。
 *
 * 段级编辑器目前只能整条保存，于是「第 2 段多留 0.8 秒」这种改动要人肉算出新的
 * 出点再改数字——而区间是毫秒，算错一位就是 8 秒。挪一个固定步长，比让人算更安全。
 *
 * 边界与服务端保持一致：`MIN_SEGMENT_MS` / `MAX_SEGMENT_MS` 直接照抄
 * `src/main/edit-plan/schemas.ts` 的常量语义（段长必须在 [500, 480000] ms），
 * 否则界面会允许用户做出必然被 L2 拒掉的草稿。
 */

export const MIN_SEGMENT_MS = 500;
export const MAX_SEGMENT_MS = 480_000;

export interface NudgeInput {
  srcInMs: number;
  srcOutMs: number;
}

export type NudgeReason = "ok" | "min_duration" | "max_duration" | "out_of_range" | "no_change";

export interface NudgeResult<T extends NudgeInput> {
  segments: T[];
  /** 实际生效的偏移；被夹取时与请求值不同，界面据此告诉用户「已到上限」。 */
  applied: number;
  reason: NudgeReason;
}

function clampDuration(durationMs: number): number {
  return Math.min(MAX_SEGMENT_MS, Math.max(MIN_SEGMENT_MS, durationMs));
}

export function nudgeOutPoint<T extends NudgeInput>(
  segments: T[],
  index: number,
  deltaMs: number,
): NudgeResult<T> {
  const current = segments[index];
  if (!current) return { segments, applied: 0, reason: "out_of_range" };

  const before = current.srcOutMs - current.srcInMs;
  const target = clampDuration(before + deltaMs);
  const applied = target - before;
  if (applied === 0) {
    // 夹在 500ms 或 480s 上：往哪边挪不动，就报哪边的下限/上限。
    return { segments, applied: 0, reason: deltaMs < 0 ? "min_duration" : "max_duration" };
  }

  const next = segments.map((segment, position) =>
    position === index ? { ...segment, srcOutMs: current.srcInMs + target } : segment,
  );
  return { segments: next, applied, reason: "ok" };
}

export function segmentDuration(segment: NudgeInput): number {
  return Math.max(0, segment.srcOutMs - segment.srcInMs);
}

export function totalDuration(segments: NudgeInput[]): number {
  return segments.reduce((sum, segment) => sum + segmentDuration(segment), 0);
}

/**
 * 把某一段的出点往后挪，会不会把它和下一段的「首尾相接」拆掉。
 *
 * 服务端按「同素材且 `prev.srcOutMs === cur.srcInMs`」推导 continuity，所以这里用同一条
 * 规则预演：拆掉了就要在界面上说一声，否则用户以为还是连贯的，交付时才发现多了一处硬切。
 */
export function breaksJoin(segments: NudgeInput[], index: number): boolean {
  const current = segments[index];
  const next = segments[index + 1];
  if (!current || !next) return false;
  return next.srcInMs === current.srcOutMs;
}
