import { randomUUID } from "node:crypto";
import path from "node:path";
import { getDatabase } from "../../src/main/database/connection";
import type { WorkflowDefinition } from "../../src/main/workflows/contracts";

export type SeedStage = {
  id: string;
  dependsOn?: string[];
  status?: string;
  attempt?: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
  validation?: unknown;
  risk?: "read_only" | "local_write" | "media_write" | "external";
  requiresApproval?: boolean;
  requiresValidation?: boolean;
  idempotent?: boolean;
  outputs?: Array<{ key: string; mediaType: string; required?: boolean }>;
};

export function seedProject(name = "test-project"): string {
  const id = randomUUID();
  getDatabase().prepare("INSERT INTO projects (id,name,root_path) VALUES (?,?,?)").run(id, name, "C:/tmp/" + name);
  return id;
}

export function buildDefinition(input: { workflowId?: string; version?: string; title?: string; stages: SeedStage[] }): WorkflowDefinition {
  const stages = input.stages.map(stage => ({
    id: stage.id,
    title: stage.id,
    description: "",
    dependsOn: stage.dependsOn ?? [],
    permission: "artifact.write" as const,
    risk: stage.risk ?? ("read_only" as const),
    requiresApproval: stage.requiresApproval ?? false,
    idempotent: stage.idempotent ?? true,
    retryLimit: 2,
    requiresValidation: stage.requiresValidation ?? false,
    inputs: [],
    outputs: (stage.outputs ?? []).map(output => ({ key: output.key, mediaType: output.mediaType, required: output.required ?? true })),
    config: {}
  }));
  return {
    id: input.workflowId ?? "test.pipeline",
    version: input.version ?? "1.0.0",
    title: input.title ?? "Test Pipeline",
    description: "",
    domain: "test",
    stages
  } as WorkflowDefinition;
}

export function seedRun(input: { projectId: string; workflowId?: string; version?: string; title?: string; status?: string; stages: SeedStage[] }): { runId: string; definition: WorkflowDefinition } {
  const definition = buildDefinition(input);
  const runId = randomUUID();
  const now = new Date().toISOString();
  const db = getDatabase();
  db.prepare("INSERT INTO workflow_runs (id,project_id,workflow_id,workflow_version,title,status,definition_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(runId, input.projectId, definition.id, definition.version, input.title ?? definition.title, input.status ?? "queued", JSON.stringify(definition), now, now);
  const insert = db.prepare("INSERT INTO workflow_stages (id,run_id,stage_id,title,stage_order,status,definition_json,attempt,started_at,finished_at,error,validation_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  input.stages.forEach((stage, index) => {
    const stageDefinition = definition.stages.find(candidate => candidate.id === stage.id)!;
    insert.run(randomUUID(), runId, stage.id, stage.id, index, stage.status ?? "pending", JSON.stringify(stageDefinition), stage.attempt ?? 0,
      stage.startedAt ?? null, stage.finishedAt ?? null, stage.error ?? null,
      stage.validation === undefined || stage.validation === null ? null : JSON.stringify(stage.validation));
  });
  return { runId, definition };
}

export function seedArtifact(input: { runId: string; stageId: string; key?: string; sha256?: string; sizeBytes?: number; metadata?: Record<string, unknown> }): void {
  const sha256 = input.sha256 ?? "c".repeat(64);
  getDatabase().prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type,sha256,source_fingerprint,metadata_json,stage_config_hash,producer_version,size_bytes,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), input.runId, input.stageId, input.key ?? "main", "muxi-artifact://sha256/" + sha256, "video/mp4", sha256,
      "a".repeat(64), JSON.stringify(input.metadata ?? {}), "b".repeat(64), "1.0.0", input.sizeBytes ?? 10, new Date().toISOString());
}

export function artifactCacheKey(runId: string, stageId: string, key = "main") {
  return { runId, stageId, key, sourceFingerprint: "a".repeat(64), stageConfigHash: "b".repeat(64), producerVersion: "1.0.0" };
}

export function artifactObjectsRoot(userData: string): string {
  return path.join(userData, "artifacts", "workflows", "objects");
}
