/**
 * 队列头的一句话：项目现在能不能跑，卡在哪个环境项。
 *
 * 队列行回答「这一条为什么停」，但 12 条任务一起挂时，用户要的是「是不是同一个原因」。
 * 这里把失败件的错误码归到预检的检查 id 上，再和最近一次预检结论对齐：
 * - 环境确实坏了（blocked）→ 把环境原因摆出来，并说明队列里有多少失败与它同源；
 * - 环境没查过（unknown）→ 承认我们不知道，只指出「这些失败看着像环境问题」；
 * - 环境正常（ready）→ 明确说「失败不是当前环境造成的」，避免用户去修没坏的东西。
 * 一条规则：不把「没有证据」说成「没问题」。
 */

import type { DeliveryJobViewDto, EnvironmentHealthDto } from "../../../shared/schemas/delivery-ipc";
import { environmentCheckForCode } from "../../../shared/delivery-environment";
import { ageText } from "./delivery-health-view";

export type QueueHealthTone = "mint" | "warning" | "danger" | "neutral";

export interface QueueHealthLine {
  headline: string;
  detail: string;
  tone: QueueHealthTone;
}

/** 失败件里能归因到环境项的，按检查 id 分组计数。 */
export function environmentFailures(jobs: DeliveryJobViewDto[]): Array<{ check: string; label: string; count: number; codes: string[] }> {
  const groups = new Map<string, { count: number; codes: Set<string> }>();
  for (const job of jobs) {
    if (job.status !== "failed") continue;
    const code = job.error?.code;
    if (!code) continue;
    const ref = environmentCheckForCode(code);
    if (!ref) continue;
    const group = groups.get(ref.id) ?? { count: 0, codes: new Set<string>() };
    group.count += 1;
    group.codes.add(code);
    groups.set(ref.id, group);
  }
  return [...groups.entries()]
    .map(([check, group]) => ({
      check,
      label: environmentCheckForCode(group.codes.values().next().value ?? null)?.label ?? check,
      count: group.count,
      codes: [...group.codes],
    }))
    .sort((left, right) => right.count - left.count);
}

export function queueHealthLine(input: {
  health: EnvironmentHealthDto | null | undefined;
  jobs: DeliveryJobViewDto[];
}): QueueHealthLine | null {
  const { health, jobs } = input;
  const groups = environmentFailures(jobs);
  const envCount = groups.reduce((sum, group) => sum + group.count, 0);
  const primary = groups[0];

  if (!health || health.state === "unknown") {
    if (envCount === 0) return null;
    return {
      tone: "warning",
      headline: `环境未检查 · ${envCount} 个失败可能与环境有关`,
      detail: `${primary?.label ?? "环境"}相关的失败 ${envCount} 个（${primary?.codes.join(" / ")}），先跑一次预检再重试`,
    };
  }

  if (health.state === "blocked") {
    const first = health.fails[0];
    const sameSource = first ? groups.find((group) => group.check === first.id) : undefined;
    const tail = sameSource ? `队列里 ${sameSource.count} 个失败与它同源` : envCount > 0 ? `另有 ${envCount} 个失败像是环境问题` : "与队列里的失败没有直接对应";
    return {
      tone: "danger",
      headline: `环境有问题：${health.fails.length} 项`,
      detail: `${first?.message ?? "有检查未通过"}——${tail}`,
    };
  }

  const age = ageText(health.ageMinutes);
  if (health.state === "stale") {
    if (envCount === 0) {
      return { tone: "warning", headline: "环境结论已过期", detail: `${age ? `上次检查 ${age}` : "检查时间未知"}，重试前建议重新预检` };
    }
    return {
      tone: "warning",
      headline: `环境结论已过期 · ${envCount} 个失败与环境有关`,
      detail: `${age ? `上次检查 ${age}` : "检查时间未知"}，${primary?.label ?? "环境"}相关的失败 ${envCount} 个，先重新预检`,
    };
  }

  // ready
  if (envCount === 0) return null;
  return {
    tone: "warning",
    headline: `环境当前可用 · ${envCount} 个失败与环境无关`,
    detail: `当前环境检查通过——这些失败不是当前环境造成的，更像是当时的瞬时问题，可以直接重试`,
  };
}
