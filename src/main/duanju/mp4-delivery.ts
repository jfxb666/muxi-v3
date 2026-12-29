import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ExportMp4ResultDto } from "../../shared/duanju-ipc";
import { getAppStoreDb } from "../storage/app-store";
import { logDiagnostic } from "../storage/diagnostic-log";
import { auditExportedMp4, exportQcStatus, isReusableExportQc } from "./export-qc";
import { exportSourceStats, withExportTarget } from "./export-target";

type DeliveredClip = ExportMp4ResultDto["exportedFiles"][number];

interface Mp4Delivery {
  filePath: string;
  clipNo: number;
  expectedDurationSec: number;
  recipe: object;
  sources: Array<string | null | undefined>;
  signal?: AbortSignal;
  render: (stagingPath: string) => Promise<number>;
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("TASK_CANCELLED");
}

async function digestFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    checkCancelled(signal);
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function recipeHash(options: Mp4Delivery): string {
  const assets = exportSourceStats(options.sources);
  return crypto.createHash("sha256").update(JSON.stringify({
    version: 1, clip: options.clipNo, recipe: options.recipe, assets,
  })).digest("hex");
}

async function readReceipt(key: string, options: Mp4Delivery): Promise<DeliveredClip | null> {
  const row = getAppStoreDb().prepare("SELECT file_hash, result_json FROM mp4_exports WHERE id = ?")
    .get(key) as { file_hash: string; result_json: string } | undefined;
  if (!row) return null;
  try {
    const result = JSON.parse(row.result_json) as DeliveredClip;
    if (result.clipNo !== options.clipNo || !result.qc || !isReusableExportQc(result.qc) ||
        path.dirname(result.filePath) !== path.dirname(options.filePath)) return null;
    const stat = fs.lstatSync(result.filePath);
    if (!stat.isFile() || stat.size !== result.qc.fileSizeBytes) return null;
    if (await digestFile(result.filePath, options.signal) !== row.file_hash) return null;
    return { ...result, reused: true };
  } catch {
    checkCancelled(options.signal);
    return null;
  }
}

// Same-volume hard links expose the finished file atomically and refuse replacement.
// Some removable drives and network shares support only exclusive copies.
async function publishFile(staged: string, target: string): Promise<void> {
  try {
    await fs.promises.link(staged, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOTSUP" && code !== "EPERM" && code !== "ENOSYS" && code !== "EXDEV") throw err;
    await fs.promises.copyFile(staged, target, fs.constants.COPYFILE_EXCL);
  }
}

/** Keep the receipt and QC per clip so retries also work after a partial batch or restart. */
export function deliverMp4(options: Mp4Delivery): Promise<DeliveredClip> {
  const { filePath, signal, clipNo, expectedDurationSec } = options;
  return withExportTarget(filePath, async (destination) => {
    checkCancelled(signal);
    const db = getAppStoreDb();
    db.exec("CREATE TABLE IF NOT EXISTS mp4_exports (id TEXT PRIMARY KEY, file_hash TEXT NOT NULL, result_json TEXT NOT NULL)");
    const inputHash = recipeHash(options);
    const key = crypto.createHash("sha256").update(destination).update(inputHash).digest("hex");
    const previous = await readReceipt(key, options);
    checkCancelled(signal);
    if (previous && inputHash === recipeHash(options)) return previous;

    const workDir = fs.mkdtempSync(path.join(path.dirname(filePath), ".muxi-render-"));
    const staged = path.join(workDir, "clip.mp4");
    try {
      const durationSec = await options.render(staged);
      checkCancelled(signal);
      const qc = await auditExportedMp4({ filePath: staged, expectedDurationSec, signal });
      checkCancelled(signal);
      if (inputHash !== recipeHash(options)) throw new Error("渲染期间素材已变化，请重新导出");
      const qcStatus = exportQcStatus(qc);
      if (qcStatus === "fail") {
        // Refuse to publish corrupt/failed outputs into the user's delivery folder or cache a receipt.
        const notPublishedNote = "质检未通过，未发布到输出目录";
        return {
          clipNo,
          filePath,
          durationSec,
          qc: {
            ...qc,
            issues: qc.issues.includes(notPublishedNote) ? qc.issues : [...qc.issues, notPublishedNote],
          },
        };
      }
      const hash = await digestFile(staged, signal);
      const { dir, name, ext } = path.parse(filePath);
      for (let index = 1; ; index++) {
        checkCancelled(signal);
        const target = index === 1 ? filePath : path.join(dir, name + "-" + index + ext);
        if (fs.existsSync(target)) continue;
        const clip = { clipNo, filePath: target, durationSec, qc };
        // Write before publishing. Only completed non-failed receipts may be reused after restart.
        if (isReusableExportQc(qc)) {
          db.prepare("INSERT OR REPLACE INTO mp4_exports (id, file_hash, result_json) VALUES (?, ?, ?)")
            .run(key, hash, JSON.stringify(clip));
        }
        try {
          await publishFile(staged, target);
          return clip;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
      }
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true, maxRetries: 3 }).catch((err) => {
        logDiagnostic("warn", "export.mp4_cleanup", "MP4 临时目录清理失败", {
          workDir,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  });
}
