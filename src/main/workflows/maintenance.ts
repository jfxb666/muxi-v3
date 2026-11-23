import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import type { WorkflowStageStatus } from "./contracts";
import { withWorkflowArtifactLock } from "./artifact-lock";

type StageRow = { stage_id: string; status: WorkflowStageStatus; definition_json: string };
type DefinitionStage = { id: string; dependsOn?: string[]; idempotent?: boolean };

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

function appendMaintenanceEvent(runId: string, type: string, stageId: string | null, message: string, payload: unknown): void {
  const db = getDatabase();
  const row = db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM workflow_events WHERE run_id=?").get(runId) as { n: number };
  db.prepare("INSERT INTO workflow_events (id,run_id,sequence,event_type,stage_id,message,payload_json) VALUES (?,?,?,?,?,?,?)")
    .run(randomUUID(), runId, row.n + 1, type, stageId, message.slice(0, 1000), JSON.stringify(payload));
}

/**
 * Invalidates a stage and all transitive dependants. Artifact rows are detached
 * transactionally; content-addressed files are left for the conservative GC.
 */
export function invalidateWorkflowStageAndDependents(input: { runId: string; stageId: string; reason: string }): string[] {
  const db = getDatabase();
  const run = db.prepare("SELECT status FROM workflow_runs WHERE id=?").get(input.runId) as { status: string } | undefined;
  if (!run) throw new Error("工作流不存在");
  if (!input.reason.trim() || input.reason.length > 1000) throw new Error("失效原因必须为 1-1000 个字符");

  const rows = db.prepare("SELECT stage_id, status, definition_json FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(input.runId) as StageRow[];
  const stages = rows.map(row => ({ row, definition: JSON.parse(row.definition_json) as DefinitionStage }));
  if (!stages.some(item => item.row.stage_id === input.stageId)) throw new Error("阶段不存在");
  const invalidatedIds = new Set(collectInvalidatedStageIds(stages.map(item => ({ id: item.row.stage_id, dependsOn: item.definition.dependsOn })), input.stageId));
  const affected = stages.filter(item => invalidatedIds.has(item.row.stage_id));
  if (stages.some(item => item.row.status === "running")) throw new Error("当前工作流仍有阶段在执行，必须先停止执行器再失效");
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of affected) {
      db.prepare("DELETE FROM workflow_artifacts WHERE run_id=? AND stage_id=?").run(input.runId, item.row.stage_id);
      db.prepare("UPDATE workflow_stages SET status='pending',started_at=NULL,finished_at=NULL,error=NULL,validation_json=NULL WHERE run_id=? AND stage_id=?")
        .run(input.runId, item.row.stage_id);
    }
    db.prepare("UPDATE workflow_runs SET status='queued',current_stage_id=NULL,updated_at=? WHERE id=?").run(now, input.runId);
    appendMaintenanceEvent(input.runId, "run.stages_invalidated", input.stageId, "阶段及其下游阶段已失效，等待重新执行", {
      reason: input.reason, invalidatedStageIds: affected.map(item => item.row.stage_id)
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return affected.map(item => item.row.stage_id);
}

export async function collectUnreferencedWorkflowArtifacts(input: { dryRun?: boolean } = {}): Promise<{ scanned: number; orphaned: number; removed: number; bytes: number }> {
  return withWorkflowArtifactLock(() => collectUnreferencedWorkflowArtifactsUnlocked(input));
}

export function getWorkflowMaintenanceSummary(projectId: string): { artifactCount: number; referencedBytes: number; cacheReuseCount: number; stages: Array<{ runId: string; stageId: string; status: string; attempt: number; startedAt: string | null; finishedAt: string | null; dependencies: string[]; error: string | null; validation: unknown; artifacts: Array<{ key: string; uri: string; sha256: string | null; sizeBytes: number | null; mediaType: string; sourceFingerprint: string | null; stageConfigHash: string | null; producerVersion: string | null; metadata: unknown }> }> } {
  const db = getDatabase();
  const totals = db.prepare("SELECT COUNT(*) AS artifactCount, COALESCE(SUM(size_bytes),0) AS referencedBytes, SUM(CASE WHEN metadata_json LIKE '%reusedFromRunId%' THEN 1 ELSE 0 END) AS cacheReuseCount FROM workflow_artifacts a JOIN workflow_runs r ON r.id=a.run_id WHERE r.project_id=?").get(projectId) as { artifactCount: number; referencedBytes: number; cacheReuseCount: number };
  const rows = db.prepare("SELECT s.run_id,s.stage_id,s.status,s.attempt,s.started_at,s.finished_at,s.definition_json,s.error,s.validation_json FROM workflow_stages s JOIN workflow_runs r ON r.id=s.run_id WHERE r.project_id=? ORDER BY r.updated_at DESC,s.stage_order").all(projectId) as Array<{run_id:string;stage_id:string;status:string;attempt:number;started_at:string|null;finished_at:string|null;definition_json:string;error:string|null;validation_json:string|null}>;
  const stages = rows.map(row => {
    const definition = JSON.parse(row.definition_json) as { dependsOn?: string[] };
    const artifacts = db.prepare("SELECT artifact_key,uri,sha256,size_bytes,media_type,source_fingerprint,stage_config_hash,producer_version,metadata_json FROM workflow_artifacts WHERE run_id=? AND stage_id=?").all(row.run_id,row.stage_id) as Array<{artifact_key:string;uri:string;sha256:string|null;size_bytes:number|null;media_type:string;source_fingerprint:string|null;stage_config_hash:string|null;producer_version:string|null;metadata_json:string}>;
    return { runId:row.run_id,stageId:row.stage_id,status:row.status,attempt:row.attempt,startedAt:row.started_at,finishedAt:row.finished_at,dependencies:definition.dependsOn??[],error:row.error,validation:row.validation_json?JSON.parse(row.validation_json):null,artifacts:artifacts.map(a=>({key:a.artifact_key,uri:a.uri,sha256:a.sha256,sizeBytes:a.size_bytes,mediaType:a.media_type,sourceFingerprint:a.source_fingerprint,stageConfigHash:a.stage_config_hash,producerVersion:a.producer_version,metadata:a.metadata_json?JSON.parse(a.metadata_json):{}}))};
  });
  return { artifactCount:totals.artifactCount, referencedBytes:totals.referencedBytes, cacheReuseCount:totals.cacheReuseCount??0, stages };
}

const SHA256 = /^[a-f0-9]{64}$/;
function artifactRoot(): string {
  return path.join(app.getPath("userData"), "artifacts", "workflows");
}

/**
 * Removes only valid SHA-256 object files with no database references.
 * Dry-run is the default; callers must explicitly opt into deletion.
 */
async function collectUnreferencedWorkflowArtifactsUnlocked(input: { dryRun?: boolean } = {}): Promise<{ scanned: number; orphaned: number; removed: number; bytes: number }> {
  const dryRun = input.dryRun !== false;
  const root = artifactRoot();
  const objectsRoot = path.join(root, "objects");
  const db = getDatabase();
  const referenced = new Set((db.prepare("SELECT DISTINCT sha256 FROM workflow_artifacts WHERE sha256 IS NOT NULL").all() as Array<{ sha256: string }>).map(row => row.sha256));
  let scanned = 0, orphaned = 0, removed = 0, bytes = 0;
  let prefixes;
  try { prefixes = await fs.readdir(objectsRoot, { withFileTypes: true }); } catch { return { scanned, orphaned, removed, bytes }; }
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
      const filePath = path.join(dir, entry.name);
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat?.isFile()) continue;
      // A 24-hour grace period protects recently promoted objects and crash recovery.
      if (Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000) continue;
      orphaned++;
      bytes += stat.size;
      if (!dryRun) {
        // Re-check immediately before unlink so a newly-created cross-run reference is not deleted.
        const stillReferenced = db.prepare("SELECT 1 FROM workflow_artifacts WHERE sha256=? LIMIT 1").get(sha256);
        if (!stillReferenced) {
          await fs.unlink(filePath);
          removed++;
        }
      }
    }
    if (!dryRun) await fs.rmdir(dir).catch(() => undefined);
  }
  return { scanned, orphaned, removed, bytes };
}
