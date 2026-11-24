import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { randomUUID } from "node:crypto";
import type { RenderJobRow } from "./render-service";

/**
 * Workflow Stage ↔ Render Job 显式关联。
 *
 * 设计约束（对应交接文档 P1）：
 * - 关联是持久化、结构化的表记录（workflow_render_jobs），不是名称/时间戳/最近任务推测。
 * - 每条关联都带 project_id，且与 workflow run、render job 三方一致，严格隔离项目。
 * - 一个 render job 至多一条关联（render_job_id UNIQUE）。
 * - 重试/取消/暂停复用同一 render_jobs 行，关联天然保留；删除随外键级联。
 */

export interface WorkflowRenderContext {
  runId: string;
  /** 逻辑阶段 ID（workflow_stages.stage_id），与 API/调度器使用的 ID 一致。 */
  stageId: string;
  /** 可选幂等键：同 run+stage+key 的重复提交返回已有关联任务，不新建。 */
  idempotencyKey?: string;
}

export interface WorkflowRenderJobLink {
  id: string;
  projectId: string;
  workflowRunId: string;
  workflowStageId: string;
  stageKey: string;
  renderJobId: string;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRenderJobView {
  link: WorkflowRenderJobLink;
  job: RenderJobRow;
}

interface ResolvedContext {
  runRowId: string;
  stageRowId: string;
  stageKey: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function mapLinkRow(row: Record<string, unknown>): WorkflowRenderJobLink {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    workflowRunId: row.workflow_run_id as string,
    workflowStageId: row.workflow_stage_id as string,
    stageKey: row.stage_key as string,
    renderJobId: row.render_job_id as string,
    idempotencyKey: (row.idempotency_key as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/**
 * 校验 workflow 上下文：run 必须属于该项目，stage 必须属于该 run。
 * 返回内部行 ID（workflow_stages.id），供外键写入。
 */
export function resolveWorkflowRenderContext(projectId: string, context: WorkflowRenderContext): ResolvedContext {
  const db = getDatabase();
  const run = db.prepare("SELECT id, project_id FROM workflow_runs WHERE id = ?").get(context.runId) as
    | { id: string; project_id: string }
    | undefined;
  if (!run) throw new Error(`工作流运行不存在: ${context.runId}`);
  if (run.project_id !== projectId) throw new Error("工作流不属于当前项目");

  const stage = db.prepare("SELECT id, stage_id FROM workflow_stages WHERE run_id = ? AND stage_id = ?")
    .get(context.runId, context.stageId) as { id: string; stage_id: string } | undefined;
  if (!stage) throw new Error(`工作流阶段不存在: ${context.stageId}`);

  return { runRowId: run.id, stageRowId: stage.id, stageKey: stage.stage_id };
}

/**
 * 幂等提交：同 (run, stage, idempotencyKey) 已有关联时返回既有 render job，避免重复建任务。
 */
export function findIdempotentRenderJob(projectId: string, context: WorkflowRenderContext): RenderJobRow | null {
  if (!context.idempotencyKey) return null;
  const db = getDatabase();
  const row = db.prepare(
    `SELECT lj.render_job_id
       FROM workflow_render_jobs lj
       JOIN workflow_runs wr ON wr.id = lj.workflow_run_id
      WHERE lj.workflow_run_id = ? AND lj.stage_key = ? AND lj.idempotency_key = ? AND lj.project_id = ?
      LIMIT 1`
  ).get(context.runId, context.stageId, context.idempotencyKey, projectId) as { render_job_id: string } | undefined;
  if (!row) return null;
  const job = db.prepare("SELECT * FROM render_jobs WHERE id = ?").get(row.render_job_id) as RenderJobRow | undefined;
  return job ?? null;
}

/**
 * 在调用方事务内写入关联（调用方保证 render job 已插入）。
 * render_job_id 冲突（同一 job 重复关联）时静默保留首条记录。
 */
export function linkRenderJobInTransaction(
  db: ReturnType<typeof getDatabase>,
  input: { projectId: string; context: ResolvedContext & { idempotencyKey?: string }; renderJobId: string }
): WorkflowRenderJobLink {
  const existing = db.prepare("SELECT * FROM workflow_render_jobs WHERE render_job_id = ?")
    .get(input.renderJobId) as Record<string, unknown> | undefined;
  if (existing) return mapLinkRow(existing);
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO workflow_render_jobs
       (id, project_id, workflow_run_id, workflow_stage_id, stage_key, render_job_id, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.projectId,
    input.context.runRowId,
    input.context.stageRowId,
    input.context.stageKey,
    input.renderJobId,
    input.context.idempotencyKey ?? null,
    now,
    now
  );
  const row = db.prepare("SELECT * FROM workflow_render_jobs WHERE id = ?").get(id) as Record<string, unknown>;
  return mapLinkRow(row);
}

/**
 * 独立写入入口（供补偿/修复脚本使用）：校验三方一致后写入关联。
 */
export function linkRenderJob(input: {
  projectId: string;
  workflow: WorkflowRenderContext;
  renderJobId: string;
}): WorkflowRenderJobLink {
  const db = getDatabase();
  const job = db.prepare("SELECT id, project_id FROM render_jobs WHERE id = ?").get(input.renderJobId) as
    | { id: string; project_id: string }
    | undefined;
  if (!job) throw new Error(`渲染任务不存在: ${input.renderJobId}`);
  if (job.project_id !== input.projectId) throw new Error("渲染任务不属于当前项目");
  const context = resolveWorkflowRenderContext(input.projectId, input.workflow);
  return inImmediateTransaction(db, () =>
    linkRenderJobInTransaction(db, { projectId: input.projectId, context: { ...context, idempotencyKey: input.workflow.idempotencyKey }, renderJobId: input.renderJobId })
  );
}

/**
 * 正向查询：workflow run（可选 stage）→ 关联的 render jobs。
 * 严格按 project_id 过滤，跨项目数据一律不可见。
 */
export function listWorkflowRenderJobs(input: {
  projectId: string;
  runId: string;
  stageId?: string;
}): WorkflowRenderJobView[] {
  const db = getDatabase();
  const run = db.prepare("SELECT id FROM workflow_runs WHERE id = ? AND project_id = ?").get(input.runId, input.projectId);
  if (!run) return [];
  const rows = (
    input.stageId
      ? db.prepare(
          `SELECT lj.id AS link_id, lj.project_id, lj.workflow_run_id, lj.workflow_stage_id, lj.stage_key,
                  lj.idempotency_key, lj.created_at AS link_created_at, lj.updated_at AS link_updated_at, lj.render_job_id,
                  rj.*
             FROM workflow_render_jobs lj
             JOIN render_jobs rj ON rj.id = lj.render_job_id
            WHERE lj.project_id = ? AND lj.workflow_run_id = ? AND lj.stage_key = ?
            ORDER BY lj.created_at ASC, rj.created_at ASC`
        ).all(input.projectId, input.runId, input.stageId)
      : db.prepare(
          `SELECT lj.id AS link_id, lj.project_id, lj.workflow_run_id, lj.workflow_stage_id, lj.stage_key,
                  lj.idempotency_key, lj.created_at AS link_created_at, lj.updated_at AS link_updated_at, lj.render_job_id,
                  rj.*
             FROM workflow_render_jobs lj
             JOIN render_jobs rj ON rj.id = lj.render_job_id
            WHERE lj.project_id = ? AND lj.workflow_run_id = ?
            ORDER BY lj.created_at ASC, rj.created_at ASC`
        ).all(input.projectId, input.runId)
  ) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    link: {
      id: row.link_id as string,
      projectId: row.project_id as string,
      workflowRunId: row.workflow_run_id as string,
      workflowStageId: row.workflow_stage_id as string,
      stageKey: row.stage_key as string,
      renderJobId: row.render_job_id as string,
      idempotencyKey: (row.idempotency_key as string | null) ?? null,
      createdAt: row.link_created_at as string,
      updatedAt: row.link_updated_at as string,
    },
    job: row as unknown as RenderJobRow,
  }));
}

export interface WorkflowProvenance {
  linkId: string;
  workflowRunId: string;
  workflowStageId: string;
  stageKey: string;
  idempotencyKey: string | null;
  linkedAt: string;
  run: {
    id: string;
    projectId: string;
    title: string;
    status: string;
    workflowId: string;
    workflowVersion: string;
  };
  stage: {
    rowId: string;
    stageKey: string;
    title: string;
    status: string;
    attempt: number;
  };
}

/**
 * 反向查询：render job → 来源 workflow run/stage。
 * projectId 不匹配或无关联时返回 null（历史任务）。
 */
export function getWorkflowLinkForRenderJob(projectId: string, renderJobId: string): WorkflowProvenance | null {
  const db = getDatabase();
  const job = db.prepare("SELECT project_id FROM render_jobs WHERE id = ?").get(renderJobId) as
    | { project_id: string }
    | undefined;
  if (!job || job.project_id !== projectId) return null;
  const row = db.prepare(
    `SELECT lj.id AS link_id, lj.workflow_run_id, lj.workflow_stage_id, lj.stage_key, lj.idempotency_key,
            lj.created_at AS link_created_at,
            wr.id AS run_id, wr.project_id AS run_project_id, wr.title AS run_title, wr.status AS run_status,
            wr.workflow_id, wr.workflow_version,
            ws.id AS stage_row_id, ws.stage_id AS stage_stage_id, ws.title AS stage_title, ws.status AS stage_status, ws.attempt
       FROM workflow_render_jobs lj
       JOIN workflow_runs wr ON wr.id = lj.workflow_run_id
       JOIN workflow_stages ws ON ws.id = lj.workflow_stage_id
      WHERE lj.render_job_id = ? AND lj.project_id = ?
      LIMIT 1`
  ).get(renderJobId, projectId) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.run_project_id !== projectId) return null;
  return {
    linkId: row.link_id as string,
    workflowRunId: row.workflow_run_id as string,
    workflowStageId: row.workflow_stage_id as string,
    stageKey: row.stage_key as string,
    idempotencyKey: (row.idempotency_key as string | null) ?? null,
    linkedAt: row.link_created_at as string,
    run: {
      id: row.run_id as string,
      projectId: row.run_project_id as string,
      title: row.run_title as string,
      status: row.run_status as string,
      workflowId: row.workflow_id as string,
      workflowVersion: row.workflow_version as string,
    },
    stage: {
      rowId: row.stage_row_id as string,
      stageKey: row.stage_stage_id as string,
      title: row.stage_title as string,
      status: row.stage_status as string,
      attempt: row.attempt as number,
    },
  };
}
