import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";

export type RelocationStatus = "relocatable" | "outside_root" | "no_relative_path";

export interface RelocationEntry {
  assetId: string;
  oldPath: string;
  relativePath: string | null;
  status: RelocationStatus;
}

export interface RelocationPlan {
  projectId: string;
  oldRoot: string;
  newRoot: string;
  generatedAt: string;
  digest: string;
  entries: RelocationEntry[];
}

export interface RelocationResult {
  updated: number;
  skippedConflicts: number;
  missingAfterMove: number;
  outsideRoot: number;
}

function normalizeRoot(value: string): string {
  return path.resolve(value).replace(/[\\/]+$/, "");
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/** 判断素材是否在项目根目录内，返回相对路径；越界返回 null。 */
export function relativeToRoot(filePath: string, root: string): string | null {
  const resolvedRoot = normalizeRoot(root);
  const resolvedFile = path.resolve(filePath);
  const relative = path.relative(resolvedRoot, resolvedFile);
  if (!relative || path.isAbsolute(relative)) return null;
  // 不能用 relative.startsWith("..")：文件名 "..hidden.mp4" 是合法文件名，
  // 必须按路径段判断逃逸（".." 或 "../xxx"）。
  const segments = relative.split(path.sep);
  if (segments[0] === "..") return null;
  return relative;
}

function planDigest(plan: Omit<RelocationPlan, "digest" | "generatedAt">): string {
  const payload = {
    projectId: plan.projectId,
    oldRoot: plan.oldRoot,
    newRoot: plan.newRoot,
    entries: plan.entries.map((entry) => ({
      assetId: entry.assetId,
      oldPath: entry.oldPath,
      relativePath: entry.relativePath,
    })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * 只读预览：把项目内素材从旧根目录映射到新根目录。
 * 不做任何写入；磁盘上目标文件是否存在在执行时重新判定。
 */
export function planProjectRelocation(projectId: string, newRoot: string): RelocationPlan {
  const rootPath = newRoot.trim();
  if (!rootPath) throw new Error("目标工作目录不能为空");
  if (!fs.existsSync(rootPath)) throw new Error("目标目录不存在");
  if (!fs.statSync(rootPath).isDirectory()) throw new Error("目标路径不是目录");

  const db = getDatabase();
  const project = db.prepare("SELECT id, root_path FROM projects WHERE id = ?").get(projectId) as
    | { id: string; root_path: string }
    | undefined;
  if (!project) throw new Error(`项目不存在: ${projectId}`);

  const oldRoot = normalizeRoot(project.root_path);
  const normalizedNewRoot = normalizeRoot(rootPath);
  const rows = db.prepare(
    "SELECT id, source_path FROM assets WHERE project_id = ? ORDER BY id"
  ).all(projectId) as Array<{ id: string; source_path: string }>;

  const entries: RelocationEntry[] = rows.map((row) => {
    const relative = relativeToRoot(row.source_path, oldRoot);
    if (!relative) {
      return {
        assetId: row.id,
        oldPath: row.source_path,
        relativePath: null,
        status: "outside_root",
      };
    }
    return {
      assetId: row.id,
      oldPath: row.source_path,
      relativePath: relative,
      status: "relocatable",
    };
  });

  const base = {
    projectId,
    oldRoot,
    newRoot: normalizedNewRoot,
    entries,
  };
  return {
    ...base,
    generatedAt: new Date().toISOString(),
    digest: planDigest(base),
  };
}

/**
 * 显式执行迁移。按项目硬约束：执行前重算计划摘要并与传入摘要比对，
 * 全部读写包在一个 IMMEDIATE 事务里；摘要不符则一个文件都不改。
 */
export function applyProjectRelocation(projectId: string, plan: RelocationPlan): RelocationResult {
  const db = getDatabase();
  const fresh = planProjectRelocation(projectId, plan.newRoot);
  if (fresh.digest !== plan.digest) {
    throw new Error("迁移计划已过期（项目根目录或素材清单发生变化），请重新预览后再执行");
  }
  if (samePath(fresh.oldRoot, fresh.newRoot)) {
    throw new Error("新旧工作目录相同，无需迁移");
  }

  const result: RelocationResult = {
    updated: 0,
    skippedConflicts: 0,
    missingAfterMove: 0,
    outsideRoot: fresh.entries.filter((entry) => entry.status === "outside_root").length,
  };

  inImmediateTransaction(db, () => {
    // 重算后再次核对，保证事务内的读与写同一快照。
    const inside = planProjectRelocation(projectId, plan.newRoot);
    if (inside.digest !== plan.digest) {
      throw new Error("迁移计划在执行期间失效，已回滚");
    }

    const claimed = new Set<string>();
    for (const entry of inside.entries) {
      if (entry.status !== "relocatable" || !entry.relativePath) continue;
      const newPath = path.join(inside.newRoot, entry.relativePath);
      const key = newPath.toLowerCase();
      if (claimed.has(key)) {
        result.skippedConflicts += 1;
        continue;
      }
      claimed.add(key);
      const available = fs.existsSync(newPath) && fs.statSync(newPath).isFile();
      if (!available) result.missingAfterMove += 1;
      db.prepare(
        "UPDATE assets SET source_path = ?, availability_status = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
      ).run(newPath, available ? "available" : "missing", entry.assetId, projectId);
      result.updated += 1;
    }
  });

  return result;
}
