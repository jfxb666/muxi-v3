import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "../media/ffmpeg";
import { log, sanitizeLogMessage } from "./logger";

const execFileAsync = promisify(execFile);

export function thumbnailDirectory(projectId: string): string {
  const dir = path.join(app.getPath("userData"), "thumbnails", projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function generateAssetThumbnail(input: {
  projectId: string;
  assetId: string;
  sourcePath: string;
}): Promise<string | null> {
  const outputPath = path.join(thumbnailDirectory(input.projectId), `${input.assetId}.jpg`);
  try {
    await execFileAsync(resolveFfmpegPath(), [
      "-y", "-v", "error",
      "-ss", "00:00:00.500",
      "-i", input.sourcePath,
      "-frames:v", "1",
      "-vf", "scale=480:-2",
      "-q:v", "4",
      outputPath,
    ], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
    if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) return outputPath;
  } catch (err) {
    log.warn(`生成缩略图失败 ${path.basename(input.sourcePath)}: ${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`);
  }
  return null;
}
