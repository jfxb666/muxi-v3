import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { validateVariant, type VariantValidation } from "./variant-validator";
import { isAutoRenderEligible } from "../ai/evidence-logic";

export interface PlanSegmentInput {
  candidateId: string;
  startMs: number;
  endMs: number;
  role?: string;
}

export interface PlanVersionRow {
  id: string;
  variant_id: string;
  version: number;
  segments: string;
  label: string;
  created_at: string;
}

function assertPlanInput(variantId: string, segments: PlanSegmentInput[]): void {
  const db = getDatabase();
  const variant = db.prepare(
    "SELECT v.id, b.project_id FROM variants v JOIN batches b ON b.id = v.batch_id WHERE v.id = ?"
  ).get(variantId) as { id: string; project_id: string } | undefined;
  if (!variant) throw new Error("方案不存在");
  if (segments.length === 0) throw new Error("方案至少需要 1 个片段");
  if (segments.length > 8) throw new Error("单个方案最多 8 个片段");

  for (const segment of segments) {
    const row = db.prepare(
      "SELECT c.project_id, c.review_status, c.evidence_status, c.start_ms, c.end_ms, a.duration_ms FROM candidates c JOIN assets a ON a.id = c.asset_id WHERE c.id = ?"
    ).get(segment.candidateId) as
      | {
        project_id: string;
        review_status: string;
        evidence_status: string;
        start_ms: number;
        end_ms: number;
        duration_ms: number | null;
      }
      | undefined;
    if (!row) throw new Error(`候选不存在: ${segment.candidateId}`);
    if (row.project_id !== variant.project_id) throw new Error("候选不属于该项目");
    if (row.review_status !== "approved") {
      throw new Error(
        `候选 ${segment.candidateId.slice(0, 8)} 尚未通过人工审核（${row.review_status}），不能进入方案`
      );
    }
    if (!isAutoRenderEligible(row.evidence_status)) {
      throw new Error(`候选 ${segment.candidateId.slice(0, 8)} 缺少可追溯证据，不能进入方案`);
    }
    if (segment.startMs < 0) throw new Error("片段起始时间不能为负");
    if (segment.endMs <= segment.startMs) throw new Error("片段结束时间必须大于起始时间");
    if (segment.startMs < row.start_ms || segment.endMs > row.end_ms) {
      throw new Error(`片段 ${segment.candidateId.slice(0, 8)} 超出候选时间范围`);
    }
    if (row.duration_ms !== null && segment.endMs > row.duration_ms) {
      throw new Error(`片段 ${segment.candidateId.slice(0, 8)} 超出素材时长`);
    }
  }
}

function writeSegments(variantId: string, segments: PlanSegmentInput[]): void {
  const db = getDatabase();
  db.prepare("DELETE FROM variant_segments WHERE variant_id = ?").run(variantId);
  const insert = db.prepare(
    "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  segments.forEach((segment, index) => {
    insert.run(randomUUID(), variantId, segment.candidateId, index, segment.role || "body", segment.startMs, segment.endMs);
  });
}

function snapshotVersion(variantId: string, segments: PlanSegmentInput[], label: string): PlanVersionRow {
  const db = getDatabase();
  const maxRow = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM variant_plan_versions WHERE variant_id = ?").get(variantId) as { v: number };
  const version = maxRow.v + 1;
  const id = randomUUID();
  db.prepare(
    "INSERT INTO variant_plan_versions (id, variant_id, version, segments, label) VALUES (?, ?, ?, ?, ?)"
  ).run(id, variantId, version, JSON.stringify(segments), label);
  return db.prepare("SELECT * FROM variant_plan_versions WHERE id = ?").get(id) as unknown as PlanVersionRow;
}

export function saveVariantPlan(
  variantId: string,
  segments: PlanSegmentInput[],
  label = "手动编排"
): { validation: VariantValidation; version: PlanVersionRow } {
  assertPlanInput(variantId, segments);
  const db = getDatabase();
  db.exec("BEGIN");
  try {
    writeSegments(variantId, segments);
    const version = snapshotVersion(variantId, segments, label);
    db.exec("COMMIT");
    const validation = validateVariant(variantId);
    return { validation, version };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function listPlanVersions(variantId: string): PlanVersionRow[] {
  const db = getDatabase();
  return db.prepare(
    "SELECT * FROM variant_plan_versions WHERE variant_id = ? ORDER BY version DESC"
  ).all(variantId) as unknown as PlanVersionRow[];
}

export function restorePlanVersion(variantId: string, versionId: string): { validation: VariantValidation; version: PlanVersionRow } {
  const db = getDatabase();
  const version = db.prepare(
    "SELECT * FROM variant_plan_versions WHERE id = ? AND variant_id = ?"
  ).get(versionId, variantId) as PlanVersionRow | undefined;
  if (!version) throw new Error("方案版本不存在");
  const segments = JSON.parse(version.segments) as PlanSegmentInput[];
  return saveVariantPlan(variantId, segments, `恢复自 v${version.version}`);
}
