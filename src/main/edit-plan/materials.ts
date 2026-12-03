import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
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

/**
 * 流式哈希：readSync 版本在 1GB 素材上会把主进程锁住数秒（IPC 期间窗口无响应）。
 * 改 createReadStream + for await 之后，事件循环每 64KB 让出一次，UI 保持可交互。
 */
async function streamSha256(absolutePath: string): Promise<string | null> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(absolutePath)) {
      hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
  } catch {
    return null;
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
    async resolve(relPath: string): Promise<MaterialProbe | null> {
      const absolutePath = path.isAbsolute(relPath) ? relPath : path.join(project.root_path, relPath);
      try {
        const info = await stat(absolutePath);
        if (!info.isFile()) return null;
        return { relPath, absolutePath, sizeBytes: info.size };
      } catch {
        return null;
      }
    },
    async sha256(absolutePath: string): Promise<string | null> {
      return streamSha256(absolutePath);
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
