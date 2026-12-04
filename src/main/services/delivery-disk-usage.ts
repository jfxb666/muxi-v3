import fs from "node:fs";
import path from "node:path";

import { DeliveryError } from "../edit-plan/errors";
import { getDatabase, getDatabasePath } from "../database/connection";
import { resolveJianyingDraftsDir } from "../workflows/short-drama-batch/jianying-adapter";

/**
 * 交付产物的磁盘占用（SPEC-10 §25.115）。
 *
 * 「越跑越满」是这类产品最容易被忽视的失败模式：每次交付都在同一块盘上多写一份
 * 成品、一份媒体拷贝、一份草稿。以前只能靠用户自己看资源管理器。这里把它量成
 * 三个数字——成品、草稿、数据库——并明确各自扫的是哪个目录。
 *
 * 三条约束：
 * 1. **只扫、不删**（删除是 §12 那套恢复流程与用户手动清理的事）；
 * 2. **有界扫描**：深度与条目数都设上限，避免用户把素材堆在 renders 下层时把主
 *    进程卡住；
 * 3. **坏路径不致命**：读不到的目录记 0 并在 `warnings` 里说明，不要把整个面板
 *    变成一片红。
 */

/** 递归扫描的深度上限（renders/<batch>/<file> 只需 2 层，留余量）。 */
export const MAX_SCAN_DEPTH = 4;
/** 单目录树最多统计的条目数。 */
export const MAX_SCAN_ENTRIES = 5_000;
/** MUXI 写入的草稿目录统一前缀（`jianying-adapter` 生成 `MUXI-…`）。 */
export const MUXI_DRAFT_PREFIX = "MUXI-";

export interface DiskUsageArea {
  /** 扫描的绝对路径。 */
  path: string;
  bytes: number;
  files: number;
  /** 是否因为不存在/不可读而没扫到（此时 bytes/files 记 0）。 */
  missing: boolean;
}

export interface DiskUsageReport {
  projectId: string;
  renders: DiskUsageArea;
  /** 只统计 MUXI 自己建的草稿目录，不把用户其它草稿算进来。 */
  drafts: DiskUsageArea & { drafts: number };
  databaseBytes: number;
  totalBytes: number;
  warnings: string[];
  at: string;
}

interface WalkResult {
  bytes: number;
  files: number;
  truncated: boolean;
}

function walk(root: string, options: { maxDepth: number; maxEntries: number }): WalkResult {
  const result: WalkResult = { bytes: 0, files: 0, truncated: false };
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let entries = 0;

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
      if (entries > options.maxEntries) {
        result.truncated = true;
        return result;
      }
      const full = path.join(current.dir, child.name);
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        if (current.depth + 1 <= options.maxDepth) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!child.isFile()) continue;
      try {
        const stat = fs.statSync(full);
        result.bytes += stat.size;
        result.files += 1;
      } catch {
        continue;
      }
    }
  }

  return result;
}

function area(root: string, warnings: string[], label: string, maxEntries = MAX_SCAN_ENTRIES): DiskUsageArea {
  const walked = walk(root, { maxDepth: MAX_SCAN_DEPTH, maxEntries });
  if (walked.truncated) warnings.push(`${label} 目录条目超过 ${maxEntries}，占用为下限值`);
  const missing = walked.files === 0;
  return { path: root, bytes: walked.bytes, files: walked.files, missing };
}

/** 数据库主文件 + WAL/SHM 的实际占用；`file` 可注入，便于在没有真实库的用例里验证。 */
export function databaseBytes(file: string = getDatabasePath()): number {
  let total = 0;
  for (const candidate of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) total += stat.size;
    } catch {
      continue;
    }
  }
  return total;
}

function projectRootPath(projectId: string): string {
  const row = getDatabase()
    .prepare("SELECT root_path FROM projects WHERE id = ?")
    .get(projectId) as unknown as { root_path?: string } | undefined;
  const rootPath = row?.root_path;
  if (!rootPath) throw new DeliveryError("project_missing", `项目不存在或没有根目录：${projectId}`);
  return rootPath;
}

export interface MeasureDiskUsageInput {
  projectId: string;
  now?: string;
  /** 草稿根目录，默认按平台解析；注入是为了让用例不去扫用户真实草稿库。 */
  draftsRoot?: string;
  /** 数据库文件路径，默认取当前连接。 */
  databasePath?: string;
  /** 条目上限，默认 MAX_SCAN_ENTRIES；注入是为了让用例用少量文件验超限分支。 */
  maxEntries?: number;
}

export function measureDiskUsage(input: MeasureDiskUsageInput): DiskUsageReport {
  const rootPath = projectRootPath(input.projectId);
  const warnings: string[] = [];

  const renders = area(path.join(rootPath, "renders"), warnings, "成品", input.maxEntries);

  // 草稿：只扫 MUXI 自己的目录，避免把用户剪映里的其它工程算成我们的占用。
  const draftsRoot = input.draftsRoot ?? resolveJianyingDraftsDir();
  const drafts: DiskUsageReport["drafts"] = { path: draftsRoot, bytes: 0, files: 0, drafts: 0, missing: true };
  let names: string[] = [];
  try {
    names = fs.readdirSync(draftsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(MUXI_DRAFT_PREFIX))
      .map((entry) => entry.name);
  } catch {
    warnings.push("读不到剪映草稿目录：草稿占用未计入");
  }
  for (const name of names) {
    const walked = walk(path.join(draftsRoot, name), { maxDepth: MAX_SCAN_DEPTH, maxEntries: input.maxEntries ?? MAX_SCAN_ENTRIES });
    if (walked.truncated) warnings.push(`草稿 ${name} 条目超过 ${input.maxEntries ?? MAX_SCAN_ENTRIES}，占用为下限值`);
    drafts.bytes += walked.bytes;
    drafts.files += walked.files;
    drafts.drafts += 1;
  }
  drafts.missing = drafts.drafts === 0;

  const dbBytes = databaseBytes(input.databasePath);
  return {
    projectId: input.projectId,
    renders,
    drafts,
    databaseBytes: dbBytes,
    totalBytes: renders.bytes + drafts.bytes + dbBytes,
    warnings,
    at: input.now ?? new Date().toISOString(),
  };
}
