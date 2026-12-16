import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EpisodeItemDto } from "../../shared/duanju-ipc";
import { runFfmpeg, runFfmpegBuffer } from "../media/ffmpeg";
import { expandContinuousRangeToClips, locateAtAbsSec } from "./timeline-probe";

export interface StoryboardFrameRef {
  sheetIndex: number;
  row: number;
  col: number;
  absSec: number;
  episodeNum: number;
  localSec: number;
}

export interface VisionStoryboardSheet {
  sheetIndex: number;
  dataUrl: string;
  frames: StoryboardFrameRef[];
}

export interface VisionStoryboardBundle {
  sheets: VisionStoryboardSheet[];
  frameTableText: string;
}

export interface DirectorEpisodeBatch {
  batchIndex: number;
  episodeRangeLabel: string;
  sheets: VisionStoryboardSheet[];
  frameTableText: string;
}

/**
 * 省流快速模式：用内置 FFmpeg 抽取全剧 1–4 张 4×3 分镜故事板（单次视觉 API 调用即可通看全剧）。
 */
export async function buildVisionStoryboards(options: {
  episodes: EpisodeItemDto[];
  totalDurationSec: number;
  maxSheets?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number, detail: string) => void;
}): Promise<VisionStoryboardBundle> {
  const { episodes, totalDurationSec, signal, onProgress } = options;
  const cols = 4;
  const rows = 3;
  const framesPerSheet = cols * rows;
  const maxSheets = Math.max(1, Math.min(5, options.maxSheets ?? 4));

  const targetFrames = Math.max(
    6,
    Math.min(maxSheets * framesPerSheet, Math.max(12, Math.round(totalDurationSec / 28))),
  );
  const sheetCount = Math.ceil(targetFrames / framesPerSheet);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-vision-sb-"));
  try {
    const sampleTimes: number[] = [];
    for (let i = 0; i < targetFrames; i++) {
      const ratio = (i + 0.5) / targetFrames;
      sampleTimes.push(Math.max(0.4, Math.min(totalDurationSec - 0.4, ratio * totalDurationSec)));
    }

    const extractedPaths: Array<{
      imgPath: string;
      absSec: number;
      epNum: number;
      localSec: number;
    }> = [];

    for (let i = 0; i < sampleTimes.length; i++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const absSec = sampleTimes[i];
      const loc = locateAtAbsSec(episodes, absSec);
      const outPath = path.join(tmpDir, `f_${String(i).padStart(3, "0")}.jpg`);
      try {
        await runFfmpeg(
          [
            "-y",
            "-v",
            "error",
            "-ss",
            Math.max(0, loc.localSec).toFixed(2),
            "-i",
            loc.episode.filePath,
            "-frames:v",
            "1",
            "-vf",
            "scale=260:462:force_original_aspect_ratio=decrease,pad=260:462:(ow-iw)/2:(oh-ih)/2:color=black",
            "-q:v",
            "5",
            outPath,
          ],
          signal,
        );
        if (fs.existsSync(outPath)) {
          extractedPaths.push({
            imgPath: outPath,
            absSec: Math.round(absSec * 10) / 10,
            epNum: loc.episode.episodeNum,
            localSec: Math.round(loc.localSec * 10) / 10,
          });
        }
      } catch (err) {
        if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      }
      if (i % 4 === 0 || i === sampleTimes.length - 1) {
        onProgress?.(
          Math.round(((i + 1) / sampleTimes.length) * 75),
          `抽取剧情关键分镜 ${i + 1}/${sampleTimes.length} 帧…`,
        );
      }
    }

    if (extractedPaths.length === 0) {
      throw new Error("未能从视频中抽取关键帧用于视觉分析");
    }

    const sheets: VisionStoryboardSheet[] = [];
    const tableLines: string[] = [];

    for (let s = 0; s < sheetCount; s++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const slice = extractedPaths.slice(s * framesPerSheet, (s + 1) * framesPerSheet);
      if (slice.length === 0) break;

      const sheetDir = path.join(tmpDir, `sheet_${s}`);
      fs.mkdirSync(sheetDir, { recursive: true });
      for (let k = 0; k < slice.length; k++) {
        fs.copyFileSync(
          slice[k].imgPath,
          path.join(sheetDir, `tile_${String(k + 1).padStart(2, "0")}.jpg`),
        );
      }

      const sheetRows = Math.ceil(slice.length / cols);
      const sheetOut = path.join(tmpDir, `contact_${s + 1}.jpg`);
      await runFfmpeg(
        [
          "-y",
          "-v",
          "error",
          "-framerate",
          "1",
          "-i",
          path.join(sheetDir, "tile_%02d.jpg"),
          "-vf",
          `tile=${cols}x${sheetRows}:padding=4:margin=4:color=0x18181b`,
          "-frames:v",
          "1",
          "-q:v",
          "5",
          sheetOut,
        ],
        signal,
      );

      const jpgBuf = fs.readFileSync(sheetOut);
      const dataUrl = `data:image/jpeg;base64,${jpgBuf.toString("base64")}`;
      const frames: StoryboardFrameRef[] = slice.map((item, idx) => {
        const row = Math.floor(idx / cols) + 1;
        const col = (idx % cols) + 1;
        tableLines.push(
          `图${s + 1}(第${row}行第${col}格)=EP${item.epNum}@${item.localSec.toFixed(1)}s(abs=${item.absSec.toFixed(1)}s)`,
        );
        return {
          sheetIndex: s + 1,
          row,
          col,
          absSec: item.absSec,
          episodeNum: item.epNum,
          localSec: item.localSec,
        };
      });

      sheets.push({ sheetIndex: s + 1, dataUrl, frames });
      onProgress?.(
        75 + Math.round(((s + 1) / sheetCount) * 25),
        `已合成视觉分镜图 ${s + 1}/${sheetCount}`,
      );
    }

    return { sheets, frameTableText: tableLines.join(" | ") };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * 导演高清精看模式：将整部短剧按每批 5–6 集分段，每集抽取高密度高清关键帧（320×568 清晰可读中英烧录字幕）
 * 拼成分批故事板，复刻 36 集多路精读实战的高准确度。
 */
export async function buildDirectorEpisodeBatches(options: {
  episodes: EpisodeItemDto[];
  episodesPerBatch?: number;
  framesPerEpisode?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number, detail: string) => void;
}): Promise<DirectorEpisodeBatch[]> {
  const { episodes, signal, onProgress } = options;
  const epsPerBatch = Math.max(2, Math.min(8, options.episodesPerBatch ?? 6));
  const framesPerEp = Math.max(4, Math.min(12, options.framesPerEpisode ?? (episodes.length <= 12 ? 9 : 6)));
  const cols = 4;
  const rowsPerSheet = 3;
  const framesPerSheet = cols * rowsPerSheet;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-director-sb-"));
  try {
    const batches: DirectorEpisodeBatch[] = [];
    const totalBatches = Math.ceil(episodes.length / epsPerBatch);
    let processedEps = 0;

    for (let b = 0; b < totalBatches; b++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const epSlice = episodes.slice(b * epsPerBatch, (b + 1) * epsPerBatch);
      if (epSlice.length === 0) break;

      const tasks: Array<{ ep: EpisodeItemDto; k: number; localSec: number; outPath: string }> = [];
      for (const ep of epSlice) {
        const span = Math.max(1, ep.durationSec - 2.4);
        for (let k = 0; k < framesPerEp; k++) {
          const localSec =
            framesPerEp > 1 ? 1.2 + (k * span) / (framesPerEp - 1) : ep.durationSec * 0.5;
          tasks.push({
            ep,
            k,
            localSec,
            outPath: path.join(tmpDir, `b${b}_e${ep.episodeNum}_k${k}.jpg`),
          });
        }
      }

      const extractedSlots: Array<{ imgPath: string; absSec: number; epNum: number; localSec: number } | null> =
        new Array(tasks.length).fill(null);
      let cursor = 0;
      let doneTasks = 0;
      const concurrency = 4;

      const worker = async () => {
        while (cursor < tasks.length) {
          if (signal?.aborted) throw new Error("TASK_CANCELLED");
          const idx = cursor++;
          const t = tasks[idx];
          try {
            await runFfmpeg(
              [
                "-y",
                "-v",
                "error",
                "-ss",
                Math.max(0, t.localSec).toFixed(2),
                "-i",
                t.ep.filePath,
                "-frames:v",
                "1",
                "-vf",
                "scale=320:568:force_original_aspect_ratio=decrease,pad=320:568:(ow-iw)/2:(oh-ih)/2:color=black",
                "-q:v",
                "5",
                t.outPath,
              ],
              signal,
            );
            if (fs.existsSync(t.outPath)) {
              extractedSlots[idx] = {
                imgPath: t.outPath,
                absSec: Math.round((t.ep.absStartSec + t.localSec) * 10) / 10,
                epNum: t.ep.episodeNum,
                localSec: Math.round(t.localSec * 10) / 10,
              };
            }
          } catch (err) {
            if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
          }
          doneTasks++;
          if (doneTasks % framesPerEp === 0 || doneTasks === tasks.length) {
            const epDone = Math.min(episodes.length, processedEps + Math.ceil(doneTasks / framesPerEp));
            onProgress?.(
              Math.round((epDone / episodes.length) * 100),
              `导演精看模式：已抽取高清分镜 ${epDone}/${episodes.length} 集`,
            );
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
      processedEps += epSlice.length;
      const batchFrames = extractedSlots.filter(
        (x): x is { imgPath: string; absSec: number; epNum: number; localSec: number } => x !== null,
      );

      const sheetCount = Math.ceil(batchFrames.length / framesPerSheet);
      const sheets: VisionStoryboardSheet[] = [];
      const tableLines: string[] = [];

      for (let s = 0; s < sheetCount; s++) {
        const slice = batchFrames.slice(s * framesPerSheet, (s + 1) * framesPerSheet);
        if (slice.length === 0) break;
        const sDir = path.join(tmpDir, `b${b}_s${s}`);
        fs.mkdirSync(sDir, { recursive: true });
        for (let k = 0; k < slice.length; k++) {
          fs.copyFileSync(
            slice[k].imgPath,
            path.join(sDir, `tile_${String(k + 1).padStart(2, "0")}.jpg`),
          );
        }
        const sheetRows = Math.ceil(slice.length / cols);
        const outSheet = path.join(tmpDir, `b${b}_contact_${s + 1}.jpg`);
        await runFfmpeg(
          [
            "-y",
            "-v",
            "error",
            "-framerate",
            "1",
            "-i",
            path.join(sDir, "tile_%02d.jpg"),
            "-vf",
            `tile=${cols}x${sheetRows}:padding=4:margin=4:color=0x18181b`,
            "-frames:v",
            "1",
            "-q:v",
            "5",
            outSheet,
          ],
          signal,
        );
        const dataUrl = `data:image/jpeg;base64,${fs.readFileSync(outSheet).toString("base64")}`;
        const frames: StoryboardFrameRef[] = slice.map((item, idx) => {
          const row = Math.floor(idx / cols) + 1;
          const col = (idx % cols) + 1;
          tableLines.push(
            `图${s + 1}(R${row}C${col})=EP${item.epNum}@${item.localSec.toFixed(1)}s(abs=${item.absSec.toFixed(1)}s)`,
          );
          return {
            sheetIndex: s + 1,
            row,
            col,
            absSec: item.absSec,
            episodeNum: item.epNum,
            localSec: item.localSec,
          };
        });
        sheets.push({ sheetIndex: s + 1, dataUrl, frames });
      }

      batches.push({
        batchIndex: b + 1,
        episodeRangeLabel: `EP${epSlice[0].episodeNum}–EP${epSlice[epSlice.length - 1].episodeNum}`,
        sheets,
        frameTableText: tableLines.join(" | "),
      });
    }

    return batches;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * 二次切点视觉确认网格：把排好的 N 条开头帧与结尾帧分别拼成 2 张清晰确认图，供视觉模型核实烧录原话并踢出弱切点。
 */
export async function buildCutPointVerifyGrids(options: {
  episodes: EpisodeItemDto[];
  points: Array<{ no: number; openAbsSec: number; endAbsSec: number }>;
  signal?: AbortSignal;
}): Promise<{ openGridDataUrl: string; endGridDataUrl: string; layoutText: string }> {
  const { episodes, points, signal } = options;
  const cols = Math.min(5, Math.max(1, points.length));
  const rowsN = Math.ceil(points.length / cols);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-cutverify-"));

  try {
    const openDir = path.join(tmpDir, "open");
    const endDir = path.join(tmpDir, "end");
    fs.mkdirSync(openDir, { recursive: true });
    fs.mkdirSync(endDir, { recursive: true });

    const layoutLines: string[] = [];
    for (let i = 0; i < points.length; i++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const pt = points[i];
      const oLoc = locateAtAbsSec(episodes, pt.openAbsSec + 0.65);
      const eLoc = locateAtAbsSec(episodes, Math.max(pt.openAbsSec + 0.5, pt.endAbsSec - 0.95));
      const idxStr = String(i + 1).padStart(2, "0");

      await runFfmpeg(
        [
          "-y",
          "-v",
          "error",
          "-ss",
          Math.max(0, oLoc.localSec).toFixed(2),
          "-i",
          oLoc.episode.filePath,
          "-frames:v",
          "1",
          "-vf",
          "scale=300:534:force_original_aspect_ratio=decrease,pad=300:534:(ow-iw)/2:(oh-ih)/2:color=black",
          "-q:v",
          "5",
          path.join(openDir, `t_${idxStr}.jpg`),
        ],
        signal,
      );
      await runFfmpeg(
        [
          "-y",
          "-v",
          "error",
          "-ss",
          Math.max(0, eLoc.localSec).toFixed(2),
          "-i",
          eLoc.episode.filePath,
          "-frames:v",
          "1",
          "-vf",
          "scale=300:534:force_original_aspect_ratio=decrease,pad=300:534:(ow-iw)/2:(oh-ih)/2:color=black",
          "-q:v",
          "5",
          path.join(endDir, `t_${idxStr}.jpg`),
        ],
        signal,
      );
      const r = Math.floor(i / cols) + 1;
      const c = (i % cols) + 1;
      layoutLines.push(`第${pt.no}条=R${r}C${c}`);
    }

    const openGrid = path.join(tmpDir, "open_grid.jpg");
    const endGrid = path.join(tmpDir, "end_grid.jpg");
    await runFfmpeg(
      [
        "-y",
        "-v",
        "error",
        "-framerate",
        "1",
        "-i",
        path.join(openDir, "t_%02d.jpg"),
        "-vf",
        `tile=${cols}x${rowsN}:padding=4:margin=4:color=0x18181b`,
        "-frames:v",
        "1",
        "-q:v",
        "5",
        openGrid,
      ],
      signal,
    );
    await runFfmpeg(
      [
        "-y",
        "-v",
        "error",
        "-framerate",
        "1",
        "-i",
        path.join(endDir, "t_%02d.jpg"),
        "-vf",
        `tile=${cols}x${rowsN}:padding=4:margin=4:color=0x18181b`,
        "-frames:v",
        "1",
        "-q:v",
        "5",
        endGrid,
      ],
      signal,
    );

    return {
      openGridDataUrl: `data:image/jpeg;base64,${fs.readFileSync(openGrid).toString("base64")}`,
      endGridDataUrl: `data:image/jpeg;base64,${fs.readFileSync(endGrid).toString("base64")}`,
      layoutText: layoutLines.join(", "),
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * 为 Step 2 成片卡片抽取高清 9:16 封面图（240×426 Retina JPEG DataURL）。
 * 若命中的首帧恰逢黑场淡入（高压缩极小体积 < 2.2 KB），自动向片内偏移重试一次，避免出现全黑封面。
 */
async function extractSingleCoverJpeg(
  episodes: EpisodeItemDto[],
  absSec: number,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  const loc = locateAtAbsSec(episodes, Math.max(0, absSec));
  const buf = await runFfmpegBuffer(
    [
      "-v",
      "error",
      "-ss",
      Math.max(0, loc.localSec).toFixed(2),
      "-i",
      loc.episode.filePath,
      "-frames:v",
      "1",
      "-vf",
      "scale=240:426:force_original_aspect_ratio=decrease",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-q:v",
      "4",
      "pipe:1",
    ],
    signal,
  );
  return buf.byteLength >= 64 ? buf : null;
}

export async function extractFrameThumbDataUrl(
  episodes: EpisodeItemDto[],
  absSec: number,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    let best = await extractSingleCoverJpeg(episodes, absSec, signal);
    if (!best) return null;
    // Anti-black-frame guard: a solid-black 240x426 JPEG is typically < 2.2 KB; sample +0.9s if too empty
    if (best.byteLength < 2200) {
      const alt = await extractSingleCoverJpeg(episodes, absSec + 0.9, signal);
      if (alt && alt.byteLength > best.byteLength) {
        best = alt;
      }
    }
    return `data:image/jpeg;base64,${best.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * 为 Step 2 高清放大审片 Lightbox 抽取 540×960 清晰原帧（字幕清晰可读）。
 */
export async function extractHdFrameDataUrl(
  episodes: EpisodeItemDto[],
  absSec: number,
  signal?: AbortSignal,
): Promise<{ imageDataUrl: string; episodeNum: number; localSec: number; absSec: number }> {
  const clampedAbs = Math.max(0, absSec);
  const loc = locateAtAbsSec(episodes, clampedAbs);
  const buf = await runFfmpegBuffer(
    [
      "-v",
      "error",
      "-ss",
      Math.max(0, loc.localSec).toFixed(2),
      "-i",
      loc.episode.filePath,
      "-frames:v",
      "1",
      "-vf",
      "scale=540:960:force_original_aspect_ratio=decrease",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-q:v",
      "3",
      "pipe:1",
    ],
    signal,
  );
  if (buf.byteLength < 64) {
    throw new Error("未能抽取该时间点的高清原帧");
  }
  return {
    imageDataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
    episodeNum: loc.episode.episodeNum,
    localSec: Math.round(loc.localSec * 100) / 100,
    absSec: Math.round(clampedAbs * 100) / 100,
  };
}

/**
 * 为 Step 2「一键试听开头 4s / 结尾 5s 戛然而止」瞬间裁出精确原声 WAV 音频 DataURL（支持跨集边界）。
 */
export async function extractAudioSnippetDataUrl(options: {
  episodes: EpisodeItemDto[];
  startAbsSec: number;
  endAbsSec: number;
  part: "open" | "end";
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; durationSec: number }> {
  const { episodes, startAbsSec, endAbsSec, part, signal } = options;
  const clipStart =
    part === "open" ? startAbsSec : Math.max(startAbsSec, endAbsSec - 4.8);
  const clipEnd =
    part === "open" ? Math.min(endAbsSec, startAbsSec + 4.2) : endAbsSec;
  const safeEnd = Math.max(clipStart + 0.5, clipEnd);
  const slices = expandContinuousRangeToClips(episodes, clipStart, safeEnd);

  const args: string[] = ["-v", "error"];
  for (const s of slices) {
    args.push("-ss", s.sourceStartSec.toFixed(3), "-t", s.durationSec.toFixed(3), "-i", s.filePath);
  }
  if (slices.length > 1) {
    const filterInputs = slices.map((_, idx) => `[${idx}:a]`).join("");
    args.push("-filter_complex", `${filterInputs}concat=n=${slices.length}:v=0:a=1[aout]`, "-map", "[aout]");
  } else {
    args.push("-vn");
  }
  args.push("-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1");

  const wavBuf = await runFfmpegBuffer(args, signal);
  return {
    audioDataUrl: `data:audio/wav;base64,${wavBuf.toString("base64")}`,
    durationSec: Math.round((safeEnd - clipStart) * 100) / 100,
  };
}
