import fs from "node:fs";
import { policyBench, type BenchSpec, type PolicyBench } from "../../shared/policy-bench";
import { overlayBindingBench, unregisteredOverlays, type OverlayBindingBench, type UnregisteredOverlay } from "../../shared/overlay-bench";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { directorySize, formatBytes } from "./directory-size";

/**
 * 交付数据的自洽审计。
 *
 * 前面的守卫都在防「写入出错」，这里检查的是**已经落库的数据彼此是否说得通**：
 *
 * - 已取消的任务却挂着产物行：`settle()` 在取消时整段跳过，如果回填没带状态谓词就会这样，
 *   聚合视图会同时显示「已取消」与「有成片」；
 * - 已完成的任务两个子行都为空：用户看到「已完成」却点不到任何东西；
 * - 子行 id 指向不存在的记录：删库/手工改动之后留下的悬空引用。
 *
 * 只读、不修改数据。发现不一致时如实报出来，由上层决定要不要修——审计工具自己动手
 * 修补数据，是另一种谎言。
 */

export type DeliveryInconsistencyKind =
  | "cancelled_with_artifact"
  | "succeeded_without_artifact"
  | "dangling_reference"
  | "plan_source_missing"
  | "plan_draft_orphan"
  | "mp4_output_missing"
  | "draft_failed_orphan"
  | "mp4_orphan"
  | "plan_superseded_broken";

/**
 * 一条计划级问题：`jobId` 为空串。
 *
 * 计划是任务的上游，它的素材丢了跟「某个任务的行状态矛盾」不是同一层。放在同一个列表里是因为
 * 用户要的是「现在有什么不对」这一张清单；分成两个面板，等于让用户自己拼。
 */
export interface PlanSourceIssue {
  kind: "plan_source_missing";
  jobId: "";
  editPlanId: string;
  target: "";
  detail: string;
}

export interface DeliveryInconsistency {
  kind: DeliveryInconsistencyKind;
  jobId: string;
  editPlanId: string;
  target: string;
  detail: string;
  /** 这一条指向的磁盘位置（草稿目录 / 成片文件）；没有就是 undefined（§26.72）。 */
  path?: string;
  /** 该位置占用的字节数与文件数（只有草稿目录能算，§26.73）。 */
  bytes?: number;
  files?: number;
}

export interface DeliveryAuditResult {
  checked: number;
  /** 参与「孤儿草稿」检查的草稿行数。 */
  draftsChecked: number;
  /** 参与「成片文件还在不在」检查的任务数。 */
  rendersChecked: number;
  /** 参与素材检查的可交付计划数（validated / locked）。 */
  plansChecked: number;
  /** 待定口径的实测：片尾占比、模板缺口（§26.82）。 */
  policy: PolicyBench;
  /** 片尾/模板绑定里有多少条素材没登记（§26.83）。 */
  overlays: OverlayBindingBench;
  /** 没登记的绑定明细（最多 20 条，§26.84）。 */
  overlayIssues: UnregisteredOverlay[];
  /** 失败草稿残留合计（字节）；`truncated: true` 表示至少这么多（§26.71）。 */
  failedDraftBytes: number;
  /** 旧版本草稿目录合计（字节，§26.73）。 */
  orphanDraftBytes: number;
  /** 旧版本成片合计（字节，§26.75）。 */
  orphanMp4Bytes: number;
  failedDraftTruncated: boolean;
  issues: DeliveryInconsistency[];
}

interface JobRow {
  id: string;
  edit_plan_id: string;
  target: string;
  status: string;
  render_job_id: string | null;
  draft_export_id: string | null;
  checks_json: string | null;
}

function planStatus(editPlanId: string): string | null {
  const row = getDatabase().prepare("SELECT status FROM edit_plans WHERE id = ?").get(editPlanId) as
    | { status: string }
    | undefined;
  return row?.status ?? null;
}

function planVersion(editPlanId: string): number | null {
  const row = getDatabase().prepare("SELECT plan_version FROM edit_plans WHERE id = ?").get(editPlanId) as
    | { plan_version: number }
    | undefined;
  return row?.plan_version ?? null;
}

/** 单个文件的字节数；读不到按 0 计（宁可低估，不编数字）。 */
function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** 从终态 facts 里取出「失败时草稿目录」；没有就返回 null。 */
function failedDraftPath(checksJson: string | null): string | null {
  if (!checksJson) return null;
  let parsed: { facts?: { errorDetails?: { draftPath?: unknown } } };
  try {
    parsed = JSON.parse(checksJson) as typeof parsed;
  } catch {
    return null;
  }
  const draftPath = parsed.facts?.errorDetails?.draftPath;
  return typeof draftPath === "string" && draftPath !== "" ? draftPath : null;
}

export function auditDeliveryJobs(input: { projectId?: string } = {}): DeliveryAuditResult {
  const db = getDatabase();
  const rows = (
    input.projectId
      ? db
          .prepare(
            "SELECT id, edit_plan_id, target, status, render_job_id, draft_export_id, checks_json FROM delivery_jobs WHERE project_id = ?"
          )
          .all(input.projectId)
      : db.prepare("SELECT id, edit_plan_id, target, status, render_job_id, draft_export_id, checks_json FROM delivery_jobs").all()
  ) as unknown as JobRow[];

  const issues: DeliveryInconsistency[] = [];
  let rendersChecked = 0;
  let failedDraftBytes = 0;
  let failedDraftTruncated = false;
  let orphanBytes = 0;
  let orphanMp4Bytes = 0;
  const push = (row: JobRow, kind: DeliveryInconsistencyKind, detail: string, diskPath?: string) =>
    issues.push({
      kind,
      jobId: row.id,
      editPlanId: row.edit_plan_id,
      target: row.target,
      detail,
      ...(diskPath ? { path: diskPath } : {}),
    });

  for (const row of rows) {
    const hasArtifact = Boolean(row.render_job_id || row.draft_export_id);

    if (row.status === "cancelled" && hasArtifact) {
      push(row, "cancelled_with_artifact", `已取消却挂着产物：render_job_id=${row.render_job_id ?? "null"} / draft_export_id=${row.draft_export_id ?? "null"}`);
    }
    if (row.status === "succeeded" && !hasArtifact) {
      push(row, "succeeded_without_artifact", "已完成但没有任何产物行，用户点不到成片或草稿");
    }
    if (row.render_job_id) {
      const exists = db.prepare("SELECT 1 AS ok FROM render_jobs WHERE id = ?").get(row.render_job_id);
      if (!exists) push(row, "dangling_reference", `render_job_id=${row.render_job_id} 在 render_jobs 里不存在`);
      else if (row.status === "succeeded") {
        // 任务说成了，但成片文件被清掉/挪走：界面会照常显示「已完成」（§26.50）。
        const output = db.prepare("SELECT output_path FROM render_jobs WHERE id = ?").get(row.render_job_id) as
          | { output_path: string }
          | undefined;
        if (output && !fs.existsSync(output.output_path)) {
          rendersChecked += 1;
          push(row, "mp4_output_missing", `成片文件不在磁盘上：${output.output_path}`, path.dirname(output.output_path));
        } else if (output && planStatus(row.edit_plan_id) === "superseded") {
          // 计划已被新版本取代，成片却还留着：谁也点不到它，但占着磁盘（§26.75）。
          const size = fileSize(output.output_path);
          orphanMp4Bytes += size;
          issues.push({
            kind: "mp4_orphan",
            jobId: row.id,
            editPlanId: row.edit_plan_id,
            target: row.target,
            detail: `计划 v${planVersion(row.edit_plan_id) ?? "?"} 已被取代，但它渲染出的成片还在：${output.output_path}（${formatBytes(size)}）`,
            path: output.output_path,
            bytes: size,
            files: 1,
          });
        }
      }
    }
    // 结构自查失败时草稿目录是留着的：它占空间、剪映里还会多一份打不开的草稿（§26.70）。
    if (row.status === "failed" && row.target === "jianying") {
      const failedDraft = failedDraftPath(row.checks_json);
      if (failedDraft && fs.existsSync(failedDraft)) {
        const size = directorySize(failedDraft);
        failedDraftBytes += size.bytes;
        if (size.truncated) failedDraftTruncated = true;
        issues.push({
          kind: "draft_failed_orphan",
          jobId: row.id,
          editPlanId: row.edit_plan_id,
          target: row.target,
          detail: `失败时留下的草稿目录还在：${failedDraft}（${formatBytes(size.bytes)}${size.truncated ? "，至少" : ""}，${size.files} 个文件）`,
          path: failedDraft,
          bytes: size.bytes,
          files: size.files,
        });
      }
    }
    if (row.draft_export_id) {
      const exists = db.prepare("SELECT 1 AS ok FROM draft_exports WHERE id = ?").get(row.draft_export_id);
      if (!exists) push(row, "dangling_reference", `draft_export_id=${row.draft_export_id} 在 draft_exports 里不存在`);
    }
  }

  const drafts = orphanDrafts(input.projectId);
  for (const draft of drafts) {
    const size = directorySize(draft.draftPath);
    orphanBytes += size.bytes;
    issues.push({
      kind: "plan_draft_orphan",
      jobId: "",
      editPlanId: draft.editPlanId,
      target: "",
      detail: `计划 v${draft.planVersion} 已被取代，但它生成的草稿目录还在：${draft.draftName}（${draft.timelineCount} 条时间线，${formatBytes(size.bytes)}）`,
      path: draft.draftPath,
      bytes: size.bytes,
      files: size.files,
    });
  }

  // 取代关系是双向的唯一事实：`status = superseded` 与「有人 supersedes 了它」必须同时成立。
  // 正常流程里两者由同一条事务写入，一旦只剩一半，说明版本链断了（§26.90）。
  for (const broken of brokenSupersedes(input.projectId)) {
    issues.push({
      kind: "plan_superseded_broken",
      jobId: "",
      editPlanId: broken.planId,
      target: "",
      detail: broken.hasSuccessor
        ? `计划 v${broken.planVersion} 仍被标成已被取代，但状态不是 superseded（交付入口会把它当成可用版本）`
        : `计划 v${broken.planVersion} 标成已被取代，却找不到取代它的新版本（版本链断了）`,
    });
  }

  const plans = planSources(input.projectId);
  for (const plan of plans) {
    for (const relPath of plan.missing) {
      issues.push({
        kind: "plan_source_missing",
        jobId: "",
        editPlanId: plan.planId,
        target: "",
        detail: `计划 v${plan.planVersion} 引用的素材已不在磁盘上：${relPath}`,
      });
    }
  }

  return {
    checked: rows.length,
    draftsChecked: drafts.length,
    rendersChecked,
    plansChecked: plans.length,
    policy: policyBench(planSpecs(input.projectId)),
    overlays: overlayBindingBench(db, input.projectId),
    overlayIssues: unregisteredOverlays(db, input.projectId),
    failedDraftBytes,
    failedDraftTruncated,
    orphanDraftBytes: orphanBytes,
    orphanMp4Bytes,
    issues,
  };
}


/**
 * 属于「已被取代」版本的草稿目录（SPEC-10 §26.49）。
 *
 * 同一方案重新生成之后，旧版本的草稿目录不会自动消失：`draft_exports` 只记路径，
 * 没人回收。目录占着磁盘、还会让用户在剪映里看到两个同名近似的草稿。
 *
 * 只报不删：删目录是破坏性动作，必须由人确认。目录已经不在了就不报——那不是「孤儿」，
 * 那是已经被清理过。
 */
export interface OrphanDraft {
  draftExportId: string;
  editPlanId: string;
  planVersion: number;
  draftName: string;
  draftPath: string;
  timelineCount: number;
}

export function orphanDrafts(projectId?: string): OrphanDraft[] {
  const db = getDatabase();
  const sql = [
    "SELECT d.id, d.edit_plan_id, d.draft_name, d.draft_path, d.timeline_count, p.plan_version",
    "FROM draft_exports d",
    "INNER JOIN edit_plans p ON p.id = d.edit_plan_id",
    projectId ? "WHERE p.status = 'superseded' AND d.project_id = ?" : "WHERE p.status = 'superseded'",
    "ORDER BY p.plan_version ASC",
  ].join(" ");
  const rows = (projectId ? db.prepare(sql).all(projectId) : db.prepare(sql).all()) as unknown as Array<{
    id: string;
    edit_plan_id: string;
    draft_name: string;
    draft_path: string;
    timeline_count: number;
    plan_version: number;
  }>;
  return rows
    .filter((row) => fs.existsSync(row.draft_path))
    .map((row) => ({
      draftExportId: row.id,
      editPlanId: row.edit_plan_id,
      planVersion: row.plan_version,
      draftName: row.draft_name,
      draftPath: row.draft_path,
      timelineCount: row.timeline_count,
    }));
}
interface PlanRow {
  id: string;
  plan_version: number;
  spec_json: string;
  root_path: string | null;
}

interface PlanSources {
  planId: string;
  planVersion: number;
  missing: string[];
}

/**
 * 可交付计划引用的素材是否还在磁盘上。
 *
 * `source_material` 只在创建与校验那一刻跑过：素材被人挪走、清盘、换机之后，计划本身没有重新
 * 校验，界面上仍然是「校验通过」，直到点「开始交付」才在端口里炸。这条审计让它在自检里露出来。
 *
 * 只做存在性检查，不做哈希：审计是用户随时点的按钮，把整个项目的素材重算一遍哈希会让它从
 * 「顺手看一眼」变成「去泡杯茶」。哈希不一致由交付时的 `source_hash` 拦。
 */
function planSpecs(projectId?: string): BenchSpec[] {
  const db = getDatabase();
  const query = `SELECT p.spec_json FROM edit_plans p WHERE p.status IN ('validated', 'locked')${projectId ? " AND p.project_id = ?" : ""}`;
  const rows = (projectId ? db.prepare(query).all(projectId) : db.prepare(query).all()) as unknown as Array<{ spec_json: string }>;
  return rows.flatMap((row) => {
    try {
      return [JSON.parse(row.spec_json) as BenchSpec];
    } catch {
      return [];
    }
  });
}

interface BrokenSupersede {
  planId: string;
  planVersion: number;
  hasSuccessor: boolean;
}

/**
 * 版本链的两半对不上（§26.90）。
 *
 * `superseded` 有两个来源：写入时落库的状态（revise 里那条 UPDATE）与读取时的派生判断
 * （`supersededIds`）。两半由同一条事务写入，所以正常情况下永远一致；一旦只剩一半，
 * 界面会显示「已取代」但 `isHead` 为真、或者反过来——用户看到的自相矛盾比数据脏更糟。
 *
 * 两种破法都要报：有后继却没标（交付入口会当成可用版本）／标了却没后继（链断了，找不到是谁取代的）。
 */
function brokenSupersedes(projectId?: string): BrokenSupersede[] {
  const db = getDatabase();
  const where = projectId ? "WHERE p.project_id = ?" : "";
  const args = projectId ? [projectId] : [];
  const rows = db
    .prepare(
      [
        "SELECT p.id AS id, p.plan_version AS plan_version, p.status AS status,",
        "       EXISTS (SELECT 1 FROM edit_plans s WHERE s.supersedes_plan_id = p.id) AS has_successor",
        "  FROM edit_plans p",
        where,
        " ORDER BY p.plan_version ASC, p.id ASC",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .all(...(args as string[])) as unknown as Array<{
    id: string;
    plan_version: number;
    status: string;
    has_successor: number;
  }>;
  const broken: BrokenSupersede[] = [];
  for (const row of rows) {
    const hasSuccessor = row.has_successor === 1;
    const marked = row.status === "superseded";
    if (hasSuccessor !== marked) {
      broken.push({ planId: row.id, planVersion: row.plan_version, hasSuccessor });
    }
  }
  return broken;
}

function planSources(projectId?: string): PlanSources[] {
  const db = getDatabase();
  const query = `SELECT p.id, p.plan_version, p.spec_json, pr.root_path
     FROM edit_plans p JOIN projects pr ON pr.id = p.project_id
     WHERE p.status IN ('validated', 'locked')${projectId ? " AND p.project_id = ?" : ""}
     ORDER BY p.updated_at DESC`;
  const rows = (projectId ? db.prepare(query).all(projectId) : db.prepare(query).all()) as unknown as PlanRow[];

  return rows.map((row) => {
    const relPaths = readSourcePaths(row.spec_json);
    const root = row.root_path;
    const missing = root
      ? relPaths.filter((relPath) => !fs.existsSync(path.join(root, relPath)))
      : relPaths;
    return { planId: row.id, planVersion: row.plan_version, missing };
  });
}

function readSourcePaths(specJson: string): string[] {
  try {
    const spec = JSON.parse(specJson) as {
      sources?: Array<{ relPath?: unknown }>;
      outro?: { relPath?: unknown } | null;
      template?: { relPath?: unknown } | null;
    };
    // 片尾/模板是独立轨，素材不在 sources 里（§26.96）：只读 sources 时
    // 自检说「素材都在」，而交付会在写草稿前失败。
    const candidates = [
      ...(spec.sources ?? []).map((source) => source.relPath),
      spec.outro?.relPath,
      spec.template?.relPath,
    ];
    const paths = candidates.filter((relPath): relPath is string => typeof relPath === "string" && relPath.length > 0);
    return [...new Set(paths)];
  } catch {
    // 存了却解析不出来，比「素材丢了」更值得说：当作全部缺失，让这条计划出现在清单里。
    return ["<规格无法解析>"];
  }
}
