import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "./asset-service";
import { touchProject } from "./project-service";

export interface CreateBatchInput {
  projectId: string;
  name?: string;
  targetCount: number;
  minCount: number;
  maxCount: number;
  durationMinSec: number;
  durationMaxSec: number;
  qualityThreshold: string;
  dedupeThreshold: number;
  strategy: string;
}

export function createBatch(input: CreateBatchInput) {
  const db = getDatabase();
  if (input.minCount > input.targetCount) throw new Error("minCount 不能大于 targetCount");
  if (input.targetCount > input.maxCount) throw new Error("targetCount 不能大于 maxCount");
  if (input.durationMinSec >= input.durationMaxSec) throw new Error("时长下限必须小于上限");
  if (input.dedupeThreshold < 0 || input.dedupeThreshold > 1) throw new Error("去重阈值必须在 0-1 之间");

  const id = randomUUID();
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, strategy, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planning')`
  ).run(
    id, input.projectId, input.name?.trim() || "", input.targetCount, input.minCount, input.maxCount,
    input.durationMinSec, input.durationMaxSec, input.qualityThreshold, input.dedupeThreshold, input.strategy
  );
  touchProject(input.projectId);
  return getBatchById(id);
}

export function getBatchById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM batches WHERE id = ?").get(id) as
    | {
        id: string; project_id: string; name: string; target_count: number; min_count: number; max_count: number;
        duration_min_sec: number; duration_max_sec: number; quality_threshold: string; dedupe_threshold: number;
        strategy: string; status: string; estimated_capacity_min: number | null; estimated_capacity_max: number | null;
        estimated_reason: string | null; created_at: string; updated_at: string;
      }
    | undefined;
}

export function listBatches(projectId: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM batches WHERE project_id = ? ORDER BY created_at DESC").all(projectId) as unknown as ReturnType<typeof getBatchById>[];
}

export function estimateCapacity(projectId: string, durationMinSec: number, durationMaxSec: number) {
  const db = getDatabase();
  const approvedCandidates = db.prepare(
    "SELECT id, start_ms, end_ms FROM candidates WHERE project_id = ? AND review_status = 'approved'"
  ).all(projectId) as Array<{ id: string; start_ms: number; end_ms: number }>;

  const inRange = approvedCandidates.filter((c) => {
    const durSec = (c.end_ms - c.start_ms) / 1000;
    return durSec >= durationMinSec * 0.8 && durSec <= durationMaxSec * 1.5;
  });

  const assumptions: string[] = [];
  if (approvedCandidates.length === 0) {
    assumptions.push("暂无已审核通过的高光候选，请先在高光审核中通过至少 1 条");
  }
  const usableCount = inRange.length;
  if (approvedCandidates.length > 0 && usableCount === 0) {
    assumptions.push(`有 ${approvedCandidates.length} 条候选但均不满足时长范围 ${durationMinSec}-${durationMaxSec}s`);
  }

  const minCapacity = Math.max(0, Math.floor(usableCount * 0.5));
  const maxCapacity = usableCount;

  return {
    candidateCount: approvedCandidates.length,
    usableCount,
    minCapacity,
    maxCapacity,
    assumptions,
    isFirstEstimate: true,
  };
}

const STRATEGY_OPENERS: Record<string, (index: number) => string> = {
  "强钩子开场": (i) => `第 ${i + 1} 条：先呈现冲突/惊讶瞬间，再补前因`,
  "悬念递进": (i) => `第 ${i + 1} 条：逐层揭示线索，结尾留悬念`,
  "反转揭示": (i) => `第 ${i + 1} 条：先建立预期，再展示反转证据`,
  "情绪爆发": (i) => `第 ${i + 1} 条：围绕情绪峰值构建完整弧线`,
  "关键台词": (i) => `第 ${i + 1} 条：以高信息密度台词做结构锚点`,
  "结果先行": (i) => `第 ${i + 1} 条：先展示结果，再回溯过程`,
};

export interface GeneratePlanResult {
  ok: boolean;
  errorSummary?: string;
  variantCount?: number;
  dedupeMerged?: number;
}

export function generateBatchPlan(batchId: string): GeneratePlanResult {
  const db = getDatabase();
  const batch = getBatchById(batchId);
  if (!batch) return { ok: false, errorSummary: "批次不存在" };

  const approvedCandidates = db.prepare(
    "SELECT * FROM candidates WHERE project_id = ? AND review_status = 'approved' ORDER BY start_ms ASC"
  ).all(batch.project_id) as Array<{
    id: string; asset_id: string; start_ms: number; end_ms: number; reason: string; confidence: string;
  }>;

  if (approvedCandidates.length === 0) {
    return { ok: false, errorSummary: "没有已审核通过的高光候选，无法生成方案" };
  }

  const usable = approvedCandidates.filter((c) => {
    const durSec = (c.end_ms - c.start_ms) / 1000;
    return durSec >= batch.duration_min_sec * 0.8 && durSec <= batch.duration_max_sec * 1.5;
  });
  if (usable.length === 0) {
    return { ok: false, errorSummary: `候选片段均不满足时长范围 ${batch.duration_min_sec}-${batch.duration_max_sec}s` };
  }

  db.prepare("DELETE FROM variants WHERE batch_id = ?").run(batchId);

  const strategyNames = Object.keys(STRATEGY_OPENERS);
  const targetCount = Math.min(batch.target_count, usable.length);
  const actualCount = Math.max(batch.min_count, Math.min(targetCount, usable.length));
  const usedCandidates = new Set<string>();
  let variantCount = 0;

  for (let i = 0; i < actualCount; i++) {
    const strategyName = batch.strategy === "auto" ? strategyNames[i % strategyNames.length] : batch.strategy;
    const candidate = usable[i % usable.length];

    const variantId = randomUUID();
    db.prepare(
      "INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status) VALUES (?, ?, ?, ?, ?, ?, 'ready')"
    ).run(
      variantId,
      batchId,
      strategyName,
      `${batch.name || "批次"}#${i + 1}`,
      STRATEGY_OPENERS[strategyName]?.(i) || strategyName,
      `基于候选片段 ${candidate.start_ms}-${candidate.end_ms}ms 构建`
    );

    db.prepare(
      "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role) VALUES (?, ?, ?, 0, ?)"
    ).run(randomUUID(), variantId, candidate.id, "body");
    usedCandidates.add(candidate.id);
    variantCount++;
  }

  db.prepare(
    "UPDATE batches SET status = 'ready_to_render', estimated_capacity_min = ?, estimated_capacity_max = ?, estimated_reason = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(
    Math.max(0, Math.floor(usable.length * 0.5)),
    usable.length,
    `可用候选 ${usable.length} 条；已生成 ${variantCount} 条方案`,
    batchId
  );

  return { ok: true, variantCount, dedupeMerged: 0 };
}

export function listVariants(batchId: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM variants WHERE batch_id = ? ORDER BY created_at ASC").all(batchId) as unknown as Array<{
    id: string; batch_id: string; strategy_type: string; title: string; hook: string; synopsis: string;
    status: string; plan_status: string; created_at: string; updated_at: string;
  }>;
}

export function listVariantSegments(variantId: string) {
  const db = getDatabase();
  return db.prepare(
    "SELECT vs.*, c.start_ms, c.end_ms, c.asset_id, c.reason FROM variant_segments vs JOIN candidates c ON c.id = vs.candidate_id WHERE vs.variant_id = ? ORDER BY vs.order_index ASC"
  ).all(variantId) as unknown as Array<{
    id: string; variant_id: string; candidate_id: string; order_index: number; role: string;
    start_ms: number; end_ms: number; asset_id: string; reason: string;
  }>;
}
