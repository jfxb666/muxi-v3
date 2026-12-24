import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CutRowDto, EpisodeItemDto } from "../../shared/duanju-ipc";
import { runFfmpeg, runFfmpegBuffer } from "../media/ffmpeg";
import { locateAtAbsSec } from "./timeline-probe";

/**
 * 复刻豆包 qc_split.py：
 * 为每条成片抽取「开头 +0.8s」「结尾 -1.0s」两帧（320×568），
 * 按每张最多 8 条（4 行 × 4 列成对布局）合成为 contact_A.png / contact_B.png，
 * 并自动检测黑帧/极低亮度帧给出明确告警。
 */

export interface ContactSheetResult {
  sheetPaths: string[];
  darkFrameWarnings: string[];
  frameCount: number;
}

async function probeFrameBrightness(framePath: string, signal?: AbortSignal): Promise<number> {
  try {
    const out = await runFfmpegBuffer(
      [
        "-v", "error",
        "-i", framePath,
        "-frames:v", "1",
        "-vf", "scale=90:160,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
        "-f", "null", "-",
      ],
      signal,
    );
    const m = out.toString("utf8").match(/YAVG=([\d.]+)/);
    return m ? Number(m[1]) : 128;
  } catch {
    return 128;
  }
}

export async function generateQcContactSheets(options: {
  episodes: EpisodeItemDto[];
  rows: CutRowDto[];
  outDir: string;
  signal?: AbortSignal;
}): Promise<ContactSheetResult> {
  const { episodes, rows, outDir, signal } = options;
  if (rows.length === 0 || episodes.length === 0) {
    return { sheetPaths: [], darkFrameWarnings: [], frameCount: 0 };
  }

  fs.mkdirSync(outDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-qc-sheets-"));
  const sheetPaths: string[] = [];
  const darkFrameWarnings: string[] = [];
  let frameCount = 0;

  try {
    const extractedPairs: Array<{ no: number; openPath: string; endPath: string }> = [];
    for (const row of rows) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const openAbs = Math.min(row.endAbsSec, row.startAbsSec + 0.8);
      const endAbs = Math.max(row.startAbsSec + 0.2, row.endAbsSec - 1.0);
      const oLoc = locateAtAbsSec(episodes, openAbs);
      const eLoc = locateAtAbsSec(episodes, endAbs);
      if (!fs.existsSync(oLoc.episode.filePath) || !fs.existsSync(eLoc.episode.filePath)) {
        continue;
      }

      const openPath = path.join(tmpDir, `q${String(row.no).padStart(2, "0")}_o.png`);
      const endPath = path.join(tmpDir, `q${String(row.no).padStart(2, "0")}_e.png`);
      try {
        await runFfmpeg(
          [
            "-y", "-v", "error",
            "-ss", Math.max(0, oLoc.localSec).toFixed(2),
            "-i", oLoc.episode.filePath,
            "-frames:v", "1",
            "-vf", "scale=320:568:force_original_aspect_ratio=decrease,pad=320:568:(ow-iw)/2:(oh-ih)/2:color=black",
            openPath,
          ],
          signal,
        );
        await runFfmpeg(
          [
            "-y", "-v", "error",
            "-ss", Math.max(0, eLoc.localSec).toFixed(2),
            "-i", eLoc.episode.filePath,
            "-frames:v", "1",
            "-vf", "scale=320:568:force_original_aspect_ratio=decrease,pad=320:568:(ow-iw)/2:(oh-ih)/2:color=black",
            endPath,
          ],
          signal,
        );
        if (fs.existsSync(openPath) && fs.existsSync(endPath)) {
          const [oY, eY] = await Promise.all([
            probeFrameBrightness(openPath, signal),
            probeFrameBrightness(endPath, signal),
          ]);
          if (oY < 18) {
            darkFrameWarnings.push(`第 ${row.no} 条开头帧偏暗/疑似黑帧 (YAVG=${oY.toFixed(1)})`);
          }
          if (eY < 18) {
            darkFrameWarnings.push(`第 ${row.no} 条结尾帧偏暗/疑似黑帧 (YAVG=${eY.toFixed(1)})`);
          }
          extractedPairs.push({ no: row.no, openPath, endPath });
          frameCount += 2;
        }
      } catch (err) {
        if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      }
    }

    // Group 8 clips (16 frames: 4 cols x 4 rows) per contact sheet: contact_A.png, contact_B.png...
    const perSheet = 8;
    const sheetCount = Math.ceil(extractedPairs.length / perSheet);
    for (let s = 0; s < sheetCount; s++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const slice = extractedPairs.slice(s * perSheet, (s + 1) * perSheet);
      const sheetDir = path.join(tmpDir, `sheet_${s}`);
      fs.mkdirSync(sheetDir, { recursive: true });
      let seq = 1;
      for (const pair of slice) {
        fs.copyFileSync(pair.openPath, path.join(sheetDir, `tile_${String(seq++).padStart(2, "0")}.png`));
        fs.copyFileSync(pair.endPath, path.join(sheetDir, `tile_${String(seq++).padStart(2, "0")}.png`));
      }
      const totalTiles = slice.length * 2;
      const cols = Math.min(4, totalTiles);
      const rowsN = Math.ceil(totalTiles / cols);
      const suffix = String.fromCharCode(65 + s);
      const outSheet = path.join(outDir, `contact_${suffix}.png`);

      await runFfmpeg(
        [
          "-y", "-v", "error",
          "-framerate", "1",
          "-i", path.join(sheetDir, "tile_%02d.png"),
          "-vf", `tile=${cols}x${rowsN}:padding=6:margin=8:color=0x18181b`,
          "-frames:v", "1",
          outSheet,
        ],
        signal,
      );
      if (fs.existsSync(outSheet)) {
        sheetPaths.push(outSheet);
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  return { sheetPaths, darkFrameWarnings, frameCount };
}
