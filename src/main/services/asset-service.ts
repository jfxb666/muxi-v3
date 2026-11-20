import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ffprobeMedia } from "../media/ffmpeg";
import { createHash } from "node:crypto";
import { touchProject } from "./project-service";
import { log, sanitizeLogMessage } from "./logger";

export interface ImportAssetInput {
  projectId: string;
  filePath: string;
}

const VIDEO_EXTENSIONS = new Set([".mp4", ".mkv", ".avi", ".mov", ".webm", ".flv", ".wmv", ".m4v", ".ts"]);

export async function importAsset(input: ImportAssetInput) {
  const db = getDatabase();
  const { projectId, filePath } = input;

  if (!fs.existsSync(filePath)) {
    throw new Error(`文件不存在: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`路径不是文件: ${filePath}`);
  if (!VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    throw new Error(`不支持的文件类型: ${path.extname(filePath)}`);
  }

  const existing = db.prepare("SELECT id FROM assets WHERE project_id = ? AND source_path = ?").get(projectId, filePath);
  if (existing) throw new Error(`素材已导入: ${path.basename(filePath)}`);

  const id = randomUUID();
  let contentHash: string | null = null;

  try {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    contentHash = hash.digest("hex");
  } catch (err) {
    log.warn(`素材哈希计算失败: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  }

  try {
    const probe = await ffprobeMedia(filePath);
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, video_codec, audio_codec, has_audio, file_size_bytes, availability_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')`
    ).run(
      id, projectId, filePath, contentHash,
      probe.durationMs, probe.width, probe.height, probe.fps,
      probe.videoCodec, probe.audioCodec, probe.hasAudio ? 1 : 0, probe.fileSizeBytes
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, file_size_bytes, availability_status, probe_error)
       VALUES (?, ?, ?, ?, ?, 'probe_failed', ?)`
    ).run(id, projectId, filePath, contentHash, stat.size, message.slice(0, 500));
    log.warn(`素材探测失败 ${path.basename(filePath)}: ${sanitizeLogMessage(message)}`);
  }

  touchProject(projectId);
  const created = getAssetById(id);
  if (!created) throw new Error("素材写入失败");
  const duplicateCandidates = contentHash
    ? (db.prepare(
        "SELECT id, source_path FROM assets WHERE project_id = ? AND content_hash = ? AND id <> ? ORDER BY created_at ASC"
      ).all(projectId, contentHash, id) as unknown as Array<{ id: string; source_path: string }>)
    : [];
  return { ...created, duplicate_candidates: duplicateCandidates };
}

export function getAssetById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM assets WHERE id = ?").get(id) as
    | {
        id: string; project_id: string; source_path: string; content_hash: string | null;
        duration_ms: number | null; width: number | null; height: number | null; fps: number | null;
        video_codec: string | null; audio_codec: string | null; has_audio: number;
        file_size_bytes: number | null; availability_status: string; rights_note: string | null;
        probe_error: string | null; created_at: string; updated_at: string;
      }
    | undefined;
}

export function listAssets(projectId: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM assets WHERE project_id = ? ORDER BY created_at ASC").all(projectId) as ReturnType<typeof getAssetById>[];
}

export function removeAsset(assetId: string) {
  const db = getDatabase();
  const result = db.prepare("DELETE FROM assets WHERE id = ?").run(assetId);
  if (result.changes === 0) throw new Error(`素材不存在: ${assetId}`);
}

export function recheckAssetAvailability(assetId: string) {
  const db = getDatabase();
  const asset = getAssetById(assetId);
  if (!asset) throw new Error(`素材不存在: ${assetId}`);
  const exists = fs.existsSync(asset.source_path);
  db.prepare("UPDATE assets SET availability_status = ?, updated_at = datetime('now') WHERE id = ?").run(
    exists ? "available" : "missing",
    assetId
  );
  return getAssetById(assetId);
}

