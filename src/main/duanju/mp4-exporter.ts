import fs from "node:fs";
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
import { exportQcStatus, summarizeExportQc } from "./export-qc";
import { deliverMp4 } from "./mp4-delivery";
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
export function formatOutputFileName(options: {
  template?: string;
  dramaTitle: string;
  no: number;
  title: string;
}): string {
  // M4: 日期标签使用本地时间（避免 UTC+8 凌晨 0–8 点显示“昨天”）。
  const now = new Date();
  const dateTag = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const noPadded = String(options.no).padStart(2, "0");
  // I-3: 先 trim 并剥除模板末尾自带的 .mp4（调用方统一补 .mp4，避免生成 .mp4.mp4）。
  let tpl = (options.template?.trim() || "{drama}_{no}_{title}")
    .replace(/(?:\.mp4)+$/i, "")
    .trim();
  // I7: 模板缺少编号占位符时自动追加 `-{no}`，防止多条成片静默重名覆盖。
  if (!/\{no\}|\{no2\}/.test(tpl)) {
    tpl = `${tpl}-{no}`;
  }
  const hasTrailingNo = /([_\-\s.]?)\{no2?\}$/.test(tpl);
  // Track the actual placeholder through sanitization. The date or title may contain the same digits.
  const parts = tpl.split(/\{no2?\}/g).map((part) => part
    .replace(/\{MMDD\}/g, dateTag)
    .replace(/\{drama\}/g, () => options.dramaTitle)
    .replace(/\{title\}/g, () => options.title)
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " "));
  const rendered = parts.join(noPadded)
    .trim()
    .replace(/(?:\.mp4)+$/i, "")
    .trim();
  if (!rendered) return `clip_${options.no}`;
  if (rendered.length <= 88) return rendered;

  // I-3: 长模板/长剧名截断时优先保留尾部序号后缀（先截主体前缀到 88 - noSuffix.length 再拼回），
  // 确保 no=1/2 生成的文件名仍唯一，不会因截掉序号被误判同路径冲突。
  if (hasTrailingNo && rendered.endsWith(noPadded)) {
    const noIdx = rendered.length - noPadded.length;
    const beforeNo = rendered.slice(0, noIdx);
    const sep = /[_\-\s.]$/.test(beforeNo) ? beforeNo.slice(-1) : "";
    const noSuffix = `${sep}${noPadded}`;
    const body = beforeNo.slice(0, beforeNo.length - sep.length);
    const maxPrefix = Math.max(1, 88 - noSuffix.length);
    const head = body.slice(0, maxPrefix).trimEnd();
    return `${head}${noSuffix}`;
  }
  const naive = rendered.slice(0, 88).trimEnd();
  if (parts[0].trimStart().length + noPadded.length > naive.length) {
    const forcedSuffix = `-${noPadded}`;
    const head = rendered.slice(0, Math.max(1, 88 - forcedSuffix.length)).trimEnd();
    return `${head}${forcedSuffix}`;
  }
  return naive;
}

export async function exportDirectMp4Clips(options: {
  sessionId?: string;
  outputDir: string;
  dramaTitle: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  onMissingOutro?: (row: CutRowDto, outro?: OutroItemDto) => never;
  templatePngPath?: string | null;
  hardenedOverlayPath: string | null;
  fileNamingTemplate?: string;
  onProgress?: (percent: number, detail: string) => void;
  onClipExported?: (exported: { clipNo: number; filePath: string; fileName: string }) => void;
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
    onClipExported,
    signal,
  } = options;

  const resolvedOut = path.resolve(outputDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const outroById = new Map(outros.map((o) => [o.id, o]));
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const overlayPath =
    hardenedOverlayPath && fs.existsSync(hardenedOverlayPath) ? hardenedOverlayPath : null;

  const exportedFiles: ExportMp4ResultDto["exportedFiles"] = [];

  // I7: 预计算并校验全部输出路径，任何重名冲突立即中止，绝不静默覆盖前一条成片。
  const usedPaths = new Set<string>();
  const plannedOutputPaths: string[] = [];
  for (const row of rows) {
    const safeTitle = formatOutputFileName({
      template: fileNamingTemplate,
      dramaTitle,
      no: row.no,
      title: row.title,
    });
    const finalMp4 = path.join(resolvedOut, `${safeTitle}.mp4`);
    const collisionKey = path.resolve(finalMp4).toLowerCase();
    if (usedPaths.has(collisionKey)) {
      throw new Error(
        `导出文件名冲突：${path.basename(finalMp4)} 与前面成片重名，已中止以防止覆盖（请检查命名模板是否包含 {no} 占位符）`,
      );
    }
    usedPaths.add(collisionKey);
    plannedOutputPaths.push(finalMp4);
  }

  const settings = getAppSettings();
  const hw = await detectHardwareH264Encoder(settings.enableHardwareAccel !== false);

  for (let idx = 0; idx < rows.length; idx++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const row = rows[idx];
    onProgress?.(
      Math.round((idx / rows.length) * 100),
      `正在渲染第 ${row.no} 条成片 (${idx + 1}/${rows.length})…`,
    );

    const slices = expandContinuousRangeToClips(episodes, row.startAbsSec, row.endAbsSec);
    const outroCandidate = row.outroId ? outroById.get(row.outroId) : undefined;
    const outro = outroCandidate && fs.existsSync(outroCandidate.filePath) ? outroCandidate : undefined;
    if (row.outroId && !outro) options.onMissingOutro?.(row, outroCandidate);
    const expectedDurationSec = row.endAbsSec - row.startAbsSec + (outro?.durationSec ?? 0);
    const rendered = await deliverMp4({
      filePath: plannedOutputPaths[idx],
      clipNo: row.no,
      expectedDurationSec,
      recipe: {
        mode: "series", sessionId: options.sessionId, hardware: settings.enableHardwareAccel,
        canvasWidth, canvasHeight, fps, gain: row.audioGainDb, overlayPath, outro,
        slices: slices.map((slice) => ({ ...slice, hasAudio: epByNum.get(slice.episodeNum)?.hasAudio })),
      },
      sources: [
        ...slices.map((slice) => slice.filePath),
        options.templatePngPath,
        hardenedOverlayPath,
        outro?.filePath,
      ],
      signal,
      render: async (finalMp4) => {
        const tempWork = path.dirname(finalMp4);
        const parts: Array<{ args: string[]; filePath: string; shortest?: boolean }> = [];
        for (let sIdx = 0; sIdx < slices.length; sIdx++) {
          const sl = slices[sIdx];
          const ep = epByNum.get(sl.episodeNum);
          const epHasAudio = ep ? ep.hasAudio : true;
          const partPath = path.join(tempWork, `body_${String(sIdx + 1).padStart(3, "0")}.mp4`);

          const args = ["-y", "-v", "error", "-ss", sl.sourceStartSec.toFixed(3), "-i", sl.filePath];
          if (overlayPath) args.push("-i", overlayPath);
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
            args.push("-map", `${overlayPath ? 2 : 1}:a:0`);
          } else {
            args.push("-map", "0:a:0?");
            const rowGain = clampUserVolumeOffsetDb(row.audioGainDb ?? 0);
            if (Math.abs(rowGain) >= 0.1) {
              args.push("-af", `volume=${rowGain.toFixed(1)}dB,alimiter=limit=0.89:attack=5:release=50`);
            }
          }
          parts.push({ args, filePath: partPath });
        }

        // Render outro without overlay
        if (outro) {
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
          parts.push({ args, filePath: outroPart, shortest: true });
        }

        let useSoftware = hw.encoder === "libx264";
        const encodeParts = async () => {
          const videoArgs = buildH264VideoEncodeArgs(useSoftware ? "libx264" : hw.encoder, "series");
          for (const part of parts) {
            await runFfmpeg([
              ...part.args, ...videoArgs,
              "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "128k",
              "-video_track_timescale", "90000",
              ...(part.shortest ? ["-shortest"] : []),
              part.filePath,
            ], signal);
          }
        };
        try {
          await encodeParts();
        } catch (err) {
          if (useSoftware || signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw err;
          // concat -c copy requires every part (including the outro) to use one encoder.
          useSoftware = true;
          await encodeParts();
        }
        const partFiles = parts.map((part) => part.filePath);
        if (partFiles.length === 1) {
          fs.renameSync(partFiles[0], finalMp4);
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
        return (await probeMedia(finalMp4)).durationSec;
      },
    });
    exportedFiles.push(rendered);
    if (!rendered.reused && exportQcStatus(rendered.qc) !== "fail") {
      onClipExported?.({
        clipNo: row.no,
        filePath: rendered.filePath,
        fileName: path.basename(rendered.filePath),
      });
    }
  }

  const qcSummary = summarizeExportQc(exportedFiles);
  onProgress?.(
    100,
    `已导出 ${exportedFiles.length} 条 MP4 成片（质检通过 ${qcSummary.passed}/${qcSummary.total}）`,
  );
  return { outputDir: resolvedOut, exportedFiles, qcSummary };
}
