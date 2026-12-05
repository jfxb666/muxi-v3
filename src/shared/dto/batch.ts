/**
 * 批次域的行与结构。
 *
 * 这些形状原本散在 `batch-service.ts`（`getBatchById` 的匿名对象字面量）、
 * `budget-service.ts`（`BudgetStatus`）、`variant-validator.ts`（`VariantValidation`）里，
 * 界面侧只写 `Promise<unknown>`。放到 shared 之后，界面与主进程读同一份定义。
 */

export type BudgetSeverity = "unset" | "ok" | "at_limit" | "over" | "unknown";

/** `muxi:batches:create|updateBudget|list` 里每行带的预算状态（`budget-service.evaluateBudget` 的产物）。 */
export interface BudgetStatusRow {
  scope: "project_ai_spend";
  batchId: string;
  budgetUsd: number | null;
  spentUsd: number | null;
  spentIsLowerBound: boolean;
  remainingUsd: number | null;
  pricedRuns: number;
  unpricedRuns: number;
  completedRuns: number;
  allowed: boolean;
  verified: boolean;
  severity: BudgetSeverity;
  reason: string;
  note: string;
}

/** `batches` 表的一行（列名保持下划线，与 SQL 一致）。 */
export interface BatchRow {
  id: string;
  project_id: string;
  name: string;
  target_count: number;
  min_count: number;
  max_count: number;
  duration_min_sec: number;
  duration_max_sec: number;
  duration_tolerance_sec: number;
  quality_threshold: string;
  dedupe_threshold: number;
  max_hook_reuse: number;
  max_ending_reuse: number;
  strategy: string;
  status: string;
  estimated_capacity_min: number | null;
  estimated_capacity_max: number | null;
  estimated_reason: string | null;
  platform: string;
  aspect_ratio: string;
  render_preset: string;
  api_budget_usd: number | null;
  created_at: string;
  updated_at: string;
}

/** 列表与创建返回的是「批次行 + 预算状态」：界面要同时显示名额与花费。 */
export interface BatchWithBudgetRow extends BatchRow {
  budget: BudgetStatusRow;
}

/** `muxi:batches:estimate` —— 产能估算，`assumptions` 说明为什么是这个数。 */
export interface BatchEstimateRow {
  candidateCount: number;
  evidenceEligibleCount: number;
  excludedNoEvidence: number;
  usableCount: number;
  minCapacity: number;
  maxCapacity: number;
  assumptions: string[];
  isFirstEstimate: boolean;
}

/** 校验时每个片段的快照：既给时长，也给「素材是否还在、证据够不够」的判断依据。 */
export interface ValidatedSegmentRow {
  candidateId: string;
  assetId: string;
  assetPath: string;
  startMs: number;
  endMs: number;
  orderIndex: number;
  role: string;
  evidenceStatus: string;
  reviewStatus: string;
}

/** `muxi:batches:validate` —— 校验结论。`ok: false` 时 `errors` 非空。 */
export interface VariantValidationRow {
  ok: boolean;
  errors: string[];
  warnings: string[];
  totalDurationMs: number;
  segmentCount: number;
  segments: ValidatedSegmentRow[];
}

/** `muxi:batches:similarities` —— 两两相似度，`reasons` 说明像在哪里。 */
export interface VariantSimilarityRow {
  aId: string;
  bId: string;
  score: number;
  reasons: string[];
}

/** `muxi:batches:assignTemplates|assignOutros` 的分配结果。 */
export interface TemplateAssignmentRow {
  variantCount: number;
  selectedTemplateCount: number;
  strategy: string;
}

/** `variant_template_assignments` 的一行 + `variant_title`（打包页按方案分组显示）。 */
export interface VariantTemplateAssignmentRow {
  id: string;
  variant_id: string;
  template_id: string;
  assignment_strategy: string;
  assignment_order: number;
  template_version: number;
  snapshot_json: string;
  created_at: string;
  variant_title: string;
}

/** `variant_outro_assignments` 的一行 + `variant_title`。 */
export interface VariantOutroAssignmentRow {
  id: string;
  variant_id: string;
  outro_id: string;
  assignment_strategy: string;
  outro_version: number;
  snapshot_json: string;
  created_at: string;
  variant_title: string;
}

/** `muxi:batches:packagingAssignments` —— 两条分配表一起返回。 */
export interface BatchPackagingAssignmentsRow {
  templates: VariantTemplateAssignmentRow[];
  outros: VariantOutroAssignmentRow[];
}
