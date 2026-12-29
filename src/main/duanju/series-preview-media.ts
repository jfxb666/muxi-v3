import type {
  CutRowDto,
  EpisodeItemDto,
  PreviewClipAudioInputDto,
  PreviewClipAudioResultDto,
  PreviewClipFrameInputDto,
  PreviewClipFrameResultDto,
  PreviewClipVideoResultDto,
} from "../../shared/duanju-ipc";
import { runFfmpegBuffer } from "../media/ffmpeg";
import { loadPlanSession } from "../storage/app-store";
import { exportSourceStats } from "./export-target";
import { clampUserVolumeOffsetDb } from "./mashup-policy";
import { expandContinuousRangeToClips, locateAtAbsSec } from "./timeline-probe";
import {
  extractAudioSnippetDataUrl,
  extractFrameThumbDataUrl,
  extractHdFrameDataUrl,
} from "./vision-storyboard";

function previewCache<T>(capacity: number) {
  const ready = new Map<string, T>();
  const pending = new Map<string, Promise<T>>();
  return (key: string, decode: () => Promise<T>): Promise<T> => {
    const cached = ready.get(key);
    if (cached !== undefined) {
      ready.delete(key);
      ready.set(key, cached);
      return Promise.resolve(cached);
    }
    const active = pending.get(key);
    if (active) return active;
    const request = decode().then((result) => {
      ready.set(key, result);
      if (ready.size > capacity) ready.delete(ready.keys().next().value!);
      return result;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

const frameCache = previewCache<Awaited<ReturnType<typeof extractHdFrameDataUrl>>>(48);
const videoCache = previewCache<string>(24);

function previewKey(input: PreviewClipFrameInputDto, row: CutRowDto) {
  return [input.sessionId, input.clipNo, input.part, row.startAbsSec, row.endAbsSec, row.audioGainDb ?? 0];
}

/**
 * 短剧切片预览媒体深模块（首尾缩略图批量抽取、原声音频试听、540×960 高清帧与 5 秒 MP4 音画试看）。
 */

export async function populateRowThumbnails(
  rows: CutRowDto[],
  episodes: EpisodeItemDto[],
  signal?: AbortSignal,
): Promise<CutRowDto[]> {
  const result = rows.map((r) => ({ ...r }));
  const concurrency = 4;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < result.length) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const idx = cursor++;
      const row = result[idx];
      const openSec = Math.min(row.endAbsSec, row.startAbsSec + 0.55);
      const endSec = Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
      const [openThumb, endThumb] = await Promise.all([
        extractFrameThumbDataUrl(episodes, openSec, signal),
        extractFrameThumbDataUrl(episodes, endSec, signal),
      ]);
      row.openThumbDataUrl = openThumb;
      row.endThumbDataUrl = endThumb;
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, result.length) }, () => worker()),
  );
  return result;
}

/**
 * 瞬间抽取单条成片的开头 4.2s 或结尾 4.8s 戛然而止原声音频，供 Step 2 一键试听验收。
 */
export async function previewSessionClipAudio(
  input: PreviewClipAudioInputDto,
): Promise<PreviewClipAudioResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const snippet = await extractAudioSnippetDataUrl({
    episodes: session.inspection.episodes,
    startAbsSec: row.startAbsSec,
    endAbsSec: row.endAbsSec,
    part: input.part,
  });

  return {
    audioDataUrl: snippet.audioDataUrl,
    durationSec: snippet.durationSec,
    label:
      input.part === "open"
        ? `第 ${row.no} 条开头原声 (${snippet.durationSec.toFixed(1)}s)`
        : `第 ${row.no} 条结尾戛然而止 (${snippet.durationSec.toFixed(1)}s)`,
  };
}

/**
 * 为 Step 2 高清放大审片弹窗抽取 540×960 清晰原帧，便于肉眼核对中英烧录字幕与画面冲击力。
 */
export async function previewSessionClipFrame(
  input: PreviewClipFrameInputDto,
): Promise<PreviewClipFrameResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const targetSec =
    input.part === "open"
      ? Math.min(row.endAbsSec, row.startAbsSec + 0.55)
      : Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
  const { episode, localSec } = locateAtAbsSec(session.inspection.episodes, targetSec);
  const key = JSON.stringify([
    ...previewKey(input, row), episode.episodeNum, targetSec, localSec, 540, 960, exportSourceStats([episode.filePath]),
  ]);
  // Cache only decoded media. A correction may have changed the quote without moving the cut.
  const hd = await frameCache(key, () => extractHdFrameDataUrl(session.inspection.episodes, targetSec));

  return {
    imageDataUrl: hd.imageDataUrl,
    episodeNum: hd.episodeNum,
    localSec: hd.localSec,
    absSec: hd.absSec,
    quote: input.part === "open" ? row.openText : row.endText,
    label:
      input.part === "open"
        ? `第 ${row.no} 条 · 高光开头原帧`
        : `第 ${row.no} 条 · 悬念结尾原帧`,
  };
}

/**
 * 为原片短剧切片 Step 2 提供 5 秒真实音画试看（开头前 5s 或结尾后 5s），480p fragmented MP4 秒级返回。
 */
export async function previewSessionClipVideo(input: {
  sessionId: string;
  clipNo: number;
  part: "open" | "end";
}): Promise<PreviewClipVideoResultDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  const row = session.rows.find((r) => r.no === input.clipNo);
  if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const winStart =
    input.part === "open"
      ? row.startAbsSec
      : Math.max(row.startAbsSec, row.endAbsSec - 5.0);
  const winEnd =
    input.part === "open"
      ? Math.min(row.endAbsSec, row.startAbsSec + 5.0)
      : row.endAbsSec;

  const slices = expandContinuousRangeToClips(session.inspection.episodes, winStart, winEnd);
  if (slices.length === 0) {
    throw new Error("无法定位该条片段的预览区间");
  }

  const epByNum = new Map(session.inspection.episodes.map((e) => [e.episodeNum, e]));
  const isPortrait = session.inspection.dominantHeight >= session.inspection.dominantWidth;
  const previewW = isPortrait ? 360 : 640;
  const previewH = isPortrait ? 640 : 360;

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  let inIdx = 0;

  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i];
    const ep = epByNum.get(sl.episodeNum);
    const hasAudio = ep ? ep.hasAudio : true;
    const vidIdx = inIdx++;
    inputArgs.push(
      "-ss", Math.max(0, sl.sourceStartSec).toFixed(3),
      "-t", Math.max(0.2, sl.durationSec).toFixed(3),
      "-i", sl.filePath,
    );
    let audIdx = vidIdx;
    if (!hasAudio) {
      audIdx = inIdx++;
      inputArgs.push(
        "-f", "lavfi",
        "-t", Math.max(0.2, sl.durationSec).toFixed(3),
        "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      );
    }

    filterParts.push(
      `[${vidIdx}:v]scale=${previewW}:${previewH}:force_original_aspect_ratio=decrease,pad=${previewW}:${previewH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,setpts=PTS-STARTPTS[v${i}]`,
    );
    const gainDb = clampUserVolumeOffsetDb(row.audioGainDb ?? 0);
    const gainFilter =
      Math.abs(gainDb) >= 0.1
        ? `,volume=${gainDb.toFixed(1)}dB,alimiter=limit=0.89:attack=5:release=50`
        : "";
    filterParts.push(
      `[${audIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${gainFilter},asetpts=PTS-STARTPTS[a${i}]`,
    );
    concatInputs.push(`[v${i}][a${i}]`);
  }

  if (slices.length > 1) {
    filterParts.push(`${concatInputs.join("")}concat=n=${slices.length}:v=1:a=1[vout][aout]`);
  } else {
    filterParts.push(`[v0]copy[vout]`, `[a0]acopy[aout]`);
  }

  const key = JSON.stringify([
    ...previewKey(input, row), previewW, previewH, inputArgs, filterParts,
    exportSourceStats(slices.map((slice) => slice.filePath)),
  ]);
  const videoDataUrl = await videoCache(key, async () => {
    const mp4Buf = await runFfmpegBuffer([
      "-v", "error",
      ...inputArgs,
      "-filter_complex", filterParts.join(";"),
      "-map", "[vout]",
      "-map", "[aout]",
      "-c:v", "libx264",
      "-profile:v", "baseline",
      "-level", "3.1",
      "-preset", "ultrafast",
      "-crf", "28",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", "96k",
      "-movflags", "frag_keyframe+empty_moov+default_base_moof",
      "-f", "mp4",
      "pipe:1",
    ]);
    if (!mp4Buf.byteLength) throw new Error("未能生成音画试看，请重试");
    return `data:video/mp4;base64,${mp4Buf.toString("base64")}`;
  });

  const totalDur = slices.reduce((acc, s) => acc + s.durationSec, 0);
  return {
    videoDataUrl,
    durationSec: Math.round(totalDur * 100) / 100,
    label:
      input.part === "open"
        ? `第 ${row.no} 条 · 高光开头 5 秒音画试看`
        : `第 ${row.no} 条 · 悬念收尾 5 秒音画试看`,
    width: previewW,
    height: previewH,
  };
}

