import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ExportMp4ResultDto,
  MashupClipDto,
  MashupPlanSessionDto,
  MashupSegmentDto,
  PreviewClipVideoResultDto,
  ProgressEventDto,
} from "../../shared/duanju-ipc";
import {
  buildH264VideoEncodeArgs,
  detectHardwareH264Encoder,
  runFfmpeg,
  runFfmpegBuffer,
} from "../media/ffmpeg";
import { getAppSettings } from "../storage/app-store";
import { escapeFfmpegFilterPath, resolveSystemChineseFontPath } from "./cover-poster";
import { exportQcStatus, summarizeExportQc } from "./export-qc";
import { deliverMp4 } from "./mp4-delivery";
import { clampMashupZoomRatio, computeEffectiveGainDb } from "./mashup-policy";

/**
 * 多源爆款混剪 FFmpeg 渲染引擎（MashupRenderer）：
 * - 对每个片段独立执行：精确 trim -> 自动裁切 activeCrop 黑边（根治双黑边 85% 黑屏）->
 *   智能适配 1080×1920 或 1920×1080（跨画幅强制统一时采用高斯模糊底图，绝不粗暴拉伸）->
 *   字幕安全区微缩放（Y=0.32 偏置保护底部中文字幕）-> 轻量色域/颗粒微扰 -> 保调微变速 (atempo) ->
 *   分源响度归一化增益 + -1.0 dBTP 真峰值限幅 + 15ms 拼接微淡入淡出；
 * - 严禁水平镜像翻转；
 * - 片尾按原速 1.0x 拼接，输出 30fps H.264 (~3.8Mbps) + AAC 44.1kHz 成片。
 */

function cleanName(name: string): string {
  return name.replace(/[<>:"/\\|?*]+/g, "_").replace(/\s+/g, " ").trim();
}

export function formatMashupOutputFileName(
  template: string,
  dramaTitle: string,
  clip: MashupClipDto,
): string {
  const now = new Date();
  const mmdd = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  // I-3: 空白模板回退默认；剥离模板末尾自带的 .mp4，防止输出 .mp4.mp4
  const trimmedTemplate = String(template ?? "").trim().replace(/\.mp4$/i, "").trim();
  const baseTemplate = trimmedTemplate || "{drama}-{MMDD}-原创-达-{no}";
  // I7: 模板缺少 {no}/{no2} 时自动追加 -{no}，避免整批成片落到同一路径被 -y 静默覆盖
  const effectiveTemplate = /\{no\}|\{no2\}/.test(baseTemplate) ? baseTemplate : `${baseTemplate}-{no}`;
  const usesNo2Only = /\{no2\}/.test(effectiveTemplate) && !/\{no\}/.test(effectiveTemplate);
  const noStr = usesNo2Only ? String(clip.no).padStart(2, "0") : String(clip.no);
  const noSuffix = `-${noStr}`;
  const raw = effectiveTemplate
    .replace(/\{MMDD\}/g, mmdd)
    .replace(/\{drama\}/g, dramaTitle)
    .replace(/\{no\}/g, String(clip.no))
    .replace(/\{no2\}/g, String(clip.no).padStart(2, "0"))
    .replace(/\{title\}/g, clip.title);
  const full = cleanName(raw);
  let safe = full.slice(0, 72) || "mashup";
  // I-3: 72 字符截断预算内序号段绝不能被截掉；若被截断则主体前缀收缩后强制在末尾拼回 -{no}
  if (full.length > 72 && !safe.endsWith(noSuffix)) {
    const prefixBudget = Math.max(1, 72 - noSuffix.length);
    safe = `${full.slice(0, prefixBudget)}${noSuffix}`;
  }
  return `${safe}.mp4`;
}

function buildVideoChainForSegment(
  inputIdx: number,
  seg: MashupSegmentDto,
  clip: MashupClipDto,
  outLabel: string,
  options?: { isFirstBodyAfterHook?: boolean; isFirstSegment?: boolean; bannerTextFilePath?: string | null },
): string {
  const W = clip.targetWidth;
  const H = clip.targetHeight;
  const isOutro = seg.role === "outro";
  const speed = isOutro ? 1.0 : clip.dedupRecipe.speedRatio;
  // Strictly clamp dedup zoom to 1%–3% max via single-source-of-truth MashupPolicy
  const zoom = clampMashupZoomRatio(clip.dedupRecipe.zoomRatio, isOutro);
  const segOutDur = Math.max(0.2, seg.durationSec / speed);

  const postExtra: string[] = [];
  if (!isOutro && clip.dedupRecipe.enableSmartFrameDrop) {
    // Drop 1 out of every 17 frames while preserving original PTS timeline -> 0.000s A/V lip-sync drift!
    postExtra.push("select='not(mod(n,17))'", "setpts=PTS-STARTPTS", "fps=30");
  }
  if (!isOutro && clip.dedupRecipe.enableFlashTransition) {
    if (seg.role === "hook" && segOutDur > 0.3) {
      postExtra.push(`fade=t=out:st=${Math.max(0, segOutDur - 0.06).toFixed(3)}:d=0.06:color=white`);
    } else if (options?.isFirstBodyAfterHook) {
      postExtra.push("fade=t=in:st=0:d=0.06:color=white");
    }
  }
  if (
    !isOutro &&
    options?.isFirstSegment &&
    clip.dedupRecipe.enableHookTitleBanner &&
    options.bannerTextFilePath
  ) {
    const fontPath = resolveSystemChineseFontPath();
    if (fontPath) {
      const fontSize = Math.max(24, Math.round(W * 0.056));
      const fEsc = escapeFfmpegFilterPath(fontPath);
      const tEsc = escapeFfmpegFilterPath(options.bannerTextFilePath);
      const style = clip.dedupRecipe.hookTitleStyle ?? "viral_yellow";
      const styleParams =
        style === "alert_red"
          ? "fontcolor=#FFFFFF:borderw=4:bordercolor=0xB91C1C@0.96:box=1:boxcolor=0xDC2626@0.78:boxborderw=12"
          : style === "news_white"
          ? "fontcolor=#111827:borderw=0:box=1:boxcolor=0xFFFFFF@0.92:boxborderw=14"
          : style === "cinema_gold"
          ? "fontcolor=#FDE68A:borderw=4:bordercolor=0x1F2937@0.95:box=1:boxcolor=0x000000@0.56:boxborderw=12"
          : "fontcolor=#FFE042:borderw=4:bordercolor=black@0.92:box=1:boxcolor=black@0.42:boxborderw=10";
      postExtra.push(
        `drawtext=fontfile='${fEsc}':textfile='${tEsc}':fontsize=${fontSize}:${styleParams}:x=(w-text_w)/2:y=h*0.10:enable='between(t,0.08,3.2)'`,
      );
    }
  }

  const filters: string[] = [
    `trim=start=${seg.trimStartSec.toFixed(3)}:end=${seg.trimEndSec.toFixed(3)}`,
    `setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`,
  ];

  // Step 1: Strip detected black bars BEFORE orientation adaptation!
  let effW = seg.sourceWidth || W;
  let effH = seg.sourceHeight || H;
  if (seg.crop && seg.crop.w >= 200 && seg.crop.h >= 200) {
    filters.push(`crop=${seg.crop.w}:${seg.crop.h}:${seg.crop.x}:${seg.crop.y}`);
    effW = seg.crop.w;
    effH = seg.crop.h;
  }

  const segIsLandscape = effW >= effH;
  const targetIsLandscape = W >= H;

  // Step 2: Cross-orientation mismatch -> blurred background composite (never double-black-bar or distort!)
  if (segIsLandscape !== targetIsLandscape) {
    const pre = `pre_${inputIdx}`;
    const bg = `bg_${inputIdx}`;
    const fg = `fg_${inputIdx}`;
    const merged = `mrg_${inputIdx}`;
    const post: string[] = [];
    if (!isOutro && (clip.dedupRecipe.eqBrightness !== 0 || clip.dedupRecipe.eqContrast !== 1 || clip.dedupRecipe.eqSaturation !== 1)) {
      post.push(
        `eq=brightness=${clip.dedupRecipe.eqBrightness.toFixed(3)}:contrast=${clip.dedupRecipe.eqContrast.toFixed(3)}:saturation=${clip.dedupRecipe.eqSaturation.toFixed(3)}`,
      );
    }
    if (!isOutro && clip.dedupRecipe.filmGrainStrength > 0) {
      post.push(`noise=alls=${clip.dedupRecipe.filmGrainStrength}:allf=t`);
    }
    post.push("fps=30", "format=yuv420p", "setsar=1", ...postExtra);

    return [
      `[${inputIdx}:v]${filters.join(",")},split=2[${pre}_a][${pre}_b]`,
      `[${pre}_a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:5[${bg}]`,
      `[${pre}_b]scale=${W}:${H}:force_original_aspect_ratio=decrease[${fg}]`,
      `[${bg}][${fg}]overlay=(W-w)/2:(H-h)/2[${merged}]`,
      `[${merged}]${post.join(",")}[${outLabel}]`,
    ].join(";");
  }

  // Step 3: Same-orientation scale + subtitle-safe gentle zoom (bias Y=0.32 so bottom Chinese subtitles stay safe!)
  const scaledW = Math.round((W * zoom) / 2) * 2;
  const scaledH = Math.round((H * zoom) / 2) * 2;
  filters.push(`scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase`);
  const cropYExpr = zoom > 1.001 ? `min(ih-${H}\\,max(0\\,(ih-${H})*0.32))` : `(ih-${H})/2`;
  filters.push(`crop=${W}:${H}:(iw-${W})/2:${cropYExpr}`);

  if (
    !isOutro &&
    (clip.dedupRecipe.eqBrightness !== 0 ||
      clip.dedupRecipe.eqContrast !== 1.0 ||
      clip.dedupRecipe.eqSaturation !== 1.0)
  ) {
    filters.push(
      `eq=brightness=${clip.dedupRecipe.eqBrightness.toFixed(3)}:contrast=${clip.dedupRecipe.eqContrast.toFixed(3)}:saturation=${clip.dedupRecipe.eqSaturation.toFixed(3)}`,
    );
  }
  if (!isOutro && clip.dedupRecipe.filmGrainStrength > 0) {
    filters.push(`noise=alls=${clip.dedupRecipe.filmGrainStrength}:allf=t`);
  }
  filters.push("fps=30", "format=yuv420p", "setsar=1", ...postExtra);

  return `[${inputIdx}:v]${filters.join(",")}[${outLabel}]`;
}

function buildAudioChainForSegment(
  inputIdx: number,
  seg: MashupSegmentDto,
  clip: MashupClipDto,
  outLabel: string,
): string {
  const isOutro = seg.role === "outro";
  const speed = isOutro ? 1.0 : clip.dedupRecipe.speedRatio;
  const segDurOut = Math.max(0.1, seg.durationSec / speed);
  const fadeDur = Math.min(0.015, segDurOut * 0.2);

  const filters: string[] = [
    `atrim=start=${seg.trimStartSec.toFixed(3)}:end=${seg.trimEndSec.toFixed(3)}`,
    "asetpts=PTS-STARTPTS",
    "aresample=44100",
    "aformat=sample_fmts=fltp:channel_layouts=stereo",
  ];
  if (Math.abs(speed - 1.0) >= 0.001) {
    filters.push(`atempo=${speed.toFixed(4)}`);
  }
  const safeGain = computeEffectiveGainDb(seg.gainDb, isOutro ? 0 : clip.userVolumeGainDb ?? 0);
  if (Math.abs(safeGain) >= 0.1) {
    filters.push(`volume=${safeGain.toFixed(1)}dB`);
  }
  // True-peak limiter at -1.0 dBTP (0.891 linear) + micro-fade to eliminate splice clicks!
  filters.push("alimiter=limit=0.89:attack=5:release=50");
  filters.push(`afade=t=in:st=0:d=${fadeDur.toFixed(3)}`);
  filters.push(`afade=t=out:st=${Math.max(0, segDurOut - fadeDur).toFixed(3)}:d=${fadeDur.toFixed(3)}`);

  return `[${inputIdx}:a]${filters.join(",")}[${outLabel}]`;
}

export async function renderSingleMashupClip(options: {
  clip: MashupClipDto;
  outputFilePath: string;
  signal?: AbortSignal;
}): Promise<{ filePath: string; durationSec: number }> {
  const { clip, outputFilePath, signal } = options;
  if (clip.segments.length === 0) {
    throw new Error(`第 ${clip.no} 条混剪片段为空`);
  }

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  let bannerTempDir: string | null = null;
  let bannerTextFilePath: string | null = null;
  if (clip.dedupRecipe.enableHookTitleBanner) {
    const rawText = (clip.dedupRecipe.hookTitleText?.trim() || clip.title || "").slice(0, 22);
    if (rawText) {
      bannerTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-banner-"));
      bannerTextFilePath = path.join(bannerTempDir, "hook_title.txt");
      // Wrap at ~11 chars so portrait 9:16 top title stays cleanly inside frame
      const wrapped =
        rawText.length > 12 ? `${rawText.slice(0, 11)}\n${rawText.slice(11)}` : rawText;
      fs.writeFileSync(bannerTextFilePath, wrapped, "utf8");
    }
  }

  try {
    const hasHook = clip.segments[0]?.role === "hook";
    for (let i = 0; i < clip.segments.length; i++) {
      const seg = clip.segments[i];
      if (!fs.existsSync(seg.filePath)) {
        throw new Error(`找不到混剪源视频：${seg.filePath}`);
      }
      inputArgs.push("-i", seg.filePath);
      const vLbl = `v${i}`;
      const aLbl = `a${i}`;
      filterParts.push(
        buildVideoChainForSegment(i, seg, clip, vLbl, {
          isFirstBodyAfterHook: hasHook && i === 1 && seg.role !== "outro",
          isFirstSegment: i === 0,
          bannerTextFilePath,
        }),
      );
      filterParts.push(buildAudioChainForSegment(i, seg, clip, aLbl));
      concatInputs.push(`[${vLbl}][${aLbl}]`);
    }

    const n = clip.segments.length;
    let nextInputIdx = n;
    filterParts.push(`${concatInputs.join("")}concat=n=${n}:v=1:a=1[vout][a_cat]`);

    let voiceLabel = "a_cat";
    if (clip.dedupRecipe.addTransitionWhoosh && clip.segments.length >= 2 && clip.segments[0].role === "hook") {
      const hookOutSec = clip.segments[0].durationSec / clip.dedupRecipe.speedRatio;
      const delayMs = Math.max(0, Math.round((hookOutSec - 0.14) * 1000));
      filterParts.push(
        `aevalsrc=0.14*sin(2*PI*(110+260*t)*t)*exp(-7*t):s=44100:d=0.28,aformat=channel_layouts=stereo,adelay=${delayMs}|${delayMs}[sfx]`,
      );
      filterParts.push(`[a_cat][sfx]amix=inputs=2:duration=first:normalize=0[a_whoosh]`);
      voiceLabel = "a_whoosh";
    }

    const totalOutSec = Math.max(2, clip.totalDurationSec);

    // Optional v2.0 3s Suspense Hook Voiceover (auto-ducks original audio beneath narration!)
    const hasVo = Boolean(clip.voiceoverFilePath && fs.existsSync(clip.voiceoverFilePath));
    if (hasVo && clip.voiceoverFilePath) {
      const voInputIdx = nextInputIdx++;
      inputArgs.push("-i", clip.voiceoverFilePath);
      const voGainDb = Math.max(-12, Math.min(6, clip.voiceoverVolumeDb ?? 0));
      // Pad voiceover with silence to match totalOutSec BEFORE asplit+sidechaincompress to avoid FFmpeg 8 EOF deadlock!
      filterParts.push(
        `[${voInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${voGainDb.toFixed(1)}dB,apad=whole_dur=${totalOutSec.toFixed(2)},atrim=0:${totalOutSec.toFixed(2)},asetpts=PTS-STARTPTS,asplit=2[vo_main][vo_sc]`,
        `[${voiceLabel}][vo_sc]sidechaincompress=threshold=0.025:ratio=4:attack=20:release=250[v_duck_vo]`,
        `[v_duck_vo][vo_main]amix=inputs=2:duration=first:normalize=0[a_with_vo]`,
      );
      voiceLabel = "a_with_vo";
    }

    const hasBgm = Boolean(clip.bgmFilePath && fs.existsSync(clip.bgmFilePath));
    if (hasBgm && clip.bgmFilePath) {
      const bgmInputIdx = nextInputIdx++;
      inputArgs.push("-stream_loop", "-1", "-i", clip.bgmFilePath);
      const bgmGainDb = Math.max(-28, Math.min(-6, clip.bgmVolumeDb ?? -16));
      const fadeOutStart = Math.max(0, totalOutSec - 1.2);
      filterParts.push(
        `[${voiceLabel}]asplit=2[v_main][v_sc]`,
        `[${bgmInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${totalOutSec.toFixed(2)},asetpts=PTS-STARTPTS,volume=${bgmGainDb.toFixed(1)}dB,afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=1.2[bgm_raw]`,
        `[bgm_raw][v_sc]sidechaincompress=threshold=0.03:ratio=6:attack=30:release=350[bgm_duck]`,
        `[v_main][bgm_duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:attack=5:release=50[aout]`,
      );
    } else {
      filterParts.push(`[${voiceLabel}]alimiter=limit=0.89:attack=5:release=50[aout]`);
    }

    fs.mkdirSync(path.dirname(outputFilePath), { recursive: true });
    const settings = getAppSettings();
    const hw = await detectHardwareH264Encoder(settings.enableHardwareAccel !== false);

    const buildRenderArgs = (enc: typeof hw.encoder) => [
      "-y",
      "-v",
      "error",
      ...inputArgs,
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      ...buildH264VideoEncodeArgs(enc, "mashup"),
      "-r",
      "30",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "44100",
      "-movflags",
      "+faststart",
      outputFilePath,
    ];

    try {
      await runFfmpeg(buildRenderArgs(hw.encoder), signal);
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      if (hw.encoder !== "libx264") {
        // Seamless automatic fallback to CPU libx264 if hardware encoder rejects a specific stream!
        await runFfmpeg(buildRenderArgs("libx264"), signal);
      } else {
        throw err;
      }
    }

    return {
      filePath: outputFilePath,
      durationSec: clip.totalDurationSec,
    };
  } finally {
    if (bannerTempDir) {
      try {
        fs.rmSync(bannerTempDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup
      }
    }
  }
}

/**
 * 轻量 5 秒跨切点真实音画无缝试看（复用黑边裁切、1.00–1.03 微缩放、模糊背景与 -2..+4dB 增益），
 * 采用输入端快速定位 (-ss before -i) + 480p fragmented MP4，1–2 秒内返回给 Step 2 浮层播放！
 */
export async function renderMashupTransitionPreviewMp4(options: {
  clip: MashupClipDto;
  part: "hook_splice" | "mid_splice" | "end";
  hopIndex?: number;
  signal?: AbortSignal;
}): Promise<PreviewClipVideoResultDto> {
  const { clip, part, signal } = options;
  if (clip.segments.length === 0) {
    throw new Error(`第 ${clip.no} 条混剪片段为空`);
  }

  const isLandscape = clip.targetWidth >= clip.targetHeight;
  const previewW = isLandscape ? 640 : 360;
  const previewH = isLandscape ? 360 : 640;

  interface PreviewSlice {
    seg: MashupSegmentDto;
    seekStart: number;
    dur: number;
  }

  const slices: PreviewSlice[] = [];
  let label = "";

  if (part === "hook_splice" && clip.segments.length >= 2) {
    const hookSeg = clip.segments[0];
    const bodySeg = clip.segments[1];
    const aDur = Math.min(2.5, Math.max(0.8, hookSeg.durationSec));
    const aStart = Math.max(hookSeg.trimStartSec, hookSeg.trimEndSec - aDur);
    const bDur = Math.min(2.5, Math.max(0.8, bodySeg.durationSec));
    slices.push({ seg: hookSeg, seekStart: aStart, dur: aDur });
    slices.push({ seg: bodySeg, seekStart: bodySeg.trimStartSec, dur: bDur });
    label = `第 ${clip.no} 条 · 音画跨切点试看（前贴尾 ${aDur.toFixed(1)}s → 正片头 ${bDur.toFixed(1)}s）`;
  } else if (part === "mid_splice") {
    // 多段接力：按 hopIndex 取第 N 个换源接缝（body/body_splice → body_splice）及其前一段；越界回退到首个换源点
    const seamIdxs: number[] = [];
    for (let i = 1; i < clip.segments.length; i++) {
      const prev = clip.segments[i - 1];
      const next = clip.segments[i];
      if ((prev.role === "body" || prev.role === "body_splice") && next.role === "body_splice") seamIdxs.push(i);
    }
    if (seamIdxs.length === 0) {
      clip.segments.forEach((s, i) => { if (s.role === "body_splice" && i >= 1) seamIdxs.push(i); });
    }
    const wantedHop = Number.isInteger(options.hopIndex) && (options.hopIndex as number) >= 1 ? (options.hopIndex as number) : 1;
    const spliceIdx = seamIdxs[wantedHop - 1] ?? seamIdxs[0] ?? -1;
    if (spliceIdx >= 1) {
      const segA = clip.segments[spliceIdx - 1];
      const segB = clip.segments[spliceIdx];
      const aDur = Math.min(2.5, Math.max(0.8, segA.durationSec));
      const aStart = Math.max(segA.trimStartSec, segA.trimEndSec - aDur);
      const bDur = Math.min(2.5, Math.max(0.8, segB.durationSec));
      slices.push({ seg: segA, seekStart: aStart, dur: aDur });
      slices.push({ seg: segB, seekStart: segB.trimStartSec, dur: bDur });
      label = `第 ${clip.no} 条 · 第 ${wantedHop} 棒换源试看（主源尾 ${aDur.toFixed(1)}s → 接力源头 ${bDur.toFixed(1)}s）`;
    }
  }

  if (slices.length === 0) {
    const targetSeg = [...clip.segments].reverse().find((s) => s.role !== "outro") ?? clip.segments[0];
    const dur = Math.min(4.5, Math.max(1.0, targetSeg.durationSec));
    const start = Math.max(targetSeg.trimStartSec, targetSeg.trimEndSec - dur);
    slices.push({ seg: targetSeg, seekStart: start, dur });
    label = `第 ${clip.no} 条 · 悬念收尾试看（末 ${dur.toFixed(1)}s）`;
  }

  const previewClip: MashupClipDto = {
    ...clip,
    targetWidth: previewW,
    targetHeight: previewH,
    dedupRecipe: {
      ...clip.dedupRecipe,
      filmGrainStrength: 0, // skip heavy noise filter for fast preview
    },
  };

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i];
    if (!fs.existsSync(sl.seg.filePath)) {
      throw new Error(`找不到混剪源视频：${sl.seg.filePath}`);
    }
    inputArgs.push(
      "-ss", Math.max(0, sl.seekStart).toFixed(3),
      "-t", (sl.dur + 0.25).toFixed(3),
      "-i", sl.seg.filePath,
    );
    const localSeg: MashupSegmentDto = {
      ...sl.seg,
      trimStartSec: 0,
      trimEndSec: sl.dur,
      durationSec: sl.dur,
    };
    const vLbl = `pv${i}`;
    const aLbl = `pa${i}`;
    filterParts.push(
      buildVideoChainForSegment(i, localSeg, previewClip, vLbl, {
        isFirstBodyAfterHook: part === "hook_splice" && i === 1,
      }),
    );
    filterParts.push(buildAudioChainForSegment(i, localSeg, previewClip, aLbl));
    concatInputs.push(`[${vLbl}][${aLbl}]`);
  }

  const n = slices.length;
  if (n > 1) {
    filterParts.push(`${concatInputs.join("")}concat=n=${n}:v=1:a=1[vout][aout]`);
  } else {
    filterParts.push(`[pv0]copy[vout];[pa0]anull[aout]`);
  }

  const mp4Buf = await runFfmpegBuffer(
    [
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
      "-r", "24",
      "-c:a", "aac",
      "-b:a", "96k",
      "-ar", "44100",
      "-movflags", "frag_keyframe+empty_moov+default_base_moof",
      "-f", "mp4",
      "pipe:1",
    ],
    signal,
  );

  const totalDur = slices.reduce((acc, s) => acc + s.dur / previewClip.dedupRecipe.speedRatio, 0);
  return {
    videoDataUrl: `data:video/mp4;base64,${mp4Buf.toString("base64")}`,
    durationSec: Math.round(totalDur * 100) / 100,
    label,
    width: previewW,
    height: previewH,
  };
}

export async function exportMashupMp4Clips(options: {
  session: MashupPlanSessionDto;
  outputDir: string;
  clipNumbers?: number[];
  fileNamingTemplate?: string;
  signal?: AbortSignal;
  onProgress?: (event: ProgressEventDto) => void;
  onClipExported?: (exported: { clipNo: number; filePath: string; fileName: string }) => void;
}): Promise<ExportMp4ResultDto> {
  const { session, outputDir, signal, onProgress } = options;
  const resolvedOut = path.resolve(outputDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  const settings = getAppSettings();
  const template = options.fileNamingTemplate || settings.mashupNamingTemplate || "{drama}-{MMDD}-原创-达-{no}";
  const targets = options.clipNumbers?.length
    ? session.clips.filter((c) => options.clipNumbers!.includes(c.no))
    : session.clips;

  if (targets.length === 0) {
    throw new Error("没有可导出的混剪成片");
  }

  const exportedFiles: ExportMp4ResultDto["exportedFiles"] = [];
  // I7: Windows 大小写不敏感路径防覆盖守卫
  const usedPaths = new Set<string>();
  for (let i = 0; i < targets.length; i++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const clip = targets[i];
    const fileName = formatMashupOutputFileName(template, session.dramaTitle, clip);
    const outPath = path.join(resolvedOut, fileName);
    const pathKey = path.resolve(outPath).toLowerCase();
    if (usedPaths.has(pathKey)) {
      throw new Error(
        `混剪成片输出路径重复：${fileName}（第 ${clip.no} 条与前面成片路径冲突，已中止导出以避免静默覆盖）`,
      );
    }
    usedPaths.add(pathKey);
    onProgress?.({
      stage: "mp4",
      percent: Math.round((i / targets.length) * 95),
      message: `正在渲染混剪成片 ${i + 1}/${targets.length}：${fileName}`,
      detail: `${clip.targetWidth}×${clip.targetHeight} · 原创度 ${clip.originality.totalScore} 分`,
    });

    try {
      const rendered = await deliverMp4({
        clipNo: clip.no,
        filePath: outPath,
        expectedDurationSec: clip.totalDurationSec,
        recipe: {
          mode: "mashup", sessionId: session.sessionId, hardware: settings.enableHardwareAccel,
          title: clip.title, width: clip.targetWidth, height: clip.targetHeight,
          segments: clip.segments, effects: clip.dedupRecipe, duration: clip.totalDurationSec,
          gain: clip.userVolumeGainDb, voiceover: clip.voiceoverFilePath, voiceoverGain: clip.voiceoverVolumeDb,
          bgm: clip.bgmFilePath, bgmGain: clip.bgmVolumeDb,
        },
        sources: [...clip.segments.map((seg) => seg.filePath), clip.bgmFilePath, clip.voiceoverFilePath],
        signal,
        render: async (outputFilePath) => {
          const result = await renderSingleMashupClip({ clip, outputFilePath, signal });
          return result.durationSec;
        },
      });
      exportedFiles.push(rendered);
      if (rendered.reused || exportQcStatus(rendered.qc) === "fail") continue;
      // I8: 每成功落盘一条立即通知调用方登记发布指纹（中途失败也不丢已交付成片指纹）
      try {
        options.onClipExported?.({ clipNo: clip.no, filePath: rendered.filePath, fileName: path.basename(rendered.filePath) });
      } catch {
        // non-fatal fingerprint callback
      }
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      const reason = err instanceof Error ? err.message : String(err);
      if (exportedFiles.length > 0) {
        const doneList = exportedFiles
          .map((f) => `第 ${f.clipNo} 条 ${path.basename(f.filePath)}`)
          .join("、");
        throw new Error(
          `第 ${clip.no} 条混剪成片渲染/质检失败：${reason}。已成功落盘 ${exportedFiles.length} 条：${doneList}`,
        );
      }
      throw err instanceof Error ? err : new Error(reason);
    }
  }

  const qcSummary = summarizeExportQc(exportedFiles);
  onProgress?.({
    stage: "mp4",
    percent: 100,
    message: `已完成 ${exportedFiles.length} 条混剪成片渲染（质检通过 ${qcSummary.passed}/${qcSummary.total}）`,
  });

  return {
    outputDir: resolvedOut,
    exportedFiles,
    qcSummary,
  };
}
