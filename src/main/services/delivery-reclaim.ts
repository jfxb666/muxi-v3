import fs from "node:fs";
import path from "node:path";

import { DeliveryError } from "../edit-plan/errors";
import { getDatabase } from "../database/connection";
import { normalizePathForCompare } from "../edit-plan/errors";
import { resolveJianyingDraftsDir } from "../workflows/short-drama-batch/jianying-adapter";
import { MAX_SCAN_ENTRIES, MUXI_DRAFT_PREFIX } from "./delivery-disk-usage";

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
    totalBytes: items.reduce((sum, item) => sum + item.bytes, 0),
    referenced,
    warnings,
    at: input.now ?? new Date().toISOString(),
  };
}
