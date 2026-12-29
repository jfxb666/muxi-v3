import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeSeriesPackagingConfig,
  resolveSeriesDedupParams,
  SAFE_ZONE_PROFILES,
  type CutRowDto,
  type EpisodeItemDto,
  type ExportMp4ResultDto,
  type OutroItemDto,
  type SentenceAnchorDto,
  type SeriesPackagingConfigDto,
} from "../../shared/duanju-ipc";
import {
  type HardwareH264Encoder,
  buildH264VideoEncodeArgs,
  decodeMono16kPcm,
  detectHardwareH264Encoder,
  probeMedia,
  runFfmpeg,
} from "../media/ffmpeg";
import { getAppSettings } from "../storage/app-store";
import { escapeFfmpegFilterPath, resolveSystemChineseFontPath } from "./cover-poster";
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

type Canvas = { canvasWidth: number; canvasHeight: number; fps: number };

function plainLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
}

async function validateMusic(filePath: string, signal?: AbortSignal): Promise<string> {
  try {
    if (!(await fs.promises.stat(filePath)).isFile()) throw new Error();
    const info = await probeMedia(filePath);
    if (!info.hasAudio || info.durationSec <= 0) throw new Error();
    const samples = await decodeMono16kPcm(filePath, { durationSec: 0.15, signal });
    if (!samples.length) throw new Error();
    // A replacement can have the same path, size and timestamps. Hash once per batch.
    const digest = createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath, { signal })) digest.update(chunk);
    return digest.digest("hex");
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw new Error("TASK_CANCELLED");
    throw new Error("配乐文件不存在或没有可解码的音轨，请重新选择或关闭配乐");
  }
}

function bannerText(row: CutRowDto, columns: number): string {
  const chars = [...(plainLine(row.title) || plainLine(row.openText))];
  if (!chars.length) throw new Error(`第 ${row.no} 条缺少开场花字，请补充标题或开头台词`);
  if (chars.length <= columns) return chars.join("");
  const second = chars.length > columns * 2 ? [...chars.slice(columns, columns * 2 - 1), "…"] : chars.slice(columns);
  return chars.slice(0, columns).join("").trimEnd() + "\n" + second.join("").trimStart();
}

function seriesEffects(
  row: CutRowDto,
  packaging: SeriesPackagingConfigDto,
  anchors: SentenceAnchorDto[],
  { canvasWidth: width, canvasHeight: height }: Canvas,
) {
  const dedup = resolveSeriesDedupParams(packaging.dedupIntensity, row.no);
  const zone = SAFE_ZONE_PROFILES[packaging.safeZonePlatform];
  const safeWidth = width * (100 - zone.rightPct) / 100;
  const bannerSize = Math.max(1, Math.floor(Math.min(width * 0.06, height * 0.075)));
  const banner = packaging.enableHookTitleBanner
    ? bannerText(row, Math.max(1, Math.floor(safeWidth * 0.88 / bannerSize)))
    : "";
  const bodyOutDur = (row.endAbsSec - row.startAbsSec) / dedup.speedRatio;
  const cues = packaging.subtitleBurnInStyle === "off" ? [] : anchors.flatMap((anchor) => {
    const start = (Math.max(anchor.absStartSec, row.startAbsSec) - row.startAbsSec) / dedup.speedRatio;
    const end = (Math.min(anchor.absEndSec, row.endAbsSec) - row.startAbsSec) / dedup.speedRatio;
    if (!(end > start) || Math.round(end * 100) <= Math.round(start * 100)) return [];
    const text = plainLine(anchor.text);
    if (!text || /^(?:第\d+集\s*\d+(?:\.\d+)?s\s*台词段|(?:画面)?无字幕|暂无字幕|静音切点|[.。…\s]+)$/u.test(text)) return [];
    return [{ start, end, text }];
  }).sort((a, b) => a.start - b.start);
  const fontPath = banner || cues.length ? resolveSystemChineseFontPath() : null;
  return { version: 4, clipNo: row.no, packaging, dedup, bodyOutDur, banner, bannerSize, fontPath, safeWidth, cues };
}

type SeriesEffects = ReturnType<typeof seriesEffects>;

function assTimestamp(sec: number): string {
  const cs = Math.round(sec * 100);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

function seriesAss(effects: SeriesEffects, { canvasWidth: width, canvasHeight: height }: Canvas): string {
  const { packaging, safeWidth, cues } = effects;
  const { subtitleYRangePct } = SAFE_ZONE_PROFILES[packaging.safeZonePlatform];
  const [top, bottom] = packaging.safeZonePlatform === "off" ? [78, 92] : subtitleYRangePct;
  const band = height * (bottom - top) / 100;
  const x = Math.round(safeWidth / 2);
  const y = Math.round(height * (top + bottom) / 200);
  const size = Math.max(1, Math.floor(Math.min(width * 0.054, band * 0.42)));
  const outline = Math.max(1, Math.round(size / 14));
  const color = packaging.subtitleBurnInStyle === "viral_yellow" ? "&H0042E0FF"
    : packaging.subtitleBurnInStyle === "cinema_gold" ? "&H008AE6FD" : "&H00FFFFFF";
  const font = process.platform === "win32" ? "Microsoft YaHei" : "Noto Sans CJK SC";
  const events = cues.map(({ start, end, text }) => {
    // Make override blocks and escape sequences inert before inserting our own line breaks.
    const chars = [...text.replace(/\\/g, "＼").replace(/{/g, "｛").replace(/}/g, "｝")];
    const usableWidth = safeWidth * 0.90;
    const columns = chars.length * size <= usableWidth ? chars.length : Math.ceil(chars.length / 2);
    const fontSize = Math.max(1, Math.min(size, Math.floor(usableWidth / columns)));
    const content = chars.slice(0, columns).join("") +
      (columns < chars.length ? "\\N" + chars.slice(columns).join("") : "");
    return `Dialogue: 0,${assTimestamp(start)},${assTimestamp(end)},Main,,0,0,0,,{\\pos(${x},${y})\\fs${fontSize}}${content}`;
  });
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`,
    "WrapStyle: 2", "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Main,${font},${size},${color},&H000000FF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},1,5,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events, "",
  ].join("\n");
}

function textFilters(effects: SeriesEffects, canvas: Canvas, tempDir: string): string[] {
  const { banner, bannerSize, packaging, safeWidth, fontPath, bodyOutDur } = effects;
  const filters: string[] = [];
  if (banner) {
    const file = path.join(tempDir, "title.txt");
    fs.writeFileSync(file, banner, "utf8");
    const style = {
      viral_yellow: "fontcolor=0xFFE042:bordercolor=black:boxcolor=black@0.50",
      alert_red: "fontcolor=white:bordercolor=0xB91C1C:boxcolor=0xDC2626@0.82",
      news_white: "fontcolor=0x111827:bordercolor=white:boxcolor=white@0.92",
      cinema_gold: "fontcolor=0xFDE68A:bordercolor=0x1F2937:boxcolor=black@0.60",
    }[packaging.hookTitleStyle];
    const font = fontPath ? `fontfile='${escapeFfmpegFilterPath(fontPath)}'` : "font='Noto Sans CJK SC'";
    const pad = Math.max(1, Math.round(bannerSize * 0.22));
    const y = Math.ceil(canvas.canvasHeight * SAFE_ZONE_PROFILES[packaging.safeZonePlatform].topPct / 100) + 2 * pad;
    filters.push(`drawtext=${font}:textfile='${escapeFfmpegFilterPath(file)}':expansion=none:fontsize=${bannerSize}:${style}` +
      `:borderw=${Math.ceil(pad / 3)}:box=1:boxborderw=${pad}:line_spacing=${pad}` +
      `:x=(${safeWidth}-text_w)/2:y=${y}:enable='gte(t,0)*lt(t,${Math.min(3, bodyOutDur)})'`);
  }
  if (effects.cues.length) {
    const file = path.join(tempDir, "captions.ass");
    fs.writeFileSync(file, seriesAss(effects, canvas), "utf8");
    filters.push(`ass=filename='${escapeFfmpegFilterPath(file)}'`);
  }
  return filters;
}

type PackagedClip = Canvas & {
  effects: SeriesEffects;
  slices: ReturnType<typeof expandContinuousRangeToClips>;
  epByNum: Map<number, EpisodeItemDto>;
  overlayPath: string | null;
  outro?: OutroItemDto;
  gain: number;
  encoder: HardwareH264Encoder;
  finalMp4: string;
  signal?: AbortSignal;
};

function packagedGraph(options: PackagedClip, text: string[], outroAudio: boolean): string[] {
  const { canvasWidth: w, canvasHeight: h, fps, effects, slices, epByNum, overlayPath, outro, gain } = options;
  const { dedup, packaging, bodyOutDur } = effects;
  const body = bodyOutDur.toFixed(6);
  const args = ["-y", "-v", "error", "-filter_complex_threads", "2"];
  const graph: string[] = [];
  const format = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
  const silence = "anullsrc=channel_layout=stereo:sample_rate=48000";
  const alignAudio = (dur: string) => `apad=whole_dur=${dur},atrim=duration=${dur},asetpts=N/SR/TB`;
  const fit = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;
  const alignVideo = (dur: string) => `tpad=stop_mode=clone:stop_duration=1,trim=duration=${dur},setpts=PTS-STARTPTS`;

  // Concatenate before retiming. A cross-episode cut has one title, subtitle clock and BGM loop.
  slices.forEach((slice, i) => {
    const dur = slice.durationSec.toFixed(6);
    args.push("-ss", slice.sourceStartSec.toFixed(3), "-t", dur, "-i", slice.filePath);
    const audio = epByNum.get(slice.episodeNum)?.hasAudio === false ? silence + "," : `[${i}:a:0]`;
    graph.push(
      `[${i}:v:0]${fit},settb=AVTB,setpts=PTS-STARTPTS,trim=duration=${dur}[v${i}]`,
      `${audio}${format},${alignAudio(dur)}[a${i}]`,
    );
  });
  let next = slices.length;
  graph.push(
    slices.map((_, i) => `[v${i}]`).join("") + `concat=n=${next}:v=1:a=0[source]`,
    slices.map((_, i) => `[a${i}]`).join("") + `concat=n=${next}:v=0:a=1[voice]`,
  );
  const video: string[] = [];
  if (dedup.zoomRatio > 1) {
    const zoomW = Math.round(w * dedup.zoomRatio / 2) * 2;
    const zoomH = Math.round(h * dedup.zoomRatio / 2) * 2;
    video.push(`scale=${zoomW}:${zoomH},crop=${w}:${h}:(iw-${w})/2:(ih-${h})*0.32,setsar=1`,
      `eq=brightness=${dedup.eqBrightness}:contrast=${dedup.eqContrast}:saturation=${dedup.eqSaturation}`);
  }
  if (dedup.filmGrainStrength > 0) video.push(`noise=alls=${dedup.filmGrainStrength}:allf=t`);
  video.push(`setpts=(PTS-STARTPTS)/${dedup.speedRatio}`);
  // n starts at zero. Fill the first missing frame at t=0 without shifting every surviving PTS earlier.
  if (dedup.enableSmartFrameDrop) video.push("select='gt(mod(n,17),0)'");
  video.push(`fps=${fps}:start_time=0`, alignVideo(body));
  graph.push(`[source]${video.join(",")}[picture]`);
  if (overlayPath) {
    args.push("-i", overlayPath);
    graph.push(`[${next++}:v:0]scale=${w}:${h}[template]`, "[picture][template]overlay=0:0[overlaid]");
  }
  graph.push(`[${overlayPath ? "overlaid" : "picture"}]${text.join(",") || "null"}[body_v]`);

  const voice = [`atempo=${dedup.speedRatio}`, `volume=${gain.toFixed(1)}dB`, alignAudio(body)];
  if (packaging.bgmFilePath) {
    args.push("-stream_loop", "-1", "-i", packaging.bgmFilePath);
    // FFmpeg 8 needs both sidechain inputs to terminate on the same sample.
    graph.push(
      `[voice]${voice.join(",")},asplit=2[main][side]`,
      `[${next++}:a:0]${format},volume=${packaging.bgmVolumeDb}dB,${alignAudio(body)}[music]`,
      "[music][side]sidechaincompress=threshold=0.03:ratio=6:attack=30:release=350[ducked]",
      "[main][ducked]amix=inputs=2:duration=first:normalize=0[mix]",
    );
  } else {
    graph.push(`[voice]${voice.join(",")}[mix]`);
  }
  graph.push("[mix]alimiter=limit=0.89:attack=5:release=50:latency=1[body_a]");

  // The outro enters only after all body effects, in its original clock.
  if (outro) {
    const dur = outro.durationSec.toFixed(6);
    args.push("-t", dur, "-i", outro.filePath);
    const audio = outroAudio ? `[${next}:a:0]` : silence + ",";
    graph.push(
      `[${next}:v:0]${fit},fps=${fps},${alignVideo(dur)}[outro_v]`,
      `${audio}${format},${alignAudio(dur)}[outro_a]`,
      `[body_v][outro_v]concat=n=2:v=1:a=0,fps=${fps}[vout]`,
      "[body_a][outro_a]concat=n=2:v=0:a=1[aout]",
    );
  }
  return [
    ...args, "-filter_complex", graph.join(";"),
    "-map", outro ? "[vout]" : "[body_v]", "-map", outro ? "[aout]" : "[body_a]",
    "-t", (bodyOutDur + (outro?.durationSec ?? 0)).toFixed(6),
    "-metadata", `comment=muxi-v3-${effects.clipNo}-${randomUUID()}`,
  ];
}

async function renderPackagedClip(options: PackagedClip): Promise<number> {
  const { effects, encoder, signal, finalMp4, outro } = options;
  const temp = effects.banner || effects.cues.length ? fs.mkdtempSync(path.join(os.tmpdir(), "muxi-series-")) : null;
  try {
    const text = temp ? textFilters(effects, options, temp) : [];
    const args = packagedGraph(options, text, outro ? (await probeMedia(outro.filePath)).hasAudio : false);
    const encode = (codec: HardwareH264Encoder) => runFfmpeg([
      ...args, ...buildH264VideoEncodeArgs(codec, "series"),
      "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "128k",
      "-video_track_timescale", "90000", "-movflags", "+faststart", finalMp4,
    ], signal);
    try {
      await encode(encoder);
    } catch (err) {
      if (encoder === "libx264" || signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw err;
      await encode("libx264");
    }
    return (await probeMedia(finalMp4)).durationSec;
  } finally {
    if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function exportDirectMp4Clips(options: {
  sessionId?: string;
  outputDir: string;
  dramaTitle: string;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  rows: CutRowDto[];
  packaging?: SeriesPackagingConfigDto;
  anchors?: SentenceAnchorDto[];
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

  const packaging = normalizeSeriesPackagingConfig(options.packaging);
  const bgmDigest = packaging.bgmFilePath ? await validateMusic(packaging.bgmFilePath, signal) : undefined;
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
    const effects = seriesEffects(row, packaging, options.anchors ?? [], options);
    const expectedDurationSec = effects.bodyOutDur + (outro?.durationSec ?? 0);
    if (packaging.subtitleBurnInStyle !== "off" && !effects.cues.length) {
      onProgress?.(Math.round((idx / rows.length) * 100), `第 ${row.no} 条无有效台词，已跳过字幕烧录`);
    }
    const rendered = await deliverMp4({
      filePath: plannedOutputPaths[idx],
      clipNo: row.no,
      expectedDurationSec,
      recipe: {
        mode: "series", sessionId: options.sessionId, hardware: settings.enableHardwareAccel,
        canvasWidth, canvasHeight, fps, gain: row.audioGainDb, overlayPath, outro,
        effects, bgmDigest,
        slices: slices.map((slice) => ({ ...slice, hasAudio: epByNum.get(slice.episodeNum)?.hasAudio })),
      },
      sources: [
        ...slices.map((slice) => slice.filePath),
        options.templatePngPath,
        hardenedOverlayPath,
        outro?.filePath,
        packaging.bgmFilePath,
      ],
      signal,
      render: async (finalMp4) => {
        if (packaging.dedupIntensity !== "off" || effects.banner || effects.cues.length || packaging.bgmFilePath) {
          return renderPackagedClip({
            canvasWidth, canvasHeight, fps, effects, slices, epByNum, overlayPath, outro,
            gain: clampUserVolumeOffsetDb(row.audioGainDb ?? 0), encoder: hw.encoder, finalMp4, signal,
          });
        }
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
