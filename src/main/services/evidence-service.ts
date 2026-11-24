import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import { getAssetById } from "./asset-service";
import { getProjectById } from "./project-service";
import { buildSceneRanges, detectScenes, extractKeyframe } from "../media/scene-detect";
import { log, sanitizeLogMessage } from "./logger";

export interface EvidenceRow {
  id: string;
  project_id: string;
  asset_id: string;
  kind: string;
  start_ms: number;
  end_ms: number;
  text: string;
  frame_path: string | null;
  confidence: string;
  source: string;
  payload_safe: string;
  created_at: string;
}

export interface EnsureEvidenceResult {
  created: number;
  sceneCount: number;
  frameCount: number;
  warning?: string;
  fallback?: boolean;
  frameWarnings?: number;
}

const MAX_KEYFRAMES = 30;

function toTimecode(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(totalSec / 60)).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
}

export function listEvidenceForAsset(assetId: string, kind?: string): EvidenceRow[] {
  const db = getDatabase();
  if (kind) {
    return db.prepare("SELECT * FROM evidence WHERE asset_id = ? AND kind = ? ORDER BY start_ms ASC").all(assetId, kind) as unknown as EvidenceRow[];
  }
  return db.prepare("SELECT * FROM evidence WHERE asset_id = ? ORDER BY start_ms ASC").all(assetId) as unknown as EvidenceRow[];
}

export function listEvidenceForProject(projectId: string): EvidenceRow[] {
  const db = getDatabase();
  return db.prepare("SELECT * FROM evidence WHERE project_id = ? ORDER BY asset_id ASC, start_ms ASC").all(projectId) as unknown as EvidenceRow[];
}

export function getProjectEvidenceCounts(projectId: string): { sceneCount: number; sceneAssetCount: number; transcriptSegmentCount: number } {
  const db = getDatabase();
  const rows = db.prepare(
    "SELECT e.kind, count(*) as count, count(DISTINCT e.asset_id) as asset_count FROM evidence e INNER JOIN assets a ON a.id = e.asset_id AND a.availability_status = 'available' WHERE e.project_id = ? AND e.kind IN ('scene', 'transcript') GROUP BY e.kind"
  ).all(projectId) as Array<{ kind: string; count: number; asset_count: number }>;
  return {
    sceneCount: rows.find((row) => row.kind === "scene")?.count ?? 0,
    sceneAssetCount: rows.find((row) => row.kind === "scene")?.asset_count ?? 0,
    transcriptSegmentCount: rows.find((row) => row.kind === "transcript")?.count ?? 0,
  };
}

export function getEvidenceByIds(ids: string[]): EvidenceRow[] {
  if (ids.length === 0) return [];
  const db = getDatabase();
  const placeholders = ids.map(() => "?").join(", ");
  return db.prepare(`SELECT * FROM evidence WHERE id IN (${placeholders})`).all(...ids) as unknown as EvidenceRow[];
}

export function getEvidenceForCandidate(candidateId: string): EvidenceRow[] {
  const db = getDatabase();
  const row = db.prepare("SELECT evidence_ids FROM candidates WHERE id = ?").get(candidateId) as
    | { evidence_ids: string }
    | undefined;
  if (!row) throw new Error(`候选不存在: ${candidateId}`);
  let ids: string[] = [];
  try {
    ids = JSON.parse(row.evidence_ids || "[]");
  } catch {
    ids = [];
  }
  return getEvidenceByIds(ids);
}

export async function ensureSceneEvidence(
  assetId: string,
  options: { force?: boolean; signal?: AbortSignal } = {}
): Promise<EnsureEvidenceResult> {
  const db = getDatabase();
  const asset = getAssetById(assetId);
  if (!asset) throw new Error(`素材不存在: ${assetId}`);
  if (asset.availability_status !== "available") {
    return { created: 0, sceneCount: 0, frameCount: 0, warning: `素材不可用: ${asset.availability_status}` };
  }
  const project = getProjectById(asset.project_id);
  if (!project) throw new Error(`项目不存在: ${asset.project_id}`);

  const existing = db.prepare("SELECT count(*) as c FROM evidence WHERE asset_id = ? AND kind = 'scene'").get(assetId) as { c: number };
  if (existing.c > 0 && !options.force) {
    return { created: 0, sceneCount: existing.c, frameCount: countFrames(assetId) };
  }
  if (asset.duration_ms === null || asset.duration_ms <= 0) {
    return { created: 0, sceneCount: 0, frameCount: 0, warning: "素材时长未知，无法进行场景切分" };
  }

  if (existing.c > 0) {
    db.prepare("DELETE FROM evidence WHERE asset_id = ? AND kind = 'scene'").run(assetId);
  }

  let boundaries: number[] = [];
  let warning: string | undefined;
  let fallback = false;
  let frameWarnings = 0;
  try {
    const detected = await detectScenes(asset.source_path, { signal: options.signal });
    boundaries = detected.map((item) => item.timeMs);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "SCENE_DETECT_CANCELLED") throw err;
    fallback = true;
    warning = `场景检测失败，已回退为单一场景: ${sanitizeLogMessage(message)}`;
    log.warn(`场景检测失败 ${assetId}: ${sanitizeLogMessage(message)}`);
  }

  const ranges = buildSceneRanges(boundaries, asset.duration_ms);
  const frameDir = path.join(project.root_path, "analysis", "frames", assetId);
  fs.mkdirSync(frameDir, { recursive: true });

  const frameTargets = new Set<number>();
  if (ranges.length > 0) {
    const stride = Math.max(1, Math.ceil(ranges.length / MAX_KEYFRAMES));
    for (let i = 0; i < ranges.length; i += stride) frameTargets.add(i);
  }

  const rows: Array<EvidenceRow & { sceneIndex: number }> = [];
  ranges.forEach((range, index) => {
    const sceneIndex = index + 1;
    rows.push({
      id: randomUUID(),
      project_id: asset.project_id,
      asset_id: assetId,
      kind: "scene",
      start_ms: range.startMs,
      end_ms: range.endMs,
      text: `场景 ${sceneIndex}：${toTimecode(range.startMs)} - ${toTimecode(range.endMs)}`,
      frame_path: frameTargets.has(index) ? path.join(frameDir, `scene_${sceneIndex}.jpg`) : null,
      confidence: "high",
      source: "local-scene-detect",
      payload_safe: JSON.stringify({ detector: "ffmpeg-scene", cutoffMs: range.startMs }),
      created_at: "",
      sceneIndex,
    });
  });

  let frameCount = 0;
  for (const row of rows) {
    if (!row.frame_path) continue;
    const seekMs = row.start_ms + Math.min(400, Math.max(0, Math.floor((row.end_ms - row.start_ms) / 3)));
    try {
      await extractKeyframe(asset.source_path, seekMs, row.frame_path, 320, options.signal);
      frameCount++;
    } catch (err) {
      if (options.signal?.aborted) throw new Error("SCENE_DETECT_CANCELLED");
      row.frame_path = null;
      frameWarnings += 1;
      log.warn(`关键帧提取失败 ${assetId} 场景 ${row.sceneIndex}: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
    }
  }

  db.exec("BEGIN");
  try {
    const insert = db.prepare(
      `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, frame_path, confidence, source, payload_safe)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      insert.run(
        row.id, row.project_id, row.asset_id, row.kind, row.start_ms, row.end_ms,
        row.text, row.frame_path, row.confidence, row.source, row.payload_safe
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  if (frameWarnings > 0) {
    warning = [warning, `关键帧提取失败 ${frameWarnings} 张`].filter(Boolean).join("；");
  }
  return { created: rows.length, sceneCount: rows.length, frameCount, warning, fallback, frameWarnings };
}

function countFrames(assetId: string): number {
  const db = getDatabase();
  const row = db.prepare(
    "SELECT count(*) as c FROM evidence WHERE asset_id = ? AND kind = 'scene' AND frame_path IS NOT NULL"
  ).get(assetId) as { c: number };
  return row.c;
}

export function confirmCandidateEvidence(candidateId: string, note?: string): void {
  const db = getDatabase();
  const row = db.prepare("SELECT evidence_status FROM candidates WHERE id = ?").get(candidateId) as
    | { evidence_status: string }
    | undefined;
  if (!row) throw new Error(`候选不存在: ${candidateId}`);
  if (row.evidence_status === "verified") return;
  db.prepare(
    "UPDATE candidates SET evidence_status = 'human_verified', reviewer_note = COALESCE(?, reviewer_note), updated_at = datetime('now') WHERE id = ?"
  ).run(note?.trim() || "人工核实：已确认时间码与内容", candidateId);
}

export function reconcileCandidateEvidenceRange(candidateId: string, startMs: number, endMs: number): void {
  const db = getDatabase();
  const row = db.prepare("SELECT evidence_ids, evidence_status FROM candidates WHERE id = ?").get(candidateId) as
    | { evidence_ids: string; evidence_status: string }
    | undefined;
  if (!row || row.evidence_status !== "verified") return;

  let ids: string[] = [];
  try {
    ids = JSON.parse(row.evidence_ids || "[]");
  } catch {
    ids = [];
  }
  const kept = getEvidenceByIds(ids)
    .filter((item) => Math.min(endMs, item.end_ms) - Math.max(startMs, item.start_ms) >= 200)
    .map((item) => item.id);

  if (kept.length > 0) {
    db.prepare("UPDATE candidates SET evidence_ids = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(kept), candidateId);
    return;
  }
  db.prepare(
    "UPDATE candidates SET evidence_ids = '[]', evidence_status = 'inferred', updated_at = datetime('now') WHERE id = ?"
  ).run(candidateId);
}
