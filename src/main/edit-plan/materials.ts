import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { DeliveryError } from "./errors";
import type { MaterialProbe, MaterialResolver } from "./validate";

/**
 * SPEC-10 L3：素材事实源。
 *
 * 走"磁盘 + assets 表"而不是每次 ffprobe：探测结果在导入时已落库，
 * 交付校验只需要确认"文件还在、内容没变、登记的时长/分辨率仍可信"。
 */

function streamSha256(absolutePath: string): string | null {
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  let fd: number | null = null;
  try {
    fd = openSync(absolutePath, "r");
    const hash = createHash("sha256");
    let position = 0;
    for (;;) {
      const bytes = readSync(fd, chunk, 0, chunk.length, position);
      if (bytes <= 0) break;
      hash.update(chunk.subarray(0, bytes));
      position += bytes;
    }
    return hash.digest("hex");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* 关闭失败不改变结论，哈希已经算完或已失败 */
      }
    }
  }
}

interface AssetProbeRow {
  duration_ms: number | null;
  width: number | null;
  height: number | null;
}

export function createAssetMaterialResolver(projectId: string): MaterialResolver {
  const db = getDatabase();
  const project = db.prepare("SELECT root_path FROM projects WHERE id = ?").get(projectId) as
    | { root_path: string }
    | undefined;
  if (!project) throw new DeliveryError("project_missing", `项目不存在：${projectId}`);

  return {
    resolve(relPath: string): MaterialProbe | null {
      const absolutePath = path.isAbsolute(relPath) ? relPath : path.join(project.root_path, relPath);
      if (!existsSync(absolutePath)) return null;
      try {
        return { relPath, absolutePath, sizeBytes: statSync(absolutePath).size };
      } catch {
        return null;
      }
    },
    sha256(absolutePath: string): string | null {
      return existsSync(absolutePath) ? streamSha256(absolutePath) : null;
    },
    probe(absolutePath: string) {
      // 数据库里可能存正斜杠或反斜杠，两种写法都要命中。
      const variants = [absolutePath, absolutePath.replace(/\\/g, "/"), absolutePath.replace(/\//g, "\\")];
      const row = db
        .prepare(
          `SELECT duration_ms, width, height FROM assets
            WHERE project_id = ? AND source_path IN (?, ?, ?)
            ORDER BY created_at DESC LIMIT 1`
        )
        .get(projectId, variants[0]!, variants[1]!, variants[2]!) as AssetProbeRow | undefined;
      if (!row || row.duration_ms === null) return null;
      return { durationMs: row.duration_ms, width: row.width, height: row.height };
    },
  };
}
