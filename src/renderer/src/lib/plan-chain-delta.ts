import type { EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";
import { formatSeconds } from "./plan-window";

/**
 * 链内「这一版改了什么」的一行摘要（SPEC-10 §25.100）。
 *
 * 列表是平铺的：v1 / v2 / v3 各占一行，`isHead` 只回答「哪个是当前版本」，
 * 不回答「当前版本比上一版改了什么」。要回答这个问题有两种做法：
 *
 * 1. 让每个人点进「对比上一版」——多一次 IPC、多一次点击，看到的还是同一张表；
 * 2. 在列表里直接给一行摘要。
 *
 * 这里选 2，但只用**能在列表数据里可靠拿到**的事实：`specSha256` 与片段结构。
 * 不做逐字段 diff——列表里没有足够的信息把差异说准，说了就是编。
 */

export interface SpecShape {
  segmentCount: number | null;
  totalMs: number | null;
  durationText: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 只从列表已有的 spec 里取三件可核对的事实：段数、总时长、时长文本。 */
export function specShape(spec: Record<string, unknown>): SpecShape {
  const segments = isRecord(spec) && Array.isArray(spec.segments) ? spec.segments : null;
  if (!segments) return { segmentCount: null, totalMs: null, durationText: null };

  let totalMs = 0;
  let allTimed = true;
  for (const segment of segments) {
    if (!isRecord(segment)) {
      allTimed = false;
      continue;
    }
    const start = segment.srcInMs;
    const end = segment.srcOutMs;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) {
      allTimed = false;
      continue;
    }
    totalMs += Math.max(0, end - start);
  }

  return {
    segmentCount: segments.length,
    totalMs: allTimed ? totalMs : null,
    durationText: allTimed ? formatSeconds(totalMs) : null,
  };
}

/**
 * 一行摘要。**先看 sha**：相同 sha 说明正文一个字节没变，此时再说「片段数没变」
 * 是废话；不同 sha 才继续比较形状。
 */
export function describePlanDelta(
  previous: EditPlanViewDto | null,
  current: EditPlanViewDto,
): string {
  if (!previous) return "首版";
  if (previous.specSha256 === current.specSha256) return "与上一版完全相同";

  const before = specShape(previous.spec);
  const after = specShape(current.spec);
  const parts: string[] = [];

  if (before.segmentCount !== null && after.segmentCount !== null) {
    if (before.segmentCount !== after.segmentCount) {
      parts.push(`片段 ${before.segmentCount} → ${after.segmentCount}`);
    }
  }
  if (before.durationText && after.durationText && before.durationText !== after.durationText) {
    parts.push(`总时长 ${before.durationText} → ${after.durationText}`);
  }
  if (parts.length === 0) return "片段内容有调整";

  return parts.join(" · ");
}

/**
 * 给整页算出「每个链头相对它上一版」的摘要。
 *
 * 分链的键：优先 `variantId`；没有方案时退到 `batchId`；两者都没有时这条计划自成一链
 * （拿别的计划当它的上一版是错的）。
 */
export function planChainDeltas(plans: EditPlanViewDto[]): Map<string, string> {
  const groups = new Map<string, EditPlanViewDto[]>();
  for (const plan of plans) {
    const key = plan.variantId
      ? `variant:${plan.variantId}`
      : plan.batchId
        ? `batch:${plan.batchId}`
        : `solo:${plan.id}`;
    const list = groups.get(key);
    if (list) list.push(plan);
    else groups.set(key, [plan]);
  }

  const deltas = new Map<string, string>();
  for (const list of groups.values()) {
    const ordered = [...list].sort((a, b) => a.planVersion - b.planVersion);
    ordered.forEach((plan, index) => {
      deltas.set(plan.id, describePlanDelta(index === 0 ? null : ordered[index - 1], plan));
    });
  }
  return deltas;
}
