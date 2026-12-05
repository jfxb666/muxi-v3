import { spawn } from "node:child_process";
import { ffprobeMedia, resolveFfmpegPath, type ProbeResult } from "./ffmpeg";
import fs from "node:fs";

export interface QaCheck {
  checkId: string;
  category: string;
  severity: "blocker" | "warning" | "info";
  status: "passed" | "warning" | "failed" | "needs_review";
  observedValue: string;
  expectedRange: string;
  message: string;
  recommendedAction: string;
}

export interface QaResult {
  overallStatus: "passed" | "warning" | "failed" | "needs_review";
  checks: QaCheck[];
  probe: ProbeResult | null;
}

export interface QaInput {
  outputPath: string;
  expectedDurationMs: number;
  expectedMinWidth?: number;
  expectedMinHeight?: number;
  requiresAudio?: boolean;
  /** 计划拼接点（毫秒，相对成片起点）。提供时会校验每个衔接点是否出现黑场或闪帧。 */
  expectedCutsMs?: number[];
}

interface MediaSegment {
  startMs: number;
  endMs: number;
}

export interface LumaSample {
  timeMs: number;
  yavg: number;
}

export interface JoinIssue {
  cutMs: number;
  kind: "black_gap" | "flash";
  detail: string;
}

export interface SubtitleMarginStat {
  framesAnalyzed: number;
  textFrames: number;
  minBottomMarginRatio: number | null;
  minBottomMarginPx: number | null;
  sampleFrameIndex: number | null;
}

export interface GrayFrames {
  width: number;
  height: number;
  frameSize: number;
  frames: Buffer[];
}

interface MediaScan {
  blackSegments: MediaSegment[];
  silenceSegments: MediaSegment[];
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  lumaSamples: LumaSample[];
}

const SCAN_TIMEOUT_MS = 10 * 60 * 1000;
const FRAME_SAMPLE_WIDTH = 320;
const FRAME_SAMPLE_MAX_FRAMES = 300;
const FRAME_SAMPLE_MAX_BYTES = 160 * 1024 * 1024;
const SUBTITLE_BAND_TOP_RATIO = 0.7;
const SUBTITLE_BRIGHT_THRESHOLD = 190;
const SUBTITLE_SAFE_MARGIN_RATIO = 0.03;

function secToMs(value: string): number {
  return Math.round(Number(value) * 1000);
}

export function parseBlackDetect(stderr: string): MediaSegment[] {
  const segments: MediaSegment[] = [];
  const re = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stderr)) !== null) {
    segments.push({ startMs: secToMs(match[1]), endMs: secToMs(match[2]) });
  }
  return segments;
}

export function parseSilenceDetect(stderr: string): MediaSegment[] {
  const segments: MediaSegment[] = [];
  const starts: number[] = [];
  const startRe = /silence_start:\s*(-?[\d.]+)/g;
  const endRe = /silence_end:\s*([\d.]+)/g;
  let match: RegExpExecArray | null;
  while ((match = startRe.exec(stderr)) !== null) starts.push(secToMs(match[1]));
  const ends: number[] = [];
  while ((match = endRe.exec(stderr)) !== null) ends.push(secToMs(match[1]));
  const count = Math.max(starts.length, ends.length);
  for (let i = 0; i < count; i += 1) {
    const start = starts[i] ?? 0;
    const end = ends[i];
    if (end !== undefined && end >= start) segments.push({ startMs: start, endMs: end });
  }
  return segments;
}

export function parseVolumeDetect(stderr: string): { meanDb: number | null; maxDb: number | null } {
  const mean = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(stderr);
  const max = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(stderr);
  return {
    meanDb: mean ? Number(mean[1]) : null,
    maxDb: max ? Number(max[1]) : null,
  };
}

/**
 * 量一条成片的最大音量（dB）。
 *
 * 为什么需要它：静音段的渲染方式是**插入静音音轨**（`ffmpeg.ts:141-150` 的 anullsrc），
 * 所以「方案全段静音」的成片里**一定**有音频流，只是内容无声。用「有没有音轨」判断静音段
 * 会把正确产物判成错误（验收里当场见过：`方案全段静音，但成片里仍有音轨`）。
 * 真正的判据是「这条音轨有没有声音」，也就是 max_volume。
 */
export async function measureMaxVolumeDb(outputPath: string): Promise<number | null> {
  try {
    const result = await runFfmpegCapture(outputPath, [
      "-af",
      "volumedetect",
      "-vn",
      "-f",
      "null",
      "-",
    ]);
    return parseVolumeDetect(result.stderr).maxDb;
  } catch {
    return null;
  }
}

export function parseSignalStats(output: string): LumaSample[] {
  const samples: LumaSample[] = [];
  let pendingTimeMs: number | null = null;
  for (const line of output.split(/\r?\n/)) {
    const timeMatch = line.match(/pts_time:\s*(-?[0-9]+(?:\.[0-9]+)?)/);
    if (timeMatch) {
      pendingTimeMs = Math.round(Number(timeMatch[1]) * 1000);
      continue;
    }
    const yavgMatch = line.match(/lavfi\.signalstats\.YAVG=([0-9]+(?:\.[0-9]+)?)/);
    if (yavgMatch) {
      if (pendingTimeMs === null) continue;
      samples.push({ timeMs: pendingTimeMs, yavg: Number(yavgMatch[1]) });
      pendingTimeMs = null;
    }
  }
  return samples.sort((a, b) => a.timeMs - b.timeMs);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * 检出孤立闪帧（如拼接处的一帧闪白/闪黑）。
 * 判定逻辑：该帧亮度显著偏离左右两侧的局部中位数，而左右两侧彼此接近（因此真实的硬切不会被误判）。
 */
export function detectFlashFrames(
  values: number[],
  options: { delta?: number; windowRadius?: number; neighborTolerance?: number } = {}
): number[] {
  const delta = options.delta ?? 60;
  const radius = options.windowRadius ?? 2;
  const neighborTolerance = options.neighborTolerance ?? 20;
  const flagged: number[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const left = values.slice(Math.max(0, index - radius), index);
    const right = values.slice(index + 1, Math.min(values.length, index + 1 + radius));
    if (left.length === 0 || right.length === 0) continue;
    const leftMedian = median(left);
    const rightMedian = median(right);
    if (Math.abs(leftMedian - rightMedian) > neighborTolerance) continue;
    const baseline = (leftMedian + rightMedian) / 2;
    if (Math.abs(values[index] - baseline) > delta) flagged.push(index);
  }
  return flagged;
}

/**
 * 校验计划拼接点：衔接处不应出现黑场或闪帧。
 */
export function analyzeJoinIntegrity(
  samples: LumaSample[],
  expectedCutsMs: number[],
  options: { windowMs?: number } = {}
): JoinIssue[] {
  const windowMs = options.windowMs ?? 250;
  const issues: JoinIssue[] = [];
  if (samples.length === 0) return issues;
  for (const cutMs of expectedCutsMs) {
    const inWindow = samples.filter((s) => Math.abs(s.timeMs - cutMs) <= windowMs);
    const baselineSamples = [
      ...samples.filter((s) => s.timeMs >= cutMs - 1200 && s.timeMs <= cutMs - windowMs - 50),
      ...samples.filter((s) => s.timeMs >= cutMs + windowMs + 50 && s.timeMs <= cutMs + 1200),
    ].map((s) => s.yavg);
    const baseline = baselineSamples.length > 0 ? median(baselineSamples) : null;
    if (baseline !== null && baseline >= 30) {
      const darkest = inWindow.reduce<LumaSample | null>((min, item) => (min === null || item.yavg < min.yavg ? item : min), null);
      if (darkest && darkest.yavg <= Math.max(22, baseline * 0.3)) {
        issues.push({
          cutMs,
          kind: "black_gap",
          detail: `${cutMs}ms 衔接点出现黑场（亮度 ${darkest.yavg.toFixed(0)}，基准 ${baseline.toFixed(0)}）`,
        });
        continue;
      }
    }
    const windowValues = inWindow.map((s) => s.yavg);
    if (windowValues.length >= 3) {
      const flashes = detectFlashFrames(windowValues);
      if (flashes.length > 0) {
        const sample = inWindow[flashes[0]];
        issues.push({
          cutMs,
          kind: "flash",
          detail: `${cutMs}ms 衔接点附近检出 ${flashes.length} 帧闪帧（${sample.timeMs}ms 亮度 ${sample.yavg.toFixed(0)}）`,
        });
      }
    }
  }
  return issues;
}

export function analyzeSubtitleMargin(gray: GrayFrames, sourceHeight: number): SubtitleMarginStat {
  const { width, height, frameSize, frames } = gray;
  const bandTop = Math.floor(height * SUBTITLE_BAND_TOP_RATIO);
  const bandArea = width * (height - bandTop);
  const minBrightPixels = Math.max(6, Math.floor(bandArea * 0.0005));
  let textFrames = 0;
  let minRatio: number | null = null;
  let minPx: number | null = null;
  let sampleFrameIndex: number | null = null;

  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    if (frame.length < frameSize) continue;
    let bright = 0;
    let minRow = height;
    let maxRow = -1;
    let minCol = width;
    let maxCol = -1;
    for (let y = bandTop; y < height; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        if (frame[rowOffset + x] < SUBTITLE_BRIGHT_THRESHOLD) continue;
        bright += 1;
        if (y < minRow) minRow = y;
        if (y > maxRow) maxRow = y;
        if (x < minCol) minCol = x;
        if (x > maxCol) maxCol = x;
      }
    }
    if (bright < minBrightPixels || maxRow < 0) continue;
    const boxWidth = maxCol - minCol + 1;
    const boxHeight = maxRow - minRow + 1;
    if (boxWidth < width * 0.08 || boxWidth > width * 0.95) continue;
    if (boxHeight < 2 || boxHeight > height * 0.2) continue;
    const density = bright / (boxWidth * boxHeight);
    if (density < 0.01 || density > 0.65) continue;

    textFrames += 1;
    const marginPx = height - 1 - maxRow;
    const ratio = marginPx / height;
    if (minRatio === null || ratio < minRatio) {
      minRatio = ratio;
      minPx = Math.round((marginPx * sourceHeight) / height);
      sampleFrameIndex = index;
    }
  }

  return {
    framesAnalyzed: frames.length,
    textFrames,
    minBottomMarginRatio: minRatio,
    minBottomMarginPx: minPx,
    sampleFrameIndex,
  };
}

function runFfmpegCapture(inputPath: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpegPath(), ["-nostdin", "-hide_banner", "-i", inputPath, ...args], {
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`媒体扫描超时（${SCAN_TIMEOUT_MS / 1000}s）`));
    }, SCAN_TIMEOUT_MS);
    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 8_000_000) stdout = stdout.slice(-4_000_000);
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000);
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`FFmpeg 启动失败: ${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`FFmpeg 扫描退出码 ${code}: ${stderr.slice(-500)}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function scanMedia(outputPath: string, hasAudio: boolean): Promise<MediaScan> {
  const videoTask = runFfmpegCapture(outputPath, [
    "-vf",
    "blackdetect=d=0.5:pix_th=0.06,signalstats,metadata=print:file=-",
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const audioTask = hasAudio
    ? runFfmpegCapture(outputPath, [
        "-af",
        "silencedetect=noise=-45dB:d=1.5,volumedetect",
        "-vn",
        "-f",
        "null",
        "-",
      ])
    : Promise.resolve({ stdout: "", stderr: "" });
  const [video, audio] = await Promise.all([videoTask, audioTask]);
  const audioStderr = audio.stderr;
  const volume = parseVolumeDetect(audioStderr);
  return {
    blackSegments: parseBlackDetect(video.stderr),
    silenceSegments: hasAudio ? parseSilenceDetect(audioStderr) : [],
    meanVolumeDb: volume.meanDb,
    maxVolumeDb: volume.maxDb,
    lumaSamples: parseSignalStats(video.stdout),
  };
}

function extractGrayFrames(
  outputPath: string,
  probe: { width: number; height: number },
  durationMs: number
): Promise<GrayFrames> {
  const width = FRAME_SAMPLE_WIDTH;
  const rawHeight = Math.round((width * probe.height) / probe.width);
  const height = Math.max(32, Math.round(rawHeight / 2) * 2);
  const durationSec = Math.max(0.001, durationMs / 1000);
  const fps = Math.min(2, FRAME_SAMPLE_MAX_FRAMES / durationSec);
  const frameSize = width * height;

  return new Promise((resolve, reject) => {
    const proc = spawn(
      resolveFfmpegPath(),
      [
        "-v", "error",
        "-nostdin",
        "-i", outputPath,
        "-vf", `fps=${fps.toFixed(3)},scale=${width}:${height},format=gray`,
        "-an",
        "-sn",
        "-f", "rawvideo",
        "-",
      ],
      { windowsHide: true }
    );
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill("SIGKILL");
      reject(new Error("字幕边界采样超时"));
    }, SCAN_TIMEOUT_MS);
    proc.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > FRAME_SAMPLE_MAX_BYTES) {
        settled = true;
        clearTimeout(timer);
        proc.kill("SIGKILL");
        reject(new Error("字幕边界采样数据超出上限"));
        return;
      }
      chunks.push(chunk);
    });
    proc.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    proc.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`字幕边界采样启动失败: ${err.message}`));
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`字幕边界采样退出码 ${code}: ${stderr.slice(-300)}`));
        return;
      }
      const buffer = Buffer.concat(chunks);
      const frameCount = Math.floor(buffer.length / frameSize);
      const frames: Buffer[] = [];
      for (let index = 0; index < frameCount; index += 1) {
        frames.push(buffer.subarray(index * frameSize, (index + 1) * frameSize));
      }
      resolve({ width, height, frameSize, frames });
    });
  });
}

export async function runQaChecks(input: QaInput): Promise<QaResult> {
  const checks: QaCheck[] = [];
  let probe: ProbeResult | null = null;
  let grayError: string | null = null;

  const exists = fs.existsSync(input.outputPath);
  checks.push({
    checkId: "file_exists",
    category: "file",
    severity: "blocker",
    status: exists ? "passed" : "failed",
    observedValue: exists ? "存在" : "不存在",
    expectedRange: "文件存在",
    message: exists ? "输出文件存在" : `输出文件不存在: ${input.outputPath}`,
    recommendedAction: exists ? "" : "重新渲染或检查输出路径",
  });

  if (!exists) {
    return { overallStatus: "failed", checks, probe: null };
  }

  const stat = fs.statSync(input.outputPath);
  checks.push({
    checkId: "file_size",
    category: "file",
    severity: "blocker",
    status: stat.size > 0 ? "passed" : "failed",
    observedValue: `${stat.size} bytes`,
    expectedRange: "> 0",
    message: stat.size > 0 ? `文件大小 ${stat.size} bytes` : "文件大小为 0，可能渲染不完整",
    recommendedAction: stat.size > 0 ? "" : "重新渲染",
  });

  try {
    probe = await ffprobeMedia(input.outputPath);
    checks.push({
      checkId: "decodable",
      category: "media",
      severity: "blocker",
      status: "passed",
      observedValue: "可探测",
      expectedRange: "可解码",
      message: "FFprobe 成功解析输出文件",
      recommendedAction: "",
    });

    if (probe.durationMs !== null) {
      const toleranceMs = Math.max(500, input.expectedDurationMs * 0.05);
      const durationOk = Math.abs(probe.durationMs - input.expectedDurationMs) <= toleranceMs;
      checks.push({
        checkId: "duration_match",
        category: "media",
        severity: "blocker",
        status: durationOk ? "passed" : "failed",
        observedValue: `${probe.durationMs} ms`,
        expectedRange: `${input.expectedDurationMs}±${toleranceMs} ms`,
        message: durationOk
          ? `输出时长 ${probe.durationMs} ms 与预期 ${input.expectedDurationMs} ms 一致`
          : `输出时长 ${probe.durationMs} ms 偏离预期 ${input.expectedDurationMs} ms`,
        recommendedAction: durationOk ? "" : "检查裁剪参数或重新渲染",
      });
    }

    if (input.expectedMinWidth && probe.width) {
      const widthOk = probe.width >= input.expectedMinWidth;
      checks.push({
        checkId: "resolution_min",
        category: "media",
        severity: "warning",
        status: widthOk ? "passed" : "warning",
        observedValue: `${probe.width}×${probe.height}`,
        expectedRange: `≥ ${input.expectedMinWidth}px 宽`,
        message: widthOk ? `分辨率 ${probe.width}×${probe.height}` : `分辨率低于预期: ${probe.width}×${probe.height}`,
        recommendedAction: widthOk ? "" : "检查源素材分辨率或渲染设置",
      });
    }

    if (input.requiresAudio) {
      checks.push({
        checkId: "audio_present",
        category: "media",
        severity: "blocker",
        status: probe.hasAudio ? "passed" : "failed",
        observedValue: probe.hasAudio ? "有音轨" : "无音轨",
        expectedRange: "有音轨",
        message: probe.hasAudio ? "音轨存在" : "策略要求保留原声但输出无音轨",
        recommendedAction: probe.hasAudio ? "" : "检查源素材是否含音轨或调整渲染参数",
      });
    }

    try {
      const totalDurationMs = probe.durationMs ?? input.expectedDurationMs;
      const grayTask =
        probe.width && probe.height
          ? extractGrayFrames(input.outputPath, { width: probe.width, height: probe.height }, totalDurationMs).catch((err) => {
              grayError = err instanceof Error ? err.message : String(err);
              return null;
            })
          : Promise.resolve(null);
      const [scan, gray] = await Promise.all([scanMedia(input.outputPath, probe.hasAudio), grayTask]);

      const blackTotalMs = scan.blackSegments.reduce((sum, seg) => sum + Math.max(0, seg.endMs - seg.startMs), 0);
      const longestBlackMs = scan.blackSegments.reduce((max, seg) => Math.max(max, seg.endMs - seg.startMs), 0);
      const blackRatio = totalDurationMs > 0 ? blackTotalMs / totalDurationMs : 0;
      if (blackTotalMs > 0) {
        const isBlocking = blackRatio >= 0.5 || totalDurationMs - blackTotalMs < 500;
        checks.push({
          checkId: "black_frames",
          category: "visual",
          severity: isBlocking ? "blocker" : "warning",
          status: isBlocking ? "failed" : "warning",
          observedValue: `${scan.blackSegments.length} 段 / 共 ${(blackTotalMs / 1000).toFixed(1)}s（最长 ${(longestBlackMs / 1000).toFixed(1)}s）`,
          expectedRange: "黑帧占比 < 50% 且非全黑",
          message: isBlocking
            ? `黑帧占比 ${(blackRatio * 100).toFixed(0)}%，成片可能为黑屏`
            : `检测到 ${scan.blackSegments.length} 段黑帧，共 ${(blackTotalMs / 1000).toFixed(1)}s`,
          recommendedAction: isBlocking ? "检查素材时间码与渲染输入，重新渲染" : "确认黑帧是否为有意的转场或片头",
        });
      } else {
        checks.push({
          checkId: "black_frames",
          category: "visual",
          severity: "info",
          status: "passed",
          observedValue: "未检出 ≥0.5s 的黑帧",
          expectedRange: "黑帧占比 < 50%",
          message: "未检出明显黑帧",
          recommendedAction: "",
        });
      }

      if (probe.hasAudio) {
        const silenceTotalMs = scan.silenceSegments.reduce((sum, seg) => sum + Math.max(0, seg.endMs - seg.startMs), 0);
        const silenceRatio = totalDurationMs > 0 ? silenceTotalMs / totalDurationMs : 0;
        const effectivelySilent = scan.meanVolumeDb !== null && scan.meanVolumeDb <= -60;
        if (effectivelySilent) {
          checks.push({
            checkId: "audio_level",
            category: "audio",
            severity: input.requiresAudio ? "blocker" : "warning",
            status: input.requiresAudio ? "failed" : "warning",
            observedValue: `平均 ${scan.meanVolumeDb?.toFixed(1)} dB`,
            expectedRange: "平均音量 > -60 dB",
            message: "输出音轨接近静音，可能是静音源或渲染时丢失音频",
            recommendedAction: "检查源音轨、静音策略与渲染音频参数",
          });
        } else if (scan.meanVolumeDb !== null && scan.meanVolumeDb < -35) {
          checks.push({
            checkId: "audio_level",
            category: "audio",
            severity: "warning",
            status: "warning",
            observedValue: `平均 ${scan.meanVolumeDb.toFixed(1)} dB`,
            expectedRange: "平均音量 ≥ -35 dB",
            message: "整体音量偏低，手机外放可能听不清",
            recommendedAction: "确认是否需要在后期统一响度",
          });
        } else if (scan.meanVolumeDb !== null) {
          checks.push({
            checkId: "audio_level",
            category: "audio",
            severity: "info",
            status: "passed",
            observedValue: `平均 ${scan.meanVolumeDb.toFixed(1)} dB / 峰值 ${scan.maxVolumeDb?.toFixed(1) ?? "未知"} dB`,
            expectedRange: "平均音量 ≥ -35 dB",
            message: "整体音量正常",
            recommendedAction: "",
          });
        }

        if (scan.maxVolumeDb !== null && scan.maxVolumeDb > -0.1) {
          checks.push({
            checkId: "audio_peak",
            category: "audio",
            severity: "warning",
            status: "warning",
            observedValue: `峰值 ${scan.maxVolumeDb.toFixed(1)} dB`,
            expectedRange: "峰值 ≤ -0.1 dB",
            message: "音频峰值接近 0 dB，存在削波风险",
            recommendedAction: "降低增益或启用限幅后重新渲染",
          });
        }

        if (silenceTotalMs > 0) {
          const excessive = silenceRatio >= 0.5;
          checks.push({
            checkId: "silence",
            category: "audio",
            severity: excessive ? "warning" : "info",
            status: excessive ? "warning" : "passed",
            observedValue: `${scan.silenceSegments.length} 段 / 共 ${(silenceTotalMs / 1000).toFixed(1)}s（${(silenceRatio * 100).toFixed(0)}%）`,
            expectedRange: "静音占比 < 50%",
            message: excessive
              ? `静音占比 ${(silenceRatio * 100).toFixed(0)}%，成片可能有大段无声`
              : `检测到 ${scan.silenceSegments.length} 段静音，共 ${(silenceTotalMs / 1000).toFixed(1)}s`,
            recommendedAction: excessive ? "确认是否为有意留白，或检查对白/配乐素材" : "",
          });
        } else {
          checks.push({
            checkId: "silence",
            category: "audio",
            severity: "info",
            status: "passed",
            observedValue: "未检出 ≥1.5s 静音段",
            expectedRange: "静音占比 < 50%",
            message: "未检出明显静音段",
            recommendedAction: "",
          });
        }
      }

      // —— 字幕边界（FR-007 警告项：字幕贴边）——
      if (gray) {
        const stat = analyzeSubtitleMargin(gray, probe.height ?? gray.height);
        if (stat.textFrames === 0) {
          checks.push({
            checkId: "subtitle_safe_margin",
            category: "visual",
            severity: "info",
            status: "passed",
            observedValue: `采样 ${stat.framesAnalyzed} 帧未检出字幕/文字区域`,
            expectedRange: "若含字幕，字幕距底边 ≥ 3% 画面高",
            message: "未检出贴边字幕（画面可能没有烧录字幕）",
            recommendedAction: "",
          });
        } else {
          const ratio = stat.minBottomMarginRatio ?? 0;
          const px = stat.minBottomMarginPx ?? 0;
          const tooClose = ratio < SUBTITLE_SAFE_MARGIN_RATIO;
          checks.push({
            checkId: "subtitle_safe_margin",
            category: "visual",
            severity: "warning",
            status: tooClose ? "warning" : "passed",
            observedValue: `字幕距底边约 ${px}px（${(ratio * 100).toFixed(1)}% 画面高，采样 ${stat.textFrames}/${stat.framesAnalyzed} 帧）`,
            expectedRange: "字幕距画面底边 ≥ 3% 画面高",
            message: tooClose ? "字幕距画面边缘过近，短视频平台界面可能遮挡" : "字幕处于安全区内",
            recommendedAction: tooClose ? "调整字幕位置或渲染安全区内边距后重新渲染" : "",
          });
        }
      } else if (grayError) {
        checks.push({
          checkId: "subtitle_safe_margin",
          category: "visual",
          severity: "warning",
          status: "needs_review",
          observedValue: "采样失败",
          expectedRange: "字幕距底边 ≥ 3% 画面高",
          message: `字幕边界检测失败: ${grayError}`,
          recommendedAction: "人工预览成片，确认字幕未被画面边缘裁切",
        });
      }

      // —— 镜头衔接（FR-007 警告项：片段衔接突兀）——
      const flashSamples = detectFlashFrames(scan.lumaSamples.map((sample) => sample.yavg))
        .map((index) => scan.lumaSamples[index])
        .filter((sample): sample is LumaSample => Boolean(sample));
      if (flashSamples.length > 0) {
        checks.push({
          checkId: "shot_continuity",
          category: "visual",
          severity: "warning",
          status: "warning",
          observedValue: `检出 ${flashSamples.length} 帧孤立闪帧（首个 ${flashSamples[0].timeMs}ms，亮度 ${flashSamples[0].yavg.toFixed(0)}）`,
          expectedRange: "无孤立闪帧，画面连续",
          message: "画面存在孤立闪帧，可能是片段衔接或源素材问题",
          recommendedAction: "播放定位到该时间点，确认衔接是否突兀后重渲染",
        });
      } else {
        checks.push({
          checkId: "shot_continuity",
          category: "visual",
          severity: "info",
          status: "passed",
          observedValue: `逐帧亮度采样 ${scan.lumaSamples.length} 帧，未检出孤立闪帧`,
          expectedRange: "无孤立闪帧，画面连续",
          message: "未检出闪帧或明显断裂",
          recommendedAction: "",
        });
      }

      if (input.expectedCutsMs && input.expectedCutsMs.length > 0) {
        const joinIssues = analyzeJoinIntegrity(scan.lumaSamples, input.expectedCutsMs);
        if (joinIssues.length > 0) {
          const hasBlackGap = joinIssues.some((issue) => issue.kind === "black_gap");
          checks.push({
            checkId: "join_integrity",
            category: "visual",
            severity: hasBlackGap ? "blocker" : "warning",
            status: hasBlackGap ? "failed" : "warning",
            observedValue: joinIssues.map((issue) => issue.detail).join("；"),
            expectedRange: `${input.expectedCutsMs.length} 个计划拼接点均无黑场/闪帧`,
            message: hasBlackGap ? "片段衔接点出现黑场，成片存在断裂" : "片段衔接点附近出现闪帧",
            recommendedAction: "检查拼接片段入出点与编码参数，重新渲染",
          });
        } else {
          checks.push({
            checkId: "join_integrity",
            category: "visual",
            severity: "info",
            status: "passed",
            observedValue: `${input.expectedCutsMs.length} 个计划拼接点`,
            expectedRange: "拼接点无黑场/闪帧",
            message: "所有计划拼接点衔接正常",
            recommendedAction: "",
          });
        }
      }
    } catch (err) {
      checks.push({
        checkId: "media_scan",
        category: "visual",
        severity: "warning",
        status: "needs_review",
        observedValue: "扫描失败",
        expectedRange: "黑帧/静音/响度/字幕/衔接可检测",
        message: `黑帧、音频、字幕与衔接扫描失败: ${err instanceof Error ? err.message : String(err)}`,
        recommendedAction: "人工预览成片，确认无黑屏、静音、字幕贴边或衔接断裂",
      });
    }
  } catch (err) {
    checks.push({
      checkId: "decodable",
      category: "media",
      severity: "blocker",
      status: "failed",
      observedValue: "无法解析",
      expectedRange: "可解码",
      message: `FFprobe 无法解析输出文件: ${err instanceof Error ? err.message : String(err)}`,
      recommendedAction: "文件可能损坏，请重新渲染",
    });
  }

  const hasBlocker = checks.some((c) => c.severity === "blocker" && c.status === "failed");
  const hasWarning = checks.some((c) => c.status === "warning" || c.status === "needs_review");
  const overall: QaResult["overallStatus"] = hasBlocker ? "failed" : hasWarning ? "warning" : "passed";

  return { overallStatus: overall, checks, probe };
}

