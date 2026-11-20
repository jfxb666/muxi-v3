import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { getDatabase } from "../database/connection";
import { getProjectById } from "./project-service";
import { APP_VERSION } from "../../shared/app-meta";

const FORMAT_VERSION = 1;

const TABLE_COLUMNS: Record<string, string[]> = {
  projects: [
    "id", "name", "root_path", "settings_version", "rights_confirmed_at", "rights_scope",
    "created_at", "updated_at",
  ],
  assets: [
    "id", "project_id", "source_path", "content_hash", "duration_ms", "width", "height", "fps",
    "video_codec", "audio_codec", "has_audio", "file_size_bytes", "availability_status",
    "rights_note", "probe_error", "created_at", "updated_at",
    "source_mtime_ms", "thumbnail_path", "last_scanned_at", "scan_run_id",
  ],
  clips: ["id", "asset_id", "project_id", "name", "start_ms", "end_ms", "status", "created_at", "updated_at"],
  candidates: [
    "id", "asset_id", "project_id", "start_ms", "end_ms", "reason", "evidence_ids", "risk_flags",
    "confidence", "source", "review_status", "reviewer_note", "created_at", "updated_at",
    "evidence_status", "analysis_run_id",
  ],
  evidence: [
    "id", "project_id", "asset_id", "kind", "start_ms", "end_ms", "text", "frame_path",
    "confidence", "source", "payload_safe", "created_at",
  ],
  analysis_runs: [
    "id", "project_id", "asset_id", "provider_id", "model", "prompt_version", "status",
    "summary", "raw_response_excerpt", "error_message", "input_tokens", "output_tokens",
    "estimated_cost_usd", "created_at",
  ],
  batches: [
    "id", "project_id", "name", "target_count", "min_count", "max_count", "duration_min_sec",
    "duration_max_sec", "quality_threshold", "dedupe_threshold", "strategy", "status",
    "estimated_capacity_min", "estimated_capacity_max", "estimated_reason", "created_at",
    "updated_at", "platform", "aspect_ratio", "render_preset", "api_budget_usd",
  ],
  variants: [
    "id", "batch_id", "strategy_type", "title", "hook", "synopsis", "status", "plan_status",
    "created_at", "updated_at",
  ],
  variant_segments: ["id", "variant_id", "candidate_id", "order_index", "role", "start_ms", "end_ms"],
  variant_plan_versions: ["id", "variant_id", "version", "segments", "label", "created_at"],
  render_jobs: [
    "id", "clip_id", "project_id", "output_path", "preset", "status", "progress_stage",
    "progress_percent", "error_code", "error_message", "ffmpeg_command", "checkpoint_ref",
    "created_at", "updated_at", "variant_id", "batch_id", "pause_requested",
  ],
  task_events: ["task_id", "sequence", "event_type", "stage", "progress", "message", "payload_safe", "created_at"],
  qa_reports: ["id", "render_job_id", "overall_status", "checks", "ruleset_version", "created_at"],
  approvals: [
    "id", "render_job_id", "decision", "reason", "reviewer_label",
    "qa_report_id", "invalidated_at", "invalidated_reason", "created_at",
  ],
};

interface Snapshot {
  project: Record<string, unknown>;
  assets: Array<Record<string, unknown>>;
  clips: Array<Record<string, unknown>>;
  candidates: Array<Record<string, unknown>>;
  evidence: Array<Record<string, unknown>>;
  analysisRuns: Array<Record<string, unknown>>;
  batches: Array<Record<string, unknown>>;
  variants: Array<Record<string, unknown>>;
  variantSegments: Array<Record<string, unknown>>;
  variantPlanVersions: Array<Record<string, unknown>>;
  renderJobs: Array<Record<string, unknown>>;
  taskEvents: Array<Record<string, unknown>>;
  qaReports: Array<Record<string, unknown>>;
  approvals: Array<Record<string, unknown>>;
}

const manifestSchema = z.object({
  formatVersion: z.number().int().positive(),
  appVersion: z.string().min(1),
  createdAt: z.string().min(1),
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  includeMedia: z.boolean(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  snapshotSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export interface BackupManifest {
  formatVersion: number;
  appVersion: string;
  createdAt: string;
  projectId: string;
  projectName: string;
  includeMedia: boolean;
  counts: Record<string, number>;
  snapshotSha256: string;
}

export interface BackupPreview {
  valid: boolean;
  manifest: BackupManifest;
  projectName: string;
  counts: Record<string, number>;
  hasMedia: boolean;
  totalBytes: number;
  warning?: string;
}

function safeName(value: string): string {
  return value.replace(/[/\\:*?"<>|]/g, "_").slice(0, 60) || "project";
}

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

function uniqueSuffix(): string {
  return randomUUID().slice(0, 8);
}

function mediaExtension(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(extension) ? extension : ".mp4";
}

function queryIn(table: string, column: string, ids: string[]): Array<Record<string, unknown>> {
  if (ids.length === 0) return [];
  const db = getDatabase();
  const placeholders = ids.map(() => "?").join(", ");
  return db.prepare(`SELECT * FROM ${table} WHERE ${column} IN (${placeholders})`).all(...ids) as unknown as Array<Record<string, unknown>>;
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function directoryBytes(directory: string): number {
  if (!fs.existsSync(directory)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    total += entry.isDirectory() ? directoryBytes(fullPath) : fs.statSync(fullPath).size;
  }
  return total;
}

function resolveInside(root: string, relativePath: string): string {
  const rootPath = path.resolve(root);
  const resolved = path.resolve(rootPath, relativePath);
  if (resolved !== rootPath && !resolved.startsWith(rootPath + path.sep)) {
    throw new Error("备份中包含非法文件路径");
  }
  return resolved;
}

function parseSnapshot(snapshotPath: string): Snapshot {
  const parsed = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as Partial<Snapshot>;
  if (!parsed || typeof parsed !== "object") throw new Error("project.json 格式无效");
  if (!parsed.project || typeof parsed.project !== "object" || Array.isArray(parsed.project)) {
    throw new Error("project.json 缺少项目信息");
  }
  const arrays: Array<keyof Snapshot> = [
    "assets", "clips", "candidates", "evidence", "analysisRuns", "batches", "variants",
    "variantSegments", "variantPlanVersions", "renderJobs", "taskEvents", "qaReports", "approvals",
  ];
  for (const key of arrays) {
    if (!Array.isArray(parsed[key])) throw new Error(`project.json 缺少 ${key} 数据`);
  }
  return parsed as Snapshot;
}

function requiredMapped<T>(map: Map<string, T>, id: unknown, label: string): T {
  const mapped = map.get(String(id));
  if (mapped === undefined) throw new Error(`备份中的${label}引用不存在: ${String(id)}`);
  return mapped;
}

function remapEvidenceIds(raw: unknown, evidenceMap: Map<string, string>): string {
  try {
    const ids = JSON.parse(String(raw || "[]")) as unknown[];
    if (!Array.isArray(ids)) return "[]";
    return JSON.stringify(ids.map((id) => evidenceMap.get(String(id))).filter((id): id is string => !!id));
  } catch {
    return "[]";
  }
}

function collectSnapshot(projectId: string): Snapshot {
  const db = getDatabase();
  const project = getProjectById(projectId);
  if (!project) throw new Error("项目不存在");

  const assets = db.prepare("SELECT * FROM assets WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const clips = db.prepare("SELECT * FROM clips WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const candidates = db.prepare("SELECT * FROM candidates WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const evidence = db.prepare("SELECT * FROM evidence WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const analysisRuns = db.prepare("SELECT * FROM analysis_runs WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const batches = db.prepare("SELECT * FROM batches WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const batchIds = batches.map((row) => String(row.id));
  const variants = queryIn("variants", "batch_id", batchIds);
  const variantIds = variants.map((row) => String(row.id));
  const variantSegments = queryIn("variant_segments", "variant_id", variantIds);
  const variantPlanVersions = queryIn("variant_plan_versions", "variant_id", variantIds);
  const renderJobs = db.prepare("SELECT * FROM render_jobs WHERE project_id = ?").all(projectId) as unknown as Array<Record<string, unknown>>;
  const jobIds = renderJobs.map((row) => String(row.id));
  const taskEvents = queryIn("task_events", "task_id", jobIds);
  const qaReports = queryIn("qa_reports", "render_job_id", jobIds);
  const approvals = queryIn("approvals", "render_job_id", jobIds);

  return {
    project: { ...project },
    assets,
    clips,
    candidates,
    evidence,
    analysisRuns,
    batches,
    variants,
    variantSegments,
    variantPlanVersions,
    renderJobs,
    taskEvents,
    qaReports,
    approvals,
  };
}

function snapshotCounts(snapshot: Snapshot): Record<string, number> {
  return {
    assets: snapshot.assets.length,
    clips: snapshot.clips.length,
    candidates: snapshot.candidates.length,
    evidence: snapshot.evidence.length,
    analysisRuns: snapshot.analysisRuns.length,
    batches: snapshot.batches.length,
    variants: snapshot.variants.length,
    variantSegments: snapshot.variantSegments.length,
    variantPlanVersions: snapshot.variantPlanVersions.length,
    renderJobs: snapshot.renderJobs.length,
    taskEvents: snapshot.taskEvents.length,
    qaReports: snapshot.qaReports.length,
    approvals: snapshot.approvals.length,
  };
}

export function createProjectBackup(input: {
  projectId: string;
  targetDir: string;
  includeMedia?: boolean;
}): { backupPath: string; manifest: BackupManifest } {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error("项目不存在");
  if (fs.existsSync(input.targetDir) && !fs.statSync(input.targetDir).isDirectory()) {
    throw new Error(`备份路径不是目录: ${input.targetDir}`);
  }
  fs.mkdirSync(input.targetDir, { recursive: true });

  const backupName = `MUXI-backup-${safeName(project.name)}-${timestamp()}-${uniqueSuffix()}`;
  const backupPath = path.join(input.targetDir, backupName);
  const includeMedia = !!input.includeMedia;
  const snapshot = collectSnapshot(input.projectId);

  fs.mkdirSync(backupPath, { recursive: false });
  try {
    if (includeMedia) {
      const mediaDir = path.join(backupPath, "media");
      const evidenceDir = path.join(mediaDir, "evidence");
      fs.mkdirSync(evidenceDir, { recursive: true });

      for (const asset of snapshot.assets) {
        asset.backup_media = null;
        const sourcePath = String(asset.source_path);
        if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) continue;
        const relative = path.join("media", `${String(asset.id)}${mediaExtension(sourcePath)}`);
        fs.copyFileSync(sourcePath, path.join(backupPath, relative));
        asset.backup_media = relative.replace(/\\/g, "/");
      }

      for (const item of snapshot.evidence) {
        item.backup_frame = null;
        const framePath = item.frame_path ? String(item.frame_path) : "";
        if (!framePath || !fs.existsSync(framePath) || !fs.statSync(framePath).isFile()) continue;
        const relative = path.join("media", "evidence", `${String(item.id)}${mediaExtension(framePath)}`);
        fs.copyFileSync(framePath, path.join(backupPath, relative));
        item.backup_frame = relative.replace(/\\/g, "/");
      }
    } else {
      for (const asset of snapshot.assets) asset.backup_media = null;
      for (const item of snapshot.evidence) item.backup_frame = null;
    }

    const snapshotPath = path.join(backupPath, "project.json");
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), "utf8");

    const manifest: BackupManifest = {
      formatVersion: FORMAT_VERSION,
      appVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
      projectId: input.projectId,
      projectName: project.name,
      includeMedia,
      counts: snapshotCounts(snapshot),
      snapshotSha256: sha256File(snapshotPath),
    };
    fs.writeFileSync(path.join(backupPath, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
    return { backupPath, manifest };
  } catch (err) {
    try { fs.rmSync(backupPath, { recursive: true, force: true }); } catch { /* keep original error */ }
    throw err;
  }
}

export function previewProjectBackup(backupPath: string): BackupPreview {
  const manifestPath = path.join(backupPath, "manifest.json");
  const snapshotPath = path.join(backupPath, "project.json");
  if (!fs.existsSync(manifestPath) || !fs.existsSync(snapshotPath)) {
    throw new Error("备份目录缺少 manifest.json 或 project.json");
  }

  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new Error("manifest.json 不是有效 JSON");
  }
  const manifest = manifestSchema.parse(parsedManifest);
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new Error(`不支持的备份格式版本: ${manifest.formatVersion}`);
  }

  const snapshot = parseSnapshot(snapshotPath);
  if (String(snapshot.project.id) !== manifest.projectId) {
    throw new Error("备份 manifest 与项目快照不匹配");
  }

  const warnings: string[] = [];
  const expectedCounts = snapshotCounts(snapshot);
  for (const [key, expected] of Object.entries(expectedCounts)) {
    if (manifest.counts[key] !== expected) {
      warnings.push(`manifest 计数与快照不一致: ${key}`);
    }
  }
  if (manifest.snapshotSha256 !== sha256File(snapshotPath)) {
    warnings.push("快照哈希不匹配，备份可能已损坏");
  }

  const mediaDir = path.join(backupPath, "media");
  const hasMedia = manifest.includeMedia && fs.existsSync(mediaDir);
  if (manifest.includeMedia && !hasMedia) {
    warnings.push("manifest 声明包含媒体，但 media 目录不存在");
  }

  const totalBytes = directoryBytes(mediaDir) + fs.statSync(snapshotPath).size;
  return {
    valid: warnings.length === 0,
    manifest,
    projectName: manifest.projectName,
    counts: manifest.counts,
    hasMedia,
    totalBytes,
    warning: warnings.length > 0 ? warnings.join("；") : undefined,
  };
}

export function restoreProjectBackup(input: {
  backupPath: string;
  targetDir: string;
}): { projectId: string; projectName: string; rootPath: string; counts: Record<string, number> } {
  const db = getDatabase();
  const preview = previewProjectBackup(input.backupPath);
  if (!preview.valid) throw new Error(preview.warning || "备份校验失败");
  if (fs.existsSync(input.targetDir) && !fs.statSync(input.targetDir).isDirectory()) {
    throw new Error(`恢复目标不是目录: ${input.targetDir}`);
  }
  fs.mkdirSync(input.targetDir, { recursive: true });

  const snapshot = parseSnapshot(path.join(input.backupPath, "project.json"));
  const projectName = String(snapshot.project.name || preview.projectName);
  const rootPath = path.join(input.targetDir, `${safeName(projectName)}-restored-${timestamp()}-${uniqueSuffix()}`);
  fs.mkdirSync(rootPath, { recursive: false });

  const newId = () => randomUUID();
  const projectId = newId();
  const assetMap = new Map<string, string>();
  const candidateMap = new Map<string, string>();
  const evidenceMap = new Map<string, string>();
  const analysisMap = new Map<string, string>();
  const batchMap = new Map<string, string>();
  const variantMap = new Map<string, string>();
  const clipMap = new Map<string, string>();
  const jobMap = new Map<string, string>();

  for (const asset of snapshot.assets) assetMap.set(String(asset.id), newId());
  for (const candidate of snapshot.candidates) candidateMap.set(String(candidate.id), newId());
  for (const item of snapshot.evidence) evidenceMap.set(String(item.id), newId());
  for (const item of snapshot.analysisRuns) analysisMap.set(String(item.id), newId());
  for (const item of snapshot.batches) batchMap.set(String(item.id), newId());
  for (const item of snapshot.variants) variantMap.set(String(item.id), newId());
  for (const item of snapshot.clips) clipMap.set(String(item.id), newId());
  for (const item of snapshot.renderJobs) jobMap.set(String(item.id), newId());

  const restoreMediaDir = path.join(rootPath, "media");
  const restoreEvidenceDir = path.join(rootPath, "evidence");
  if (preview.hasMedia) fs.mkdirSync(restoreMediaDir, { recursive: true });

  function insertRow(table: string, row: Record<string, unknown>, overrides: Record<string, unknown> = {}): void {
    const allowedColumns = TABLE_COLUMNS[table];
    if (!allowedColumns) throw new Error(`不支持的备份数据表: ${table}`);
    const data = { ...row, ...overrides };
    delete data.backup_media;
    delete data.backup_frame;
    const columns = allowedColumns.filter((column) => Object.prototype.hasOwnProperty.call(data, column));
    if (columns.length === 0) throw new Error(`备份中的 ${table} 记录没有可恢复字段`);
    const placeholders = columns.map(() => "?").join(", ");
    db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`).run(
      ...columns.map((column) => data[column] as string | number | null)
    );
  }

  db.exec("BEGIN");
  try {
    insertRow("projects", snapshot.project, {
      id: projectId,
      root_path: rootPath,
      name: `${projectName}（恢复）`,
    });

    for (const asset of snapshot.assets) {
      const oldId = String(asset.id);
      const newAssetId = requiredMapped(assetMap, oldId, "素材");
      let sourcePath = String(asset.source_path);
      let availability = String(asset.availability_status);
      let size = asset.file_size_bytes as number | null;
      const backupMedia = asset.backup_media ? String(asset.backup_media) : "";
      if (backupMedia) {
        const source = resolveInside(input.backupPath, backupMedia);
        if (!fs.existsSync(source)) throw new Error(`备份媒体文件缺失: ${backupMedia}`);
        const extension = mediaExtension(source);
        const destination = path.join(restoreMediaDir, `${newAssetId}${extension}`);
        fs.copyFileSync(source, destination);
        sourcePath = destination;
        availability = "available";
        size = fs.statSync(destination).size;
      } else if (!fs.existsSync(sourcePath)) {
        availability = "missing";
      }
      insertRow("assets", asset, {
        id: newAssetId,
        project_id: projectId,
        source_path: sourcePath,
        availability_status: availability,
        file_size_bytes: size,
      });
    }

    for (const item of snapshot.analysisRuns) {
      insertRow("analysis_runs", item, {
        id: requiredMapped(analysisMap, item.id, "分析记录"),
        project_id: projectId,
        asset_id: requiredMapped(assetMap, item.asset_id, "素材"),
      });
    }

    for (const item of snapshot.evidence) {
      const newEvidenceId = requiredMapped(evidenceMap, item.id, "证据");
      const backupFrame = item.backup_frame ? String(item.backup_frame) : "";
      let framePath: string | null = null;
      if (backupFrame) {
        const source = resolveInside(input.backupPath, backupFrame);
        if (!fs.existsSync(source)) throw new Error(`备份证据帧缺失: ${backupFrame}`);
        if (!fs.existsSync(restoreEvidenceDir)) fs.mkdirSync(restoreEvidenceDir, { recursive: true });
        framePath = path.join(restoreEvidenceDir, `${newEvidenceId}${mediaExtension(source)}`);
        fs.copyFileSync(source, framePath);
      }
      insertRow("evidence", item, {
        id: newEvidenceId,
        project_id: projectId,
        asset_id: requiredMapped(assetMap, item.asset_id, "素材"),
        frame_path: framePath,
      });
    }

    for (const item of snapshot.candidates) {
      insertRow("candidates", item, {
        id: requiredMapped(candidateMap, item.id, "候选"),
        project_id: projectId,
        asset_id: requiredMapped(assetMap, item.asset_id, "素材"),
        analysis_run_id: item.analysis_run_id ? requiredMapped(analysisMap, item.analysis_run_id, "分析记录") : null,
        evidence_ids: remapEvidenceIds(item.evidence_ids, evidenceMap),
      });
    }

    for (const item of snapshot.clips) {
      insertRow("clips", item, {
        id: requiredMapped(clipMap, item.id, "片段"),
        project_id: projectId,
        asset_id: requiredMapped(assetMap, item.asset_id, "素材"),
      });
    }

    for (const item of snapshot.batches) {
      insertRow("batches", item, {
        id: requiredMapped(batchMap, item.id, "批次"),
        project_id: projectId,
      });
    }

    for (const item of snapshot.variants) {
      insertRow("variants", item, {
        id: requiredMapped(variantMap, item.id, "成片方案"),
        batch_id: requiredMapped(batchMap, item.batch_id, "批次"),
      });
    }

    for (const item of snapshot.variantSegments) {
      insertRow("variant_segments", item, {
        id: newId(),
        variant_id: requiredMapped(variantMap, item.variant_id, "成片方案"),
        candidate_id: requiredMapped(candidateMap, item.candidate_id, "候选"),
      });
    }

    for (const item of snapshot.variantPlanVersions) {
      let segments: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(String(item.segments || "[]")) as unknown;
        if (Array.isArray(parsed)) segments = parsed as Array<Record<string, unknown>>;
      } catch {
        throw new Error("备份中的方案版本包含无效 JSON");
      }
      const remapped = segments.map((segment) => ({
        ...segment,
        candidateId: requiredMapped(candidateMap, segment.candidateId, "候选"),
      }));
      insertRow("variant_plan_versions", item, {
        id: newId(),
        variant_id: requiredMapped(variantMap, item.variant_id, "成片方案"),
        segments: JSON.stringify(remapped),
      });
    }

    for (const item of snapshot.renderJobs) {
      const status = String(item.status);
      const interrupted = ["running", "qa_checking", "queued"].includes(status);
      insertRow("render_jobs", item, {
        id: requiredMapped(jobMap, item.id, "渲染任务"),
        project_id: projectId,
        clip_id: requiredMapped(clipMap, item.clip_id, "片段"),
        variant_id: item.variant_id ? requiredMapped(variantMap, item.variant_id, "成片方案") : null,
        batch_id: item.batch_id ? requiredMapped(batchMap, item.batch_id, "批次") : null,
        status: interrupted ? "failed" : status,
        error_code: interrupted ? "RESTORED" : item.error_code,
        error_message: interrupted ? "备份恢复时任务未完成，可重试" : item.error_message,
        pause_requested: 0,
        checkpoint_ref: null,
      });
    }

    for (const item of snapshot.taskEvents) {
      insertRow("task_events", item, {
        task_id: requiredMapped(jobMap, item.task_id, "渲染任务"),
      });
    }

    const qaMap = new Map<string, string>();
    for (const item of snapshot.qaReports) {
      const qaId = newId();
      qaMap.set(String(item.id), qaId);
      insertRow("qa_reports", item, {
        id: qaId,
        render_job_id: requiredMapped(jobMap, item.render_job_id, "渲染任务"),
      });
    }

    for (const item of snapshot.approvals) {
      insertRow("approvals", item, {
        id: newId(),
        render_job_id: requiredMapped(jobMap, item.render_job_id, "渲染任务"),
        qa_report_id: item.qa_report_id ? requiredMapped(qaMap, item.qa_report_id, "QA 报告") : null,
      });
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    try { fs.rmSync(rootPath, { recursive: true, force: true }); } catch { /* keep original error */ }
    throw err;
  }

  const count = (sql: string): number => (db.prepare(sql).get(projectId) as { c: number }).c;
  const batchIds = (db.prepare("SELECT id FROM batches WHERE project_id = ?").all(projectId) as Array<{ id: string }>).map((row) => row.id);
  const variantIds = batchIds.length === 0
    ? []
    : queryIn("variants", "batch_id", batchIds).map((row) => String(row.id));
  const jobIds = (db.prepare("SELECT id FROM render_jobs WHERE project_id = ?").all(projectId) as Array<{ id: string }>).map((row) => row.id);
  const counts = {
    assets: count("SELECT count(*) AS c FROM assets WHERE project_id = ?"),
    clips: count("SELECT count(*) AS c FROM clips WHERE project_id = ?"),
    candidates: count("SELECT count(*) AS c FROM candidates WHERE project_id = ?"),
    evidence: count("SELECT count(*) AS c FROM evidence WHERE project_id = ?"),
    analysisRuns: count("SELECT count(*) AS c FROM analysis_runs WHERE project_id = ?"),
    batches: batchIds.length,
    variants: variantIds.length,
    variantSegments: queryIn("variant_segments", "variant_id", variantIds).length,
    variantPlanVersions: queryIn("variant_plan_versions", "variant_id", variantIds).length,
    renderJobs: jobIds.length,
    taskEvents: queryIn("task_events", "task_id", jobIds).length,
    qaReports: queryIn("qa_reports", "render_job_id", jobIds).length,
    approvals: queryIn("approvals", "render_job_id", jobIds).length,
  };

  return {
    projectId,
    projectName: `${projectName}（恢复）`,
    rootPath,
    counts,
  };
}
