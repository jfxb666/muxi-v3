import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import type { WorkflowStageStatus } from "./contracts";
import { withWorkflowArtifactLock } from "./artifact-lock";

type StageRow = { stage_id: string; status: WorkflowStageStatus; definition_json: string };
type DefinitionStage = { id: string; dependsOn?: string[]; idempotent?: boolean };

const SHA256 = /^[a-f0-9]{64}$/;
const GC_RETENTION_MS = 24 * 60 * 60 * 1000;
const GC_PREVIEW_TTL_MS = 2 * 60 * 1000;
const GC_PREVIEW_TOKEN_LIMIT = 32;
const INVALIDATION_PREVIEW_TTL_MS = 2 * 60 * 1000;

export interface WorkflowArtifactGcPreview {
  scanned: number;
  orphaned: number;
  removed: number;
  bytes: number;
  digest: string;
  token: string;
  expiresAt: string;
}

export interface WorkflowArtifactGcResult {
  status: "deleted" | "partial" | "stale-preview" | "expired-preview";
  scanned: number;
  orphaned: number;
  removed: number;
  failed: number;
  bytes: number;
  reclaimedBytes: number;
  preview: WorkflowArtifactGcPreview | null;
}

type GcCandidate = { sha256: string; sizeBytes: number };
type GcScan = { scanned: number; candidates: GcCandidate[]; bytes: number };
type PreviewGrant = { digest: string; orphaned: number; bytes: number; expiresAt: number };
type InvalidationGrant = { runId: string; stageId: string; definitionDigest: string; affectedStageIds: string[]; expiresAt: number };
export interface WorkflowStageInvalidationPreview { affectedStageIds: string[]; token: string; expiresAt: string; }

/** Short-lived, single-use grants issued by the main process only. */
const previewGrants = new Map<string, PreviewGrant>();
const invalidationPreviewGrants = new Map<string, InvalidationGrant>();

export function collectInvalidatedStageIds(stages: Array<{ id: string; dependsOn?: string[] }>, stageId: string): string[] {
  if (!stages.some(stage => stage.id === stageId)) throw new Error("阶段不存在");
  const invalid = new Set<string>([stageId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const stage of stages) {
      if (!invalid.has(stage.id) && (stage.dependsOn ?? []).some(dep => invalid.has(dep))) {
        invalid.add(stage.id);
        changed = true;
      }
    }
  }
  return stages.filter(stage => invalid.has(stage.id)).map(stage => stage.id);
}

/** Issues a short-lived, single-use preview grant bound to persisted stage definitions. */
export function previewWorkflowStageInvalidation(input: { runId: string; stageId: string }): WorkflowStageInvalidationPreview {
  const db = getDatabase();
  return inImmediateTransaction(db, () => {
    const run = db.prepare("SELECT status FROM workflow_runs WHERE id=?").get(input.runId) as { status: string } | undefined;
    if (!run) throw new Error("工作流不存在");
    if (run.status === "running") throw new Error("当前工作流仍在执行，必须先停止执行器再预览失效范围");
    const rows = db.prepare("SELECT stage_id, status, definition_json FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(input.runId) as StageRow[];
    if (rows.some(row => row.status === "running")) throw new Error("当前工作流仍有阶段在执行，不能预览失效范围");
    const affectedStageIds = collectInvalidatedStageIds(rows.map(row => ({ id: row.stage_id, dependsOn: (JSON.parse(row.definition_json) as DefinitionStage).dependsOn })), input.stageId);
    const token = randomUUID();
    const expiresAt = Date.now() + INVALIDATION_PREVIEW_TTL_MS;
    const definitionDigest = createHash("sha256").update(rows.map(row => `${row.stage_id}:${row.definition_json}`).join("\n")).digest("hex");
    invalidationPreviewGrants.set(token, { runId: input.runId, stageId: input.stageId, definitionDigest, affectedStageIds, expiresAt });
    while (invalidationPreviewGrants.size > GC_PREVIEW_TOKEN_LIMIT) {
      const oldest = invalidationPreviewGrants.keys().next();
      if (oldest.done) break;
      invalidationPreviewGrants.delete(oldest.value);
    }
    return { affectedStageIds, token, expiresAt: new Date(expiresAt).toISOString() };
  });
}

function appendMaintenanceEvent(runId: string, type: string, stageId: string | null, message: string, payload: unknown): void {
  const db = getDatabase();
  const row = db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM workflow_events WHERE run_id=?").get(runId) as { n: number };
  db.prepare("INSERT INTO workflow_events (id,run_id,sequence,event_type,stage_id,message,payload_json) VALUES (?,?,?,?,?,?,?)")
    .run(randomUUID(), runId, row.n + 1, type, stageId, message.slice(0, 1000), JSON.stringify(payload));
}

/**
 * Invalidates a stage and all transitive dependants. Reads, the running guard,
 * the dependency closure, the resets and the audit event all share one
 * BEGIN IMMEDIATE transaction, so a failure leaves the run untouched.
 * Artifact rows are detached; content-addressed files are left for the GC.
 */
export function invalidateWorkflowStageAndDependents(input: { runId: string; stageId: string; reason: string; previewToken: string }): string[] {
  if (!input.reason.trim() || input.reason.length > 1000) throw new Error("失效原因必须为 1-1000 个字符");
  if (typeof input.previewToken !== "string" || !input.previewToken.trim()) throw new Error("阶段失效预览令牌无效，请重新预览");
  const grant = invalidationPreviewGrants.get(input.previewToken);
  invalidationPreviewGrants.delete(input.previewToken);
  if (!grant || Date.now() > grant.expiresAt || grant.runId !== input.runId || grant.stageId !== input.stageId) throw new Error("阶段失效预览已过期或无效，请重新确认");
  const db = getDatabase();
  return inImmediateTransaction(db, () => {
    const run = db.prepare("SELECT status FROM workflow_runs WHERE id=?").get(input.runId) as { status: string } | undefined;
    if (!run) throw new Error("工作流不存在");
    if (run.status === "running") throw new Error("当前工作流仍在执行，必须先停止执行器再失效");
    const rows = db.prepare("SELECT stage_id, status, definition_json FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(input.runId) as StageRow[];
    const stages = rows.map(row => ({ row, definition: JSON.parse(row.definition_json) as DefinitionStage }));
    const definitionDigest = createHash("sha256").update(rows.map(row => `${row.stage_id}:${row.definition_json}`).join("\n")).digest("hex");
    if (definitionDigest !== grant.definitionDigest) throw new Error("阶段依赖定义已变化，失效范围已过期，请重新预览并确认");
    if (!stages.some(item => item.row.stage_id === input.stageId)) throw new Error("阶段不存在");
    const invalidatedIds = new Set(collectInvalidatedStageIds(stages.map(item => ({ id: item.row.stage_id, dependsOn: item.definition.dependsOn })), input.stageId));
    if (JSON.stringify([...invalidatedIds]) !== JSON.stringify(grant.affectedStageIds)) throw new Error("阶段失效范围已变化，请重新预览并确认");
    const affected = stages.filter(item => invalidatedIds.has(item.row.stage_id));
    if (stages.some(item => item.row.status === "running")) throw new Error("当前工作流仍有阶段在执行，必须先停止执行器再失效");
    const now = new Date().toISOString();
    for (const item of affected) {
      db.prepare("DELETE FROM workflow_artifacts WHERE run_id=? AND stage_id=?").run(input.runId, item.row.stage_id);
      db.prepare("UPDATE workflow_stages SET status='pending',started_at=NULL,finished_at=NULL,error=NULL,validation_json=NULL WHERE run_id=? AND stage_id=? AND status IN ('pending','ready','blocked','completed','failed','skipped')")
        .run(input.runId, item.row.stage_id);
    }
    db.prepare("UPDATE workflow_runs SET status='queued',current_stage_id=NULL,updated_at=? WHERE id=? AND status <> 'cancelled'").run(now, input.runId);
    appendMaintenanceEvent(input.runId, "run.stages_invalidated", input.stageId, "阶段及其下游阶段已失效，等待重新执行", {
      reason: input.reason, invalidatedStageIds: affected.map(item => item.row.stage_id)
    });
    return affected.map(item => item.row.stage_id);
  });
}

export function getWorkflowMaintenanceSummary(projectId: string): { artifactCount: number; referencedBytes: number; reusedArtifactCount: number; stages: Array<{ runId: string; stageId: string; status: string; attempt: number; startedAt: string | null; finishedAt: string | null; dependencies: string[]; error: string | null; validation: unknown; artifacts: Array<{ key: string; uri: string; sha256: string | null; sizeBytes: number | null; mediaType: string; sourceFingerprint: string | null; stageConfigHash: string | null; producerVersion: string | null; metadata: unknown }> }> } {
  const db = getDatabase();
  const totals = db.prepare("SELECT COUNT(*) AS artifactCount, COALESCE(SUM(size_bytes),0) AS referencedBytes, SUM(CASE WHEN metadata_json LIKE '%reusedFromRunId%' THEN 1 ELSE 0 END) AS reusedArtifactCount FROM workflow_artifacts a JOIN workflow_runs r ON r.id=a.run_id WHERE r.project_id=?").get(projectId) as { artifactCount: number; referencedBytes: number; reusedArtifactCount: number };
  const rows = db.prepare("SELECT s.run_id,s.stage_id,s.status,s.attempt,s.started_at,s.finished_at,s.definition_json,s.error,s.validation_json FROM workflow_stages s JOIN workflow_runs r ON r.id=s.run_id WHERE r.project_id=? ORDER BY r.updated_at DESC,s.stage_order").all(projectId) as Array<{run_id:string;stage_id:string;status:string;attempt:number;started_at:string|null;finished_at:string|null;definition_json:string;error:string|null;validation_json:string|null}>;
  const stages = rows.map(row => {
    const definition = JSON.parse(row.definition_json) as { dependsOn?: string[] };
    const artifacts = db.prepare("SELECT artifact_key,uri,sha256,size_bytes,media_type,source_fingerprint,stage_config_hash,producer_version,metadata_json FROM workflow_artifacts WHERE run_id=? AND stage_id=?").all(row.run_id,row.stage_id) as Array<{artifact_key:string;uri:string;sha256:string|null;size_bytes:number|null;media_type:string;source_fingerprint:string|null;stage_config_hash:string|null;producer_version:string|null;metadata_json:string}>;
    return { runId:row.run_id,stageId:row.stage_id,status:row.status,attempt:row.attempt,startedAt:row.started_at,finishedAt:row.finished_at,dependencies:definition.dependsOn??[],error:row.error,validation:row.validation_json?JSON.parse(row.validation_json):null,artifacts:artifacts.map(a=>({key:a.artifact_key,uri:a.uri,sha256:a.sha256,sizeBytes:a.size_bytes,mediaType:a.media_type,sourceFingerprint:a.source_fingerprint,stageConfigHash:a.stage_config_hash,producerVersion:a.producer_version,metadata:a.metadata_json?JSON.parse(a.metadata_json):{}}))};
  });
  return { artifactCount:totals.artifactCount, referencedBytes:totals.referencedBytes, reusedArtifactCount:totals.reusedArtifactCount??0, stages };
}

function artifactRoot(): string {
  return path.join(app.getPath("userData"), "artifacts", "workflows");
}

/**
 * Scans the content-addressed store and returns only files that are both
 * unreferenced and older than the retention window. Never deletes anything.
 */
async function scanUnreferencedWorkflowArtifacts(): Promise<GcScan> {
  const objectsRoot = path.join(artifactRoot(), "objects");
  const db = getDatabase();
  const referenced = new Set((db.prepare("SELECT DISTINCT sha256 FROM workflow_artifacts WHERE sha256 IS NOT NULL").all() as Array<{ sha256: string }>).map(row => row.sha256));
  const candidates: GcCandidate[] = [];
  let scanned = 0;
  const prefixes = await fs.readdir(objectsRoot, { withFileTypes: true }).catch(() => []);
  for (const prefix of prefixes) {
    if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue;
    const dir = path.join(objectsRoot, prefix.name);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".artifact")) continue;
      const sha256 = entry.name.slice(0, -".artifact".length);
      if (!SHA256.test(sha256) || sha256.slice(0, 2) !== prefix.name) continue;
      scanned++;
      if (referenced.has(sha256)) continue;
      const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
      if (!stat?.isFile()) continue;
      // A 24-hour grace period protects recently promoted objects and crash recovery.
      if (Date.now() - stat.mtimeMs < GC_RETENTION_MS) continue;
      candidates.push({ sha256, sizeBytes: stat.size });
    }
  }
  candidates.sort((left, right) => left.sha256.localeCompare(right.sha256));
  return { scanned, candidates, bytes: candidates.reduce((total, item) => total + item.sizeBytes, 0) };
}

function digestCandidates(candidates: GcCandidate[]): string {
  return createHash("sha256").update(candidates.map(item => `${item.sha256}:${item.sizeBytes}`).join("\n")).digest("hex");
}

function mintGcPreview(scan: GcScan): WorkflowArtifactGcPreview {
  const digest = digestCandidates(scan.candidates);
  const token = randomUUID();
  const expiresAt = Date.now() + GC_PREVIEW_TTL_MS;
  previewGrants.set(token, { digest, orphaned: scan.candidates.length, bytes: scan.bytes, expiresAt });
  while (previewGrants.size > GC_PREVIEW_TOKEN_LIMIT) {
    const oldest = previewGrants.keys().next();
    if (oldest.done) break;
    previewGrants.delete(oldest.value);
  }
  return { scanned: scan.scanned, orphaned: scan.candidates.length, removed: 0, bytes: scan.bytes, digest, token, expiresAt: new Date(expiresAt).toISOString() };
}

/** GC preview. Always a dry run; the returned token is the only deletion authority. */
export async function previewWorkflowArtifactGc(): Promise<WorkflowArtifactGcPreview> {
  return withWorkflowArtifactLock(async () => mintGcPreview(await scanUnreferencedWorkflowArtifacts()));
}

/**
 * Destructive GC bound to a preview token. The candidate set is recomputed
 * inside the artifact mutex and compared with the token grant; any change or
 * expiry aborts without deleting and returns a fresh preview to confirm.
 */
export async function executeWorkflowArtifactGc(input: { token: string }): Promise<WorkflowArtifactGcResult> {
  if (typeof input.token !== "string" || !input.token.trim()) throw new Error("缓存清理预览令牌无效");
  return withWorkflowArtifactLock(async () => {
    const grant = previewGrants.get(input.token);
    previewGrants.delete(input.token);
    const scan = await scanUnreferencedWorkflowArtifacts();
    const base = { scanned: scan.scanned, orphaned: scan.candidates.length, bytes: scan.bytes, removed: 0, failed: 0, reclaimedBytes: 0 };
    if (!grant || Date.now() > grant.expiresAt) return { ...base, status: "expired-preview" as const, preview: mintGcPreview(scan) };
    if (digestCandidates(scan.candidates) !== grant.digest || scan.candidates.length !== grant.orphaned || scan.bytes !== grant.bytes) {
      return { ...base, status: "stale-preview" as const, preview: mintGcPreview(scan) };
    }
    const db = getDatabase();
    const objectsRoot = path.join(artifactRoot(), "objects");
    let removed = 0, failed = 0, reclaimedBytes = 0;
    const touchedPrefixes = new Set<string>();
    for (const candidate of scan.candidates) {
      // Re-check immediately before unlink so a newly-created reference is never destroyed.
      if (db.prepare("SELECT 1 FROM workflow_artifacts WHERE sha256=? LIMIT 1").get(candidate.sha256)) continue;
      const filePath = path.join(objectsRoot, candidate.sha256.slice(0, 2), `${candidate.sha256}.artifact`);
      try {
        await fs.unlink(filePath);
        removed++;
        reclaimedBytes += candidate.sizeBytes;
        touchedPrefixes.add(candidate.sha256.slice(0, 2));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // A concurrently absent file is harmless; permission and I/O failures
        // must be visible instead of being reported as a fully successful GC.
        if (code !== "ENOENT") failed++;
      }
    }
    for (const prefix of touchedPrefixes) await fs.rmdir(path.join(objectsRoot, prefix)).catch(() => undefined);
    return { ...base, removed, failed, reclaimedBytes, status: failed > 0 ? "partial" as const : "deleted" as const, preview: mintGcPreview(await scanUnreferencedWorkflowArtifacts()) };
  });
}
