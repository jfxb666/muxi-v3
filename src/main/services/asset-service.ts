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

export interface IngestAssetInput {
  projectId: string;
  filePath: string;
  scanRunId?: string | null;
  force?: boolean;
}

export interface IngestAssetResult {
  asset: NonNullable<ReturnType<typeof getAssetById>>;
  created: boolean;
  updated: boolean;
  skipped: boolean;
  duplicateCandidates: Array<{ id: string; source_path: string }>;
}

export const VIDEO_EXTENSIONS = new Set([
  ".mp4", ".mkv", ".avi", ".mov", ".webm", ".flv", ".wmv", ".m4v", ".ts",
  ".mts", ".m2ts", ".mxf", ".mpg", ".mpeg", ".3gp", ".ogv",
]);

export function isSupportedVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export async function importAsset(input: ImportAssetInput) {
  const result = await ingestAsset({ ...input, force: true });
  if (result.skipped) throw new Error(`素材已导入: ${path.basename(input.filePath)}`);
  return { ...result.asset, duplicate_candidates: result.duplicateCandidates };
}

async function hashFile(filePath: string): Promise<string | null> {
  try {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
  } catch (err) {
    log.warn(`素材哈希计算失败: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
    return null;
  }
}

export async function ingestAsset(input: IngestAssetInput): Promise<IngestAssetResult> {
  const db = getDatabase();
  const { projectId, filePath, scanRunId, force } = input;

  if (!fs.existsSync(filePath)) {
    throw new Error(`文件不存在: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`路径不是文件: ${filePath}`);
  if (!isSupportedVideoFile(filePath)) {
    throw new Error(`不支持的文件类型: ${path.extname(filePath)}`);
  }

  const existing = db.prepare("SELECT * FROM assets WHERE project_id = ? AND source_path = ?").get(projectId, filePath) as
    | ({ id: string; source_mtime_ms: number | null; file_size_bytes: number | null; content_hash: string | null; probe_error: string | null })
    | undefined;

  const unchanged = !!existing && !force
    && existing.source_mtime_ms !== null
    && Number(existing.source_mtime_ms) === Math.round(stat.mtimeMs)
    && Number(existing.file_size_bytes ?? -1) === stat.size
    && !!existing.content_hash;

  if (unchanged && existing) {
    db.prepare("UPDATE assets SET last_scanned_at = datetime('now'), scan_run_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(scanRunId ?? null, existing.id);
    const asset = getAssetById(existing.id)!;
    return { asset, created: false, updated: false, skipped: true, duplicateCandidates: duplicateCandidates(projectId, existing.id, existing.content_hash) };
  }

  const id = existing?.id ?? randomUUID();
  const contentHash = existing?.content_hash && unchanged ? existing.content_hash : await hashFile(filePath);

  try {
    const probe = await ffprobeMedia(filePath);
    if (existing) {
      db.prepare(
        `UPDATE assets SET content_hash = ?, duration_ms = ?, width = ?, height = ?, fps = ?,
           video_codec = ?, audio_codec = ?, has_audio = ?, file_size_bytes = ?,
           availability_status = 'available', probe_error = NULL, source_mtime_ms = ?,
           last_scanned_at = datetime('now'), scan_run_id = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        contentHash, probe.durationMs, probe.width, probe.height, probe.fps,
        probe.videoCodec, probe.audioCodec, probe.hasAudio ? 1 : 0, probe.fileSizeBytes,
        Math.round(stat.mtimeMs), scanRunId ?? null, id
      );
    } else {
      db.prepare(
        `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps,
           video_codec, audio_codec, has_audio, file_size_bytes, availability_status, source_mtime_ms,
           last_scanned_at, scan_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, datetime('now'), ?)`
      ).run(
        id, projectId, filePath, contentHash,
        probe.durationMs, probe.width, probe.height, probe.fps,
        probe.videoCodec, probe.audioCodec, probe.hasAudio ? 1 : 0, probe.fileSizeBytes,
        Math.round(stat.mtimeMs), scanRunId ?? null
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (existing) {
      db.prepare(
        `UPDATE assets SET content_hash = ?, file_size_bytes = ?, availability_status = 'probe_failed',
           probe_error = ?, source_mtime_ms = ?, last_scanned_at = datetime('now'),
           scan_run_id = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(contentHash, stat.size, message.slice(0, 500), Math.round(stat.mtimeMs), scanRunId ?? null, id);
    } else {
      db.prepare(
        `INSERT INTO assets (id, project_id, source_path, content_hash, file_size_bytes, availability_status,
           probe_error, source_mtime_ms, last_scanned_at, scan_run_id)
         VALUES (?, ?, ?, ?, ?, 'probe_failed', ?, ?, datetime('now'), ?)`
      ).run(id, projectId, filePath, contentHash, stat.size, message.slice(0, 500), Math.round(stat.mtimeMs), scanRunId ?? null);
    }
    log.warn(`素材探测失败 ${path.basename(filePath)}: ${sanitizeLogMessage(message)}`);
  }

  touchProject(projectId);
  const asset = getAssetById(id);
  if (!asset) throw new Error("素材写入失败");
  return {
    asset,
    created: !existing,
    updated: !!existing,
    skipped: false,
    duplicateCandidates: duplicateCandidates(projectId, id, contentHash),
  };
}

function duplicateCandidates(projectId: string, assetId: string, contentHash: string | null) {
  if (!contentHash) return [];
  const db = getDatabase();
  return db.prepare(
    "SELECT id, source_path FROM assets WHERE project_id = ? AND content_hash = ? AND id <> ? ORDER BY created_at ASC"
  ).all(projectId, contentHash, assetId) as Array<{ id: string; source_path: string }>;
}

export function setAssetThumbnail(assetId: string, thumbnailPath: string): void {
  const db = getDatabase();
  db.prepare("UPDATE assets SET thumbnail_path = ?, updated_at = datetime('now') WHERE id = ?").run(thumbnailPath, assetId);
}

export function getAssetById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM assets WHERE id = ?").get(id) as
    | {
        id: string; project_id: string; source_path: string; content_hash: string | null;
        duration_ms: number | null; width: number | null; height: number | null; fps: number | null;
        video_codec: string | null; audio_codec: string | null; has_audio: number;
        file_size_bytes: number | null; availability_status: string; rights_note: string | null;
        probe_error: string | null; thumbnail_path: string | null; source_mtime_ms: number | null;
        last_scanned_at: string | null; scan_run_id: string | null;
        created_at: string; updated_at: string;
      }
    | undefined;
}

export function listAssets(projectId: string) {
  const db = getDatabase();
  return db.prepare(
    `SELECT a.*,
            (SELECT ar.status FROM analysis_runs ar WHERE ar.asset_id = a.id ORDER BY ar.created_at DESC LIMIT 1) AS analysis_status,
            (SELECT ar.error_message FROM analysis_runs ar WHERE ar.asset_id = a.id ORDER BY ar.created_at DESC LIMIT 1) AS analysis_error,
            (SELECT COUNT(*) FROM candidates c WHERE c.asset_id = a.id AND c.review_status = 'pending') AS pending_candidates,
            (SELECT COUNT(*) FROM candidates c WHERE c.asset_id = a.id AND c.review_status = 'approved') AS approved_candidates
       FROM assets a WHERE a.project_id = ? ORDER BY a.created_at ASC`
  ).all(projectId) as Array<NonNullable<ReturnType<typeof getAssetById>> & {
    analysis_status: string | null;
    analysis_error: string | null;
    pending_candidates: number;
    approved_candidates: number;
  }>;
}

export function removeAsset(assetId: string) {
  const db = getDatabase();
  const result = db.prepare("DELETE FROM assets WHERE id = ?").run(assetId);
  if (result.changes === 0) throw new Error(`素材不存在: ${assetId}`);
}

export async function recheckAssetAvailability(assetId: string) {
  const db = getDatabase();
  const asset = getAssetById(assetId);
  if (!asset) throw new Error(`素材不存在: ${assetId}`);

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(asset.source_path);
  } catch {
    db.prepare(
      `UPDATE assets SET availability_status = 'missing', probe_error = ?,
         updated_at = datetime('now') WHERE id = ?`
    ).run("源文件不可访问或不存在", assetId);
    touchProject(asset.project_id);
    return getAssetById(assetId);
  }

  if (!stat.isFile()) {
    db.prepare(
      `UPDATE assets SET availability_status = 'probe_failed', probe_error = ?,
         updated_at = datetime('now') WHERE id = ?`
    ).run("源路径不是文件", assetId);
    touchProject(asset.project_id);
    return getAssetById(assetId);
  }

  try {
    const probe = await ffprobeMedia(asset.source_path);
    db.prepare(
      `UPDATE assets SET duration_ms = ?, width = ?, height = ?, fps = ?,
         video_codec = ?, audio_codec = ?, has_audio = ?, file_size_bytes = ?,
         availability_status = 'available', probe_error = NULL,
         source_mtime_ms = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      probe.durationMs, probe.width, probe.height, probe.fps,
      probe.videoCodec, probe.audioCodec, probe.hasAudio ? 1 : 0, probe.fileSizeBytes,
      Math.round(stat.mtimeMs), assetId
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE assets SET availability_status = 'probe_failed', probe_error = ?,
         file_size_bytes = ?, source_mtime_ms = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(message.slice(0, 500), stat.size, Math.round(stat.mtimeMs), assetId);
    log.warn(`素材重检失败 ${path.basename(asset.source_path)}: ${sanitizeLogMessage(message)}`);
  }
  touchProject(asset.project_id);
  return getAssetById(assetId);
}

