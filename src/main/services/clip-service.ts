import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "./asset-service";
import { touchProject } from "./project-service";

export interface CreateClipInput {
  projectId: string;
  assetId: string;
  name?: string;
  startMs: number;
  endMs: number;
}

export function createClip(input: CreateClipInput) {
  const db = getDatabase();
  const asset = getAssetById(input.assetId);
  if (!asset) throw new Error(`素材不存在: ${input.assetId}`);
  if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
  if (asset.availability_status !== "available") throw new Error(`素材不可用: ${asset.availability_status}`);
  if (!Number.isFinite(input.startMs) || !Number.isFinite(input.endMs)) throw new Error("时间码必须是有效数字");
  if (input.startMs < 0) throw new Error("起始时间不能为负数");
  if (input.endMs <= input.startMs) throw new Error("结束时间必须大于起始时间");
  if (asset.duration_ms !== null && input.endMs > asset.duration_ms) {
    throw new Error(`结束时间 ${input.endMs}ms 超出素材时长 ${asset.duration_ms}ms`);
  }
  if (input.endMs - input.startMs < 100) throw new Error("片段时长至少 100ms");

  const id = randomUUID();
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, input.assetId, input.projectId, input.name?.trim() || "", input.startMs, input.endMs);
  touchProject(input.projectId);
  return getClipById(id);
}

export function getClipById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM clips WHERE id = ?").get(id) as
    | { id: string; asset_id: string; project_id: string; name: string; start_ms: number; end_ms: number; status: string; created_at: string; updated_at: string }
    | undefined;
}

export function listClips(projectId: string) {
  const db = getDatabase();
  return db
    .prepare("SELECT * FROM clips WHERE project_id = ? ORDER BY created_at ASC")
    .all(projectId) as ReturnType<typeof getClipById>[];
}

export function updateClipRange(clipId: string, startMs: number, endMs: number) {
  const db = getDatabase();
  const clip = getClipById(clipId);
  if (!clip) throw new Error(`片段不存在: ${clipId}`);
  const asset = getAssetById(clip.asset_id);
  if (!asset) throw new Error(`素材不存在: ${clip.asset_id}`);
  if (startMs < 0) throw new Error("起始时间不能为负数");
  if (endMs <= startMs) throw new Error("结束时间必须大于起始时间");
  if (asset.duration_ms !== null && endMs > asset.duration_ms) throw new Error("结束时间超出素材时长");
  db.prepare("UPDATE clips SET start_ms = ?, end_ms = ?, updated_at = datetime('now') WHERE id = ?").run(startMs, endMs, clipId);
  return getClipById(clipId);
}

export function deleteClip(clipId: string) {
  const db = getDatabase();
  const result = db.prepare("DELETE FROM clips WHERE id = ?").run(clipId);
  if (result.changes === 0) throw new Error(`片段不存在: ${clipId}`);
}

