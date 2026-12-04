import fs from "node:fs";
import path from "node:path";
import { DeliveryError } from "../edit-plan/errors";

/**
 * 删除前的只读快照（SPEC-10 §25.119）。
 *
 * 草稿一旦删掉无法回滚，加密的 `draft_content.json` 也不能靠我们重建。能做的最
 * 低限度体面是：删之前把**可读的那几个文件**复制到 `<userData>/reclaim-trash/`
 * 下，用户真删错时至少能看清自己删了什么、草稿库里原本有什么结构。
 *
 * 三点克制：
 *
 * 1. 不复制媒体。草稿目录里可能有几百 MB 的素材副本，复制它们会把「清理」变成
 *    「占用翻倍」；快照只留 JSON 侧车与时间线描述文件。
 * 2. 不承诺恢复。快照是给人看的证据，不是可回写的备份——加密草稿写不回去。
 * 3. 快照失败就**不删**。没有证据的删除比不删更糟。
 */

/** 草稿目录里值得留档的文件：结构、元数据、我们自己的侧车。 */
const SNAPSHOT_FILES = ["draft_content.json", "draft_meta_info.json", ".muxi-workflow.json"] as const;

export const DEFAULT_TRASH_KEEP = 10;

export interface SnapshotItem {
  kind: "draft" | "render";
  path: string;
}

export interface SnapshotKept {
  path: string;
  copyPath: string;
  bytes: number;
}

export interface SnapshotSkipped {
  path: string;
  reason: string;
}

export interface SnapshotResult {
  trashRoot: string;
  kept: SnapshotKept[];
  skipped: SnapshotSkipped[];
  bytes: number;
}

function stampOf(now: string): string {
  const digits = now.replace(/[^0-9]/g, "").slice(0, 14);
  return digits.length === 14 ? digits : String(Date.now());
}

function sizeOf(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/**
 * 把待删草稿里的结构文件复制到回收站目录。
 *
 * 成片不进快照：体积大，且能从 CEP 重渲——把它们也复制一份，等于用两倍磁盘换
 * 一个本来就能再生的东西。
 */
export function snapshotBeforeDelete(input: {
  projectId: string;
  items: SnapshotItem[];
  trashRoot: string;
  now?: string;
}): SnapshotResult {
  const now = input.now ?? new Date().toISOString();
  const root = path.join(input.trashRoot, `${stampOf(now)}-${input.projectId.slice(0, 8)}`);
  const kept: SnapshotKept[] = [];
  const skipped: SnapshotSkipped[] = [];

  for (const item of input.items) {
    if (item.kind === "render") {
      skipped.push({ path: item.path, reason: "成片不进快照（可由 CEP 重渲）" });
      continue;
    }

    const name = path.basename(item.path);
    let copied = 0;
    for (const file of SNAPSHOT_FILES) {
      const source = path.join(item.path, file);
      if (!fs.existsSync(source)) continue;
      const targetDir = path.join(root, name);
      const target = path.join(targetDir, file);
      try {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(source, target);
        copied += sizeOf(target);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new DeliveryError("io_transient", `删除前快照失败：${message}`, { path: source });
      }
    }

    if (copied === 0) {
      skipped.push({ path: item.path, reason: "目录里没有可留档的结构文件" });
      continue;
    }
    kept.push({ path: item.path, copyPath: path.join(root, name), bytes: copied });
  }

  return {
    trashRoot: root,
    kept,
    skipped,
    bytes: kept.reduce((sum, item) => sum + item.bytes, 0),
  };
}

export interface TrashRetentionResult {
  removed: string[];
  kept: string[];
}

/**
 * 回收站自身也要有上限：只保留最近 `keep` 份快照目录，更早的（且确实是我们建的）
 * 才删。目录名不是 `YYYYmmddHHMMSS-` 前缀的一律不动——那不是我们放的。
 */
export function pruneTrash(input: {
  trashRoot: string;
  keep?: number;
}): TrashRetentionResult {
  const keep = Math.max(1, Math.floor(input.keep ?? DEFAULT_TRASH_KEEP));
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(input.trashRoot).filter((name) => /^\d{14}-/.test(name));
  } catch {
    return { removed: [], kept: [] };
  }

  const sorted = entries.sort((left, right) => (left < right ? 1 : left > right ? -1 : 0));
  const stale = sorted.slice(keep);
  const removed: string[] = [];
  for (const name of stale) {
    const full = path.join(input.trashRoot, name);
    try {
      fs.rmSync(full, { recursive: true, force: false });
      removed.push(full);
    } catch {
      // 删不掉就留着：清理回收站失败不该影响主流程。
    }
  }
  return { removed, kept: sorted.slice(0, keep).map((name) => path.join(input.trashRoot, name)) };
}
