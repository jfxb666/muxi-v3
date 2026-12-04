/**
 * 「这次交付到底用的哪一版 CEP」——把它写成一行可核对的证据（SPEC-10 §25.110）。
 *
 * `delivery_jobs.spec_sha256` 从第一天就在 DTO 里，界面从未展示。可它是唯一能
 * 把「成片」与「某一版编辑计划」钉死的东西：版本号会重排（同项目 plan_version
 * 连续），标题会改，只有指纹不会变。
 *
 * 三个字段各有分工，混在一起看会误判：
 * - `planVersion` 是人读的坐标，只在这条方案内可比；
 * - `planId` 是唯一身份，跨方案不改；
 * - `specSha256` 是内容，同一版本重排片段会变、改标题不会变。
 */

const SHA_PATTERN = /^[0-9a-f]{64}$/;
const SHORT_SHA_CHARS = 12;

export interface ProvenanceJobLike {
  editPlanId: string;
  planVersion: number | null;
  planIsHead: boolean | null;
  specSha256: string;
}

export interface ProvenancePlanLike {
  planVersion: number;
  specSha256: string;
}

export type ProvenanceState = "match" | "mismatch" | "unknown";

export function shortSha(sha: string | null | undefined): string | null {
  if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) return null;
  return sha.slice(0, SHORT_SHA_CHARS);
}

export function shortPlanId(planId: string | null | undefined): string | null {
  if (typeof planId !== "string" || !planId.startsWith("plan_")) return null;
  return `${planId.slice(0, 12)}…`;
}

/**
 * 交付与计划是否为同一份内容。
 *
 * 只有两边都拿到合法指纹才敢说「不同」：缺一边是 `unknown`，不是 `mismatch`——
 * 把「没读到」显示成「不一致」会让人去排查一个不存在的问题。
 */
export function provenanceState(
  job: ProvenanceJobLike | null | undefined,
  plan: ProvenancePlanLike | null | undefined,
): ProvenanceState {
  if (!job || !plan) return "unknown";
  if (!SHA_PATTERN.test(job.specSha256) || !SHA_PATTERN.test(plan.specSha256)) return "unknown";
  return job.specSha256 === plan.specSha256 ? "match" : "mismatch";
}

/**
 * 一行证据：`v3 · plan_a1b2c3d4… · 指纹 e5f6a7b8c9d0`。
 *
 * 版本优先取自任务自身（`planVersion`），计划行缺失时写「版本未知」；链头标记
 * 只在确定时出现，`null`（没读到）不写——沉默比猜更安全。
 */
export function provenanceLine(
  job: ProvenanceJobLike | null | undefined,
  plan?: ProvenancePlanLike | null,
): string | null {
  if (!job) return null;
  const parts: string[] = [];
  const version = job.planVersion ?? plan?.planVersion ?? null;
  if (version === null) {
    parts.push("版本未知");
  } else if (job.planIsHead === true) {
    parts.push(`v${version}（链头）`);
  } else if (job.planIsHead === false) {
    parts.push(`v${version}（历史）`);
  } else {
    parts.push(`v${version}`);
  }
  const planLabel = shortPlanId(job.editPlanId);
  if (planLabel) parts.push(planLabel);
  const sha = shortSha(job.specSha256);
  if (sha) parts.push(`指纹 ${sha}`);
  return parts.join(" · ");
}

/** 不一致时给一句能解释原因的话；一致与未知返回 null。 */
export function provenanceWarning(
  job: ProvenanceJobLike | null | undefined,
  plan: ProvenancePlanLike | null | undefined,
): string | null {
  if (provenanceState(job, plan) !== "mismatch") return null;
  return "这条交付用的不是当前选中版本的内容：任务是按旧版本跑的，或选中计划已改过。";
}
