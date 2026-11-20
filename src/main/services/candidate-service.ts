import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "./asset-service";
import { getEvidenceByIds, reconcileCandidateEvidenceRange, type EvidenceRow } from "./evidence-service";

export function listCandidates(projectId: string) {
  const db = getDatabase();
  const rows = db.prepare("SELECT * FROM candidates WHERE project_id = ? ORDER BY created_at ASC").all(projectId) as unknown as Array<{
    id: string; asset_id: string; project_id: string; start_ms: number; end_ms: number; reason: string;
    evidence_ids: string; risk_flags: string; confidence: string; source: string; review_status: string;
    evidence_status: string; analysis_run_id: string | null;
    reviewer_note: string | null; created_at: string; updated_at: string;
  }>;

  const allIds = rows.flatMap((row) => {
    try {
      return JSON.parse(row.evidence_ids || "[]") as string[];
    } catch {
      return [];
    }
  });
  const evidenceMap = new Map(getEvidenceByIds(allIds).map((item) => [item.id, item]));

  return rows.map((row) => {
    let ids: string[] = [];
    try {
      ids = JSON.parse(row.evidence_ids || "[]");
    } catch {
      ids = [];
    }
    return {
      ...row,
      evidence: ids.map((id) => evidenceMap.get(id)).filter((item): item is EvidenceRow => !!item),
    };
  });
}

export function updateCandidateReview(
  candidateId: string,
  decision: "approved" | "rejected" | "pending",
  reviewerNote?: string
) {
  const db = getDatabase();
  const result = db.prepare(
    "UPDATE candidates SET review_status = ?, reviewer_note = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(decision, reviewerNote ?? null, candidateId);
  if (result.changes === 0) throw new Error(`候选不存在: ${candidateId}`);
}

export function updateCandidateRange(candidateId: string, startMs: number, endMs: number) {
  const db = getDatabase();
  const row = db.prepare("SELECT asset_id FROM candidates WHERE id = ?").get(candidateId) as { asset_id: string } | undefined;
  if (!row) throw new Error(`候选不存在: ${candidateId}`);
  const asset = getAssetById(row.asset_id);
  if (!asset) throw new Error("关联素材不存在");
  if (startMs < 0) throw new Error("起始时间不能为负");
  if (endMs <= startMs) throw new Error("结束时间必须大于起始时间");
  if (asset.duration_ms !== null && endMs > asset.duration_ms) throw new Error("结束时间超出素材时长");
  db.prepare("UPDATE candidates SET start_ms = ?, end_ms = ?, updated_at = datetime('now') WHERE id = ?").run(startMs, endMs, candidateId);
  reconcileCandidateEvidenceRange(candidateId, startMs, endMs);
}

export function createManualCandidate(input: {
  projectId: string;
  assetId: string;
  startMs: number;
  endMs: number;
  reason?: string;
}) {
  const db = getDatabase();
  const asset = getAssetById(input.assetId);
  if (!asset) throw new Error("素材不存在");
  if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
  if (input.startMs < 0) throw new Error("起始时间不能为负");
  if (input.endMs <= input.startMs) throw new Error("结束时间必须大于起始时间");
  if (asset.duration_ms !== null && input.endMs > asset.duration_ms) throw new Error("结束时间超出素材时长");

  const id = randomUUID();
  db.prepare(
    "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, source, review_status) VALUES (?, ?, ?, ?, ?, ?, 'manual', 'manual', 'pending')"
  ).run(id, input.assetId, input.projectId, input.startMs, input.endMs, input.reason?.trim() || "手工候选");
  return id;
}

export function deleteCandidate(candidateId: string) {
  const db = getDatabase();
  const result = db.prepare("DELETE FROM candidates WHERE id = ?").run(candidateId);
  if (result.changes === 0) throw new Error(`候选不存在: ${candidateId}`);
}
