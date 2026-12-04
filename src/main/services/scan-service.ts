import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ingestAsset, isSupportedVideoFile, setAssetThumbnail } from "./asset-service";
import { generateAssetThumbnail } from "./thumbnail-service";
import { appendTaskEvent } from "./task-service";
import { touchProject } from "./project-service";
import { log, sanitizeLogMessage } from "./logger";

const SKIP_DIRECTORIES = new Set([
  ".git", "node_modules", "$recycle.bin", "system volume information",
  ".thumbnails", "out", "dist",
]);
const MAX_DEPTH = 16;
const MAX_FILES = 5000;
const CONCURRENCY = 2;

export interface ScanRunRow {
  id: string;
  project_id: string;
  root_path: string;
  status: string;
  mode: string;
  cancel_requested: number;
  discovered_count: number;
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  processed_count: number;
  current_path: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScanStartInput {
  projectId: string;
  mode?: "incremental" | "full";
}

interface WalkResult {
  files: string[];
  truncated: boolean;
  errors: number;
  cancelled: boolean;
}

const activeScans = new Set<string>();

export function startProjectScan(input: ScanStartInput): ScanRunRow {
  const db = getDatabase();
  const project = db.prepare("SELECT id, root_path FROM projects WHERE id = ?").get(input.projectId) as
    | { id: string; root_path: string }
    | undefined;
  if (!project) throw new Error("项目不存在");
  if (!fs.existsSync(project.root_path)) throw new Error(`项目目录不存在: ${project.root_path}`);
  if (!fs.statSync(project.root_path).isDirectory()) throw new Error("项目根路径不是目录");

  const active = db.prepare(
    "SELECT * FROM project_scan_runs WHERE project_id = ? AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1"
  ).get(input.projectId) as ScanRunRow | undefined;
  if (active) return active;

  const id = randomUUID();
  db.prepare(
    "INSERT INTO project_scan_runs (id, project_id, root_path, status, mode) VALUES (?, ?, ?, 'queued', ?)"
  ).run(id, input.projectId, project.root_path, input.mode === "full" ? "full" : "incremental");
  appendTaskEvent({ taskId: id, eventType: "scan_queued", stage: "queued", message: "项目目录扫描已排队" });
  setImmediate(() => {
    void runScan(id).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      failScan(id, message);
      log.error(`项目扫描失败: ${sanitizeLogMessage(message)}`);
    });
  });
  return getScanRun(id)!;
}

export function getScanRun(scanId: string): ScanRunRow | undefined {
  const db = getDatabase();
  return db.prepare("SELECT * FROM project_scan_runs WHERE id = ?").get(scanId) as ScanRunRow | undefined;
}

export function listScanRuns(projectId: string, limit = 20): ScanRunRow[] {
  const db = getDatabase();
  return db.prepare(
    "SELECT * FROM project_scan_runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?"
  ).all(projectId, limit) as unknown as ScanRunRow[];
}

export function latestScanRun(projectId: string): ScanRunRow | null {
  const db = getDatabase();
  return (db.prepare(
    "SELECT * FROM project_scan_runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
  ).get(projectId) as ScanRunRow | undefined) ?? null;
}

export function cancelProjectScan(scanId: string): ScanRunRow {
  const db = getDatabase();
  const scan = getScanRun(scanId);
  if (!scan) throw new Error(`扫描任务不存在: ${scanId}`);
  if (scan.status === "queued") {
    db.prepare(
      "UPDATE project_scan_runs SET status = 'cancelled', cancel_requested = 1, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status NOT IN ('completed','completed_with_errors','failed','cancelled')"
    ).run(scanId);
    appendTaskEvent({ taskId: scanId, eventType: "scan_cancelled", stage: "cancelled", message: "扫描在启动前被取消" });
  } else if (scan.status === "running") {
    db.prepare("UPDATE project_scan_runs SET cancel_requested = 1, updated_at = datetime('now') WHERE id = ?").run(scanId);
    appendTaskEvent({ taskId: scanId, eventType: "scan_cancel_requested", stage: "running", message: "已请求取消扫描，当前文件处理完后停止" });
  }
  return getScanRun(scanId)!;
}

export function recoverInterruptedScans(): number {
  const db = getDatabase();
  const rows = db.prepare(
    "SELECT id FROM project_scan_runs WHERE status IN ('queued','running')"
  ).all() as Array<{ id: string }>;
  for (const row of rows) {
    db.prepare(
      "UPDATE project_scan_runs SET status = 'failed', error_message = '应用重启时扫描中断，可重新扫描（增量扫描会跳过已入库文件）', finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status NOT IN ('completed','completed_with_errors','failed','cancelled')"
    ).run(row.id);
    appendTaskEvent({ taskId: row.id, eventType: "recovered_failed", stage: "failed", message: "重启恢复：扫描任务中断，可重新扫描" });
  }
  return rows.length;
}

async function walkVideos(rootPath: string, shouldCancel: () => boolean = () => false): Promise<WalkResult> {
  const files: string[] = [];
  let errors = 0;
  let truncated = false;
  let cancelled = false;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];

  while (queue.length > 0) {
    if (shouldCancel()) { cancelled = true; break; }
    const { dir, depth } = queue.shift()!;
    if (depth > MAX_DEPTH) { truncated = true; continue; }
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      errors++;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (shouldCancel()) { cancelled = true; break; }
      if (files.length >= MAX_FILES) { truncated = true; break; }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name.toLowerCase())) continue;
        queue.push({ dir: fullPath, depth: depth + 1 });
      } else if (entry.isFile() && isSupportedVideoFile(fullPath)) {
        files.push(fullPath);
      }
    }
    if (truncated || cancelled) break;
  }
  return { files, truncated, errors, cancelled };
}

function isInsideProjectRoot(filePath: string, rootPath: string): boolean {
  const relative = path.relative(rootPath, filePath);
  return relative !== "" && relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function reconcileMissingAssets(projectId: string, rootPath: string): number {
  const db = getDatabase();
  const rows = db.prepare(
    "SELECT id, source_path FROM assets WHERE project_id = ? AND availability_status <> 'missing'"
  ).all(projectId) as Array<{ id: string; source_path: string }>;

  let missing = 0;
  for (const row of rows) {
    if (!isInsideProjectRoot(row.source_path, rootPath)) continue;
    let isFile = false;
    try {
      isFile = fs.statSync(row.source_path).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) continue;
    db.prepare(
      `UPDATE assets SET availability_status = 'missing', probe_error = ?,
         updated_at = datetime('now') WHERE id = ?`
    ).run("扫描未找到源文件或路径不是文件", row.id);
    missing++;
    log.warn(`扫描发现素材缺失: ${sanitizeLogMessage(path.basename(row.source_path))}`);
  }
  return missing;
}

async function runScan(scanId: string): Promise<void> {
  if (activeScans.has(scanId)) return;
  activeScans.add(scanId);
  const db = getDatabase();
  try {
    const scan = getScanRun(scanId);
    if (!scan || scan.status !== "queued") return;
    db.prepare(
      "UPDATE project_scan_runs SET status = 'running', started_at = datetime('now'), updated_at = datetime('now'), current_path = NULL WHERE id = ? AND status NOT IN ('completed','completed_with_errors','failed','cancelled')"
    ).run(scanId);
    appendTaskEvent({ taskId: scanId, eventType: "scan_started", stage: "walking", message: "开始递归扫描项目目录" });

    const walk = await walkVideos(scan.root_path, () => Boolean(getScanRun(scanId)?.cancel_requested));
    const cancelledDuringWalk = walk.cancelled || Boolean(getScanRun(scanId)?.cancel_requested);
    // Never reconcile missing assets from a partial/cancelled directory walk.
    const missingAssets = !cancelledDuringWalk && !walk.truncated && walk.errors === 0
      ? reconcileMissingAssets(scan.project_id, scan.root_path)
      : 0;
    db.prepare(
      "UPDATE project_scan_runs SET discovered_count = ?, failed_count = ?, error_message = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(
      walk.files.length,
      walk.errors + missingAssets,
      walk.truncated ? `目录文件超过 ${MAX_FILES} 个或层级过深，已截断扫描` : null,
      scanId
    );
    appendTaskEvent({
      taskId: scanId,
      eventType: "scan_discovered",
      stage: "probing",
      progress: 0,
      message: `发现 ${walk.files.length} 个视频文件${missingAssets > 0 ? `，${missingAssets} 个已入库素材缺失` : ""}`,
      payloadSafe: { truncated: walk.truncated, walkErrors: walk.errors, missingAssets },
    });

    let processed = 0;
    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let failed = walk.errors + missingAssets;
    let cancelled = cancelledDuringWalk;

    const processOne = async (filePath: string) => {
      const current = getScanRun(scanId);
      if (!current || current.cancel_requested) { cancelled = true; return; }
      processed++;
      db.prepare(
        "UPDATE project_scan_runs SET processed_count = ?, current_path = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(processed, filePath, scanId);
      try {
        const result = await ingestAsset({ projectId: scan.project_id, filePath, scanRunId: scanId });
        if (result.asset.availability_status === "probe_failed") failed++;
        else if (result.created) imported++;
        else if (result.skipped) skipped++;
        else updated++;
        if (result.asset.availability_status !== "probe_failed" && !result.asset.thumbnail_path) {
          const thumb = await generateAssetThumbnail({
            projectId: scan.project_id,
            assetId: result.asset.id,
            sourcePath: filePath,
          });
          if (thumb) setAssetThumbnail(result.asset.id, thumb);
        }
      } catch (err) {
        failed++;
        log.warn(`扫描文件失败 ${path.basename(filePath)}: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
      }
      db.prepare(
        `UPDATE project_scan_runs SET imported_count = ?, updated_count = ?, skipped_count = ?,
           failed_count = ?, processed_count = ?, current_path = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(imported, updated, skipped, failed, processed, filePath, scanId);
    };

    const queue = cancelled ? [] : [...walk.files];
    const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, queue.length)) }, async () => {
      while (queue.length > 0 && !cancelled) {
        const next = queue.shift();
        if (!next) break;
        await processOne(next);
      }
    });
    await Promise.all(workers);

    const latest = getScanRun(scanId)!;
    const finalStatus = latest.cancel_requested
      ? "cancelled"
      : failed > 0 || walk.truncated
      ? "completed_with_errors"
      : "completed";
    db.prepare(
      `UPDATE project_scan_runs SET status = ?, finished_at = datetime('now'), current_path = NULL,
         updated_at = datetime('now') WHERE id = ? AND status NOT IN ('completed','completed_with_errors','failed','cancelled')`
    ).run(finalStatus, scanId);
    appendTaskEvent({
      taskId: scanId,
      eventType: finalStatus === "cancelled" ? "scan_cancelled" : "scan_completed",
      stage: finalStatus,
      progress: 100,
      message: finalStatus === "cancelled"
        ? `扫描已取消，已处理 ${processed} 个文件`
        : `扫描完成：发现 ${walk.files.length}，新增 ${imported}，更新 ${updated}，跳过 ${skipped}，失败 ${failed}${missingAssets > 0 ? `（含缺失 ${missingAssets}）` : ""}`,
    });
    touchProject(scan.project_id);
  } finally {
    activeScans.delete(scanId);
  }
}

function failScan(scanId: string, message: string): void {
  console.log("FAILSCAN::", message.slice(0, 200));
  try {
    const db = getDatabase();
    db.prepare(
      "UPDATE project_scan_runs SET status = 'failed', error_message = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status NOT IN ('completed','completed_with_errors','failed','cancelled')"
    ).run(message.slice(0, 1000), scanId);
    appendTaskEvent({ taskId: scanId, eventType: "scan_failed", stage: "failed", message: message.slice(0, 500) });
  } catch { /* database may be closing */ }
}
