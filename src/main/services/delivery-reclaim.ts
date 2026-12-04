import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { app } from "electron";

import { DeliveryError } from "../edit-plan/errors";
import { getDatabase } from "../database/connection";
import { normalizePathForCompare } from "../edit-plan/errors";
import { operatorIdentity } from "./operator-identity";
import { sha256Hex } from "../edit-plan/canonical";
import { resolveJianyingDraftsDir } from "../workflows/short-drama-batch/jianying-adapter";
import { MAX_SCAN_ENTRIES, MUXI_DRAFT_PREFIX } from "./delivery-disk-usage";
import { pruneTrash, snapshotBeforeDelete, type SnapshotResult } from "./delivery-reclaim-trash";

/**
 * 可清理清单（SPEC-10 §25.116）。
 *
 * 清理是这个产品里最危险的操作：删错草稿不可逆，而「哪些能删」只有数据库知道。
 * 所以本轮**只产出清单，不实现删除**——先把「无引用」这件事证明出来，
 * 删除按钮与二次确认留到下一步（并且必须默认不勾选任何一项）。
 *
 * 「无引用」的判据只有一条：**磁盘上的路径没有任何数据库行指向它**。
 * - 草稿：不在 `draft_exports.draft_path` 里（且是我们自己的 `MUXI-` 前缀）；
 * - 成片：不在 `render_jobs.output_path` 里。
 *
 * 不做的判断（并写进 warnings）：
 * - 不猜「旧了就能删」——时间不是引用；
 * - 不跟进 `.muxi-workflow.json` 里记录的 workflowRunId（那条链路可能正在跑）。
 */

const MUXI_RENDER_DIR = "delivery";

export interface ReclaimItem {
  kind: "draft" | "render";
  path: string;
  bytes: number;
  reason: string;
}

export interface ReclaimReport {
  projectId: string;
  items: ReclaimItem[];
  /** 清单指纹：删除时必须原样带回来，防止「清单是旧的、删的是新的」竞态。 */
  token: string;
  totalBytes: number;
  /** 有引用、因此**不在**清单里的项数——用来证明清扫没有漏判。 */
  referenced: number;
  warnings: string[];
  at: string;
}

export interface FindReclaimableInput {
  projectId: string;
  now?: string;
  draftsRoot?: string;
  /** 只扫这些目录下的成片，默认 `<root>/renders/delivery`。 */
  rendersRoot?: string;
}

function treeBytes(target: string, maxEntries = MAX_SCAN_ENTRIES): { bytes: number; truncated: boolean } {
  let bytes = 0;
  let entries = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: target, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      entries += 1;
      if (entries > maxEntries) return { bytes, truncated: true };
      const full = path.join(current.dir, child.name);
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        if (current.depth + 1 <= 4) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      try {
        bytes += fs.statSync(full).size;
      } catch {
        continue;
      }
    }
  }
  return { bytes, truncated: false };
}

function referencedPaths(): { drafts: Set<string>; renders: Set<string> } {
  const db = getDatabase();
  const drafts = new Set<string>();
  const renders = new Set<string>();
  for (const row of db.prepare("SELECT draft_path FROM draft_exports").all() as unknown as Array<{ draft_path: string }>) {
    if (row.draft_path) drafts.add(normalizePathForCompare(row.draft_path));
  }
  for (const row of db.prepare("SELECT output_path FROM render_jobs").all() as unknown as Array<{ output_path: string }>) {
    if (row.output_path) renders.add(normalizePathForCompare(row.output_path));
  }
  return { drafts, renders };
}

function projectRootPath(projectId: string): string {
  const row = getDatabase()
    .prepare("SELECT root_path FROM projects WHERE id = ?")
    .get(projectId) as unknown as { root_path?: string } | undefined;
  if (!row?.root_path) throw new DeliveryError("project_missing", `项目不存在或没有根目录：${projectId}`);
  return row.root_path;
}

export function findReclaimable(input: FindReclaimableInput): ReclaimReport {
  const rootPath = projectRootPath(input.projectId);
  const references = referencedPaths();
  const warnings: string[] = [];
  const items: ReclaimItem[] = [];
  let referenced = 0;

  // 草稿：只认自己的前缀，且必须没有任何 draft_exports 指向它。
  const draftsRoot = input.draftsRoot ?? resolveJianyingDraftsDir();
  let draftNames: string[] = [];
  try {
    draftNames = fs.readdirSync(draftsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(MUXI_DRAFT_PREFIX))
      .map((entry) => entry.name);
  } catch {
    warnings.push("读不到剪映草稿目录：草稿未纳入清单");
  }
  for (const name of draftNames) {
    const full = path.join(draftsRoot, name);
    if (references.drafts.has(normalizePathForCompare(full))) {
      referenced += 1;
      continue;
    }
    const measured = treeBytes(full);
    if (measured.truncated) warnings.push(`草稿 ${name} 条目过多，字节数为下限值`);
    items.push({ kind: "draft", path: full, bytes: measured.bytes, reason: "没有 draft_exports 指向这个草稿目录" });
  }

  // 成片：只扫 delivery 目录，且必须没有任何 render_jobs 指向它。
  const rendersRoot = input.rendersRoot ?? path.join(rootPath, "renders", MUXI_RENDER_DIR);
  let renderFiles: string[] = [];
  const stack: string[] = [rendersRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      const full = path.join(current, child.name);
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!child.isFile()) continue;
      renderFiles.push(full);
    }
  }
  for (const full of renderFiles) {
    if (references.renders.has(normalizePathForCompare(full))) {
      referenced += 1;
      continue;
    }
    let bytes = 0;
    try {
      bytes = fs.statSync(full).size;
    } catch {
      continue;
    }
    items.push({ kind: "render", path: full, bytes, reason: "没有 render_jobs 指向这个成片文件" });
  }

  items.sort((left, right) => right.bytes - left.bytes);
  return {
    projectId: input.projectId,
    items,
    token: reclaimToken(items),
    totalBytes: items.reduce((sum, item) => sum + item.bytes, 0),
    referenced,
    warnings,
    at: input.now ?? new Date().toISOString(),
  };
}

/**
 * 清单指纹：对「类型 + 归一化路径 + 字节」排序后求 SHA-256。
 * 用户确认的必须是他看过的那份清单——路径集合或大小一变，指纹就变。
 */
export function reclaimToken(items: ReclaimItem[]): string {
  const lines = items
    .map((item) => `${item.kind}:${normalizePathForCompare(item.path)}:${item.bytes}`)
    .sort();
  return sha256Hex(lines.join("\n"));
}

export interface ReclaimRunInput {
  projectId: string;
  /** 来自 ReclaimReport.token。 */
  token: string;
  /** 用户逐项勾选的路径。 */
  paths: string[];
  now?: string;
  draftsRoot?: string;
  rendersRoot?: string;
  /** 删除前快照的落点；默认 `<userData>/reclaim-trash`。 */
  trashRoot?: string;
  /** 回收站保留份数；默认 10。 */
  trashKeep?: number;
  /** 谁按下的删除。缺省取主进程侧的操作者标识（§25.136）。 */
  requestedBy?: string;
}

export interface ReclaimRunResult {
  projectId: string;
  removed: Array<{ path: string; bytes: number }>;
  removedBytes: number;
  /** 请求里被拒绝的路径（不在清单内 / 清单已失效 / 快照失败 / 删除失败）。 */
  refused: Array<{ path: string; reason: string }>;
  /** 删除前的只读快照（草稿结构文件；成片不进快照）。 */
  snapshot: SnapshotResult | null;
  at: string;
}

/**
 * 执行清理（SPEC-10 §25.117）。三条闸门，任何一条不过都只拒绝、不删除：
 * 1. 重新算一遍清单，指纹必须与调用方带回的一致（清单可能已过期）；
 * 2. 只删**当前清单里存在**的路径（防止传入任意路径）；
 * 3. 逐项删除，单项失败只记 refused，不中断其它项。
 */
export function reclaimItems(input: ReclaimRunInput): ReclaimRunResult {
  const current = findReclaimable({
    projectId: input.projectId,
    draftsRoot: input.draftsRoot,
    rendersRoot: input.rendersRoot,
    now: input.now,
  });

  if (input.paths.length === 0) throw new DeliveryError("invalid_input", "没有选择要清理的项");
  if (input.token !== current.token) {
    throw new DeliveryError("stale_reclaim_list", "可清理清单已变化，请重新扫描后再确认");
  }
  // 同一份清单指纹只允许成功执行一次：重放同一 token 等于把已经删掉的路径再删一遍，
  // 而第二次的「审计」会声称删了同样的东西——那是假证据（§25.136）。
  const replay = getDatabase()
    .prepare("SELECT 1 AS seen FROM reclaim_records WHERE project_id = ? AND list_token = ? LIMIT 1")
    .get(input.projectId, input.token) as unknown as { seen: number } | undefined;
  if (replay) {
    throw new DeliveryError("stale_reclaim_list", "这份清单已经执行过一次清理，请重新扫描后再确认");
  }

  const allowed = new Map(current.items.map((item) => [normalizePathForCompare(item.path), item] as const));
  const removed: ReclaimRunResult["removed"] = [];
  const refused: ReclaimRunResult["refused"] = [];

  // 先快照、后删除：没有证据的删除比不删更糟（§25.119）。
  const selected = input.paths
    .map((requested) => allowed.get(normalizePathForCompare(requested)))
    .filter((item): item is ReclaimItem => item !== undefined);

  let snapshot: SnapshotResult | null = null;
  if (selected.length > 0) {
    try {
      snapshot = snapshotBeforeDelete({
        projectId: input.projectId,
        items: selected.map((item) => ({ kind: item.kind, path: item.path })),
        trashRoot: input.trashRoot ?? path.join(app.getPath("userData"), "reclaim-trash"),
        now: input.now,
      });
      pruneTrash({ trashRoot: snapshot.trashRoot, keep: input.trashKeep });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new DeliveryError("io_transient", message, { stage: "snapshot" });
    }
  }

  for (const requested of input.paths) {
    const key = normalizePathForCompare(requested);
    const item = allowed.get(key);
    if (!item) {
      refused.push({ path: requested, reason: "不在当前可清理清单内" });
      continue;
    }
    try {
      fs.rmSync(item.path, { recursive: item.kind === "draft", force: false });
      removed.push({ path: item.path, bytes: item.bytes });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      refused.push({ path: item.path, reason: `删除失败：${message}` });
    }
  }

  const at = input.now ?? new Date().toISOString();
  const record: ReclaimRecord = {
    id: randomUUID(),
    projectId: input.projectId,
    requestedBy: input.requestedBy?.trim() || operatorIdentity(),
    listToken: input.token,
    removedCount: removed.length,
    removedBytes: removed.reduce((sum, item) => sum + item.bytes, 0),
    removed,
    refused,
    createdAt: at,
  };

  // 审计：删了就在库里留一条。空操作不写——「没有删除任何项」不需要流水。
  if (removed.length > 0) recordReclaim(record);

  return {
    projectId: record.projectId,
    removed: record.removed,
    removedBytes: record.removedBytes,
    refused: record.refused,
    snapshot,
    at: record.createdAt,
  };
}

export interface ReclaimRecord {
  id: string;
  projectId: string;
  /** 执行这次删除的操作系统账户与主机（主进程取，渲染层伪造不了）。 */
  requestedBy: string;
  /** 用户确认的那份清单指纹（与 report.token 相同）。 */
  listToken: string;
  removedCount: number;
  removedBytes: number;
  removed: Array<{ path: string; bytes: number }>;
  refused: Array<{ path: string; reason: string }>;
  createdAt: string;
}

function recordReclaim(record: ReclaimRecord): void {
  getDatabase()
    .prepare(
      `INSERT INTO reclaim_records (id, project_id, requested_by, list_token, removed_count,
        removed_bytes, removed_json, refused_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.projectId,
      record.requestedBy,
      record.listToken,
      record.removedCount,
      record.removedBytes,
      JSON.stringify(record.removed),
      JSON.stringify(record.refused),
      record.createdAt,
    );
}

/** 最近若干次清理（新的在前）。`rowid` 兜住同一毫秒内的先后。 */
export function listReclaimRecords(projectId: string, limit = 20): ReclaimRecord[] {
  const size = Math.max(1, Math.min(200, Math.trunc(limit)));
  const rows = getDatabase()
    .prepare(
      `SELECT id, project_id, requested_by, list_token, removed_count, removed_bytes, removed_json,
              refused_json, created_at
         FROM reclaim_records WHERE project_id = ? ORDER BY rowid DESC LIMIT ?`,
    )
    .all(projectId, size) as unknown as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    requestedBy: String(row.requested_by ?? "unknown"),
    listToken: String(row.list_token),
    removedCount: Number(row.removed_count),
    removedBytes: Number(row.removed_bytes),
    removed: parseJsonArray<{ path: string; bytes: number }>(row.removed_json),
    refused: parseJsonArray<{ path: string; reason: string }>(row.refused_json),
    createdAt: String(row.created_at),
  }));
}

function parseJsonArray<T>(value: unknown): T[] {
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    // 审计数据坏了不该让历史接口整体失败：坏行按空处理，靠 removed_count 仍能看出发生过。
    return [];
  }
}
