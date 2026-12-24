import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CutRowDto,
  EpisodeItemDto,
  ExportMp4ResultDto,
  OutroItemDto,
} from "../../shared/duanju-ipc";
import {
  buildH264VideoEncodeArgs,
  detectHardwareH264Encoder,
  probeMedia,
  runFfmpeg,
} from "../media/ffmpeg";
import { getAppSettings } from "../storage/app-store";
import { auditExportedMp4, summarizeExportQc } from "./export-qc";
import { clampUserVolumeOffsetDb } from "./mashup-policy";
import { expandContinuousRangeToClips } from "./timeline-probe";

function escapeConcatFile(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, "/").replace(/'/g, "'\\''");
}

/**
 * 直接导出标准 H.264 + AAC 成片 MP4（供不开剪映直接拿成片的用户使用）：
 * - 正片跨集区间自动拼接 + 叠加去黑边后的模板 PNG；
 * - 片尾独立拼接在末尾，片尾绝不叠加模板 PNG。
 */
function formatOutputFileName(options: {
  template?: string;
  dramaTitle: string;
  no: number;
  title: string;
}): string {
  const dateTag = new Date().toISOString().slice(5, 10).replace("-", "");
  const tpl = options.template?.trim() || "{drama}_{no}_{title}";
  const rendered = tpl
    .replace(/\{MMDD\}/g, dateTag)
    .replace(/\{drama\}/g, options.dramaTitle)
    .replace(/\{no\}/g, String(options.no).padStart(2, "0"))
    .replace(/\{title\}/g, options.title);
  return rendered.replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim().slice(0, 88) || `clip_${options.no}`;
}

export async function exportDirectMp4Clips(options: {
  outputDir: string;
  dramaTitle: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  hardenedOverlayPath: string | null;
  fileNamingTemplate?: string;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<ExportMp4ResultDto> {
  const {
    outputDir,
    dramaTitle,
    canvasWidth,
    canvasHeight,
    fps,
    rows,
    episodes,
    outros,
    hardenedOverlayPath,
    fileNamingTemplate,
    onProgress,
    signal,
  } = options;

  const resolvedOut = path.resolve(outputDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const outroById = new Map(outros.map((o) => [o.id, o]));
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const overlayPath =
    hardenedOverlayPath && fs.existsSync(hardenedOverlayPath) ? hardenedOverlayPath : null;

  const exportedFiles: ExportMp4ResultDto["exportedFiles"] = [];
  const settings = getAppSettings();
  const hw = await detectHardwareH264Encoder(settings.enableHardwareAccel !== false);

  const runEncodeWithFallback = async (prefixArgs: string[], suffixArgs: string[]) => {
    try {
      await runFfmpeg([...prefixArgs, ...buildH264VideoEncodeArgs(hw.encoder, "series"), ...suffixArgs], signal);
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      if (hw.encoder !== "libx264") {
        await runFfmpeg([...prefixArgs, ...buildH264VideoEncodeArgs("libx264", "series"), ...suffixArgs], signal);
      } else {
        throw err;
      }
    }
  };

  for (let idx = 0; idx < rows.length; idx++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const row = rows[idx];
    onProgress?.(
      Math.round((idx / rows.length) * 100),
      `正在渲染第 ${row.no} 条成片 (${idx + 1}/${rows.length})…`,
    );

    const tempWork = fs.mkdtempSync(path.join(os.tmpdir(), `muxi-mp4-${row.no}-`));
    try {
      const slices = expandContinuousRangeToClips(episodes, row.startAbsSec, row.endAbsSec);
      const partFiles: string[] = [];

      for (let sIdx = 0; sIdx < slices.length; sIdx++) {
        const sl = slices[sIdx];
        const ep = epByNum.get(sl.episodeNum);
        const epHasAudio = ep ? ep.hasAudio : true;
        const partPath = path.join(tempWork, `body_${String(sIdx + 1).padStart(3, "0")}.mp4`);

        const args = ["-y", "-v", "error", "-ss", sl.sourceStartSec.toFixed(3), "-i", sl.filePath];
        if (overlayPath) {
          args.push("-i", overlayPath);
        }
        if (!epHasAudio) {
          args.push("-f", "lavfi", "-t", sl.durationSec.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
        }

        args.push("-t", sl.durationSec.toFixed(3));
        const baseScale = `scale=${canvasWidth}:${canvasHeight}:force_original_aspect_ratio=decrease,pad=${canvasWidth}:${canvasHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`;
        if (overlayPath) {
          args.push(
            "-filter_complex",
            `[0:v]${baseScale}[bg];[1:v]scale=${canvasWidth}:${canvasHeight}[ov];[bg][ov]overlay=0:0[vout]`,
            "-map", "[vout]",
          );
        } else {
          args.push("-vf", baseScale, "-map", "0:v:0");
        }

        if (!epHasAudio) {
          const audioInIdx = overlayPath ? 2 : 1;
          args.push("-map", `${audioInIdx}:a:0`);
        } else {
          args.push("-map", "0:a:0?");
          const rowGain = clampUserVolumeOffsetDb(row.audioGainDb ?? 0);
          if (Math.abs(rowGain) >= 0.1) {
            args.push("-af", `volume=${rowGain.toFixed(1)}dB,alimiter=limit=0.89:attack=5:release=50`);
          }
        }

        await runEncodeWithFallback(args, [
          "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "128k",
          "-video_track_timescale", "90000",
          partPath,
        ]);
        partFiles.push(partPath);
      }

      // Render outro without overlay
      const outro = row.outroId ? outroById.get(row.outroId) : undefined;
      if (outro && fs.existsSync(outro.filePath)) {
        const outroInfo = await probeMedia(outro.filePath);
        const outroPart = path.join(tempWork, "outro.mp4");
        const args = ["-y", "-v", "error", "-i", outro.filePath];
        if (!outroInfo.hasAudio) {
          args.push("-f", "lavfi", "-t", outro.durationSec.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
        }
        args.push(
          "-vf",
          `scale=${canvasWidth}:${canvasHeight}:force_original_aspect_ratio=decrease,pad=${canvasWidth}:${canvasHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`,
          "-map", "0:v:0",
          "-map", outroInfo.hasAudio ? "0:a:0?" : "1:a:0",
        );
        await runEncodeWithFallback(args, [
          "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "128k",
          "-video_track_timescale", "90000",
          "-shortest",
          outroPart,
        ]);
        partFiles.push(outroPart);
      }

      const safeTitle = formatOutputFileName({
        template: fileNamingTemplate,
        dramaTitle,
        no: row.no,
        title: row.title,
      });
      const finalMp4 = path.join(resolvedOut, `${safeTitle}.mp4`);

      if (partFiles.length === 1) {
        fs.copyFileSync(partFiles[0], finalMp4);
      } else {
        const listFile = path.join(tempWork, "concat.txt");
        fs.writeFileSync(
          listFile,
          partFiles.map((p) => `file '${escapeConcatFile(p)}'`).join("\n"),
          "utf8",
        );
        await runFfmpeg(
          [
            "-y", "-v", "error",
            "-f", "concat", "-safe", "0", "-i", listFile,
            "-c", "copy", "-movflags", "+faststart",
            finalMp4,
          ],
          signal,
        );
      }

      const finalProbe = await probeMedia(finalMp4);
      const expectedDurationSec =
        Math.max(0, row.endAbsSec - row.startAbsSec) + (outro ? outro.durationSec : 0);
      const qc = await auditExportedMp4({
        filePath: finalMp4,
        expectedDurationSec,
        signal,
      });
      exportedFiles.push({
        clipNo: row.no,
        filePath: finalMp4,
        durationSec: finalProbe.durationSec,
        qc,
      });
    } finally {
      try { fs.rmSync(tempWork, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  const qcSummary = summarizeExportQc(exportedFiles);
  onProgress?.(
    100,
    `已导出 ${exportedFiles.length} 条 MP4 成片（质检通过 ${qcSummary.passed}/${qcSummary.total}）`,
  );
  return { outputDir: resolvedOut, exportedFiles, qcSummary };
}
