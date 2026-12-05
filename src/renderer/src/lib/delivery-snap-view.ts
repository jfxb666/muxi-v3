import type { SnapEditPlanResultDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 吸附建议（SPEC §26.7）的界面措辞。
 *
 * 三件事必须说清楚：可挪几处、最多挪多少、有几处**不挪**以及为什么。
 * 只说「有 3 处可优化」会让人以为剩下的都没问题，其实有的是「会短于 0.5s」。
 */

export interface SnapSummaryOptions {
  /** 吸附前的预期时长；用来在文案里比对「变长还是变短」。 */
  previousDurationMs?: number | null;
}

export function snapSummary(result: SnapEditPlanResultDto, options: SnapSummaryOptions = {}): string {
  const probed = result.probedAssets === 1 ? "1 个素材" : `${result.probedAssets} 个素材`;

  if (result.changes.length === 0 && result.skipped.length === 0) {
    return `探测了 ${probed}，没有能吸附的切点（切点要么已在静音里，要么离静音太远）`;
  }

  if (result.changes.length === 0) {
    return `探测了 ${probed}，${result.skipped.length} 处想吸但没吸：${skipReasonLine(result)}`;
  }

  const largest = result.changes.reduce((max, change) => Math.max(max, Math.abs(change.deltaMs)), 0);
  const parts = [`探测了 ${probed}，可把 ${result.changes.length} 处切点挪进静音（最大 ${largest}ms）`];
  if (options.previousDurationMs != null) {
    const delta = result.expectedDurationMs - options.previousDurationMs;
    parts.push(delta === 0 ? "吸附后总时长不变" : `吸附后总时长${delta > 0 ? "变长" : "变短"} ${Math.abs(delta)}ms`);
  }
  if (result.skipped.length > 0) {
    parts.push(`${result.skipped.length} 处不吸：${skipReasonLine(result)}`);
  }
  return `${parts.join("；")}。仅建议，未改动计划`;
}

function skipReasonLine(result: SnapEditPlanResultDto): string {
  const counts = new Map<string, number>();
  for (const entry of result.skipped) {
    const reason = shorten(entry.reason);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => `${reason} ${count} 处`).join("、");
}

function shorten(reason: string): string {
  if (reason.includes("min") || reason.includes("短")) return "会短于下限";
  if (reason.includes("tolerance") || reason.includes("远")) return "离静音太远";
  return reason;
}
