import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  EpisodeItemDto,
  MashupBatchFolderItemDto,
  MashupMidSplicePointDto,
  MashupSourceCropDto,
  MashupSourceInspectionDto,
  MashupSourceItemDto,
  OutroItemDto,
} from "../../shared/duanju-ipc";
import { decodeMono16kPcm, probeMedia, runFfmpegStderr } from "../media/ffmpeg";
import {
  computeDramaFingerprint,
  loadCachedAudioIndex,
  loadCachedSubtitles,
  saveCachedAudioIndex,
  saveCachedSubtitles,
} from "./analysis-cache";
import { buildDramaAudioIndex, type EpisodeAudioIndex } from "./audio-envelope";
import {
  extractDramaSubtitles,
  runParallelWhisperTranscription,
  type SubtitleLine,
} from "./subtitle-extractor";
import { inspectDramaInputs } from "./timeline-probe";
import { extractFrameThumbDataUrl } from "./vision-storyboard";

/**
 * 多源爆款混剪素材体检与跨源对齐引擎 v0.7（MashupAnalyzer）：
 * 1. 内容级近重复去重（文件哈希 + 滑动窗口音频互相关 + 字幕序列重合 ≥82%），根治仅差片尾秒数的 540p/720p 同源副本漏检；
 * 2. FFmpeg cropdetect 探测假竖屏/假横屏黑边，根治双黑边 >85% 黑屏废片；
 * 3. EBU R128 响度实测 + 轻量全片视觉场景切点（scdet）扫描；
 * 4. 双轨融合字幕（本地并行 Whisper ±0.08s 精准口播主轨 + WinOCR 专有名词校对与静默花字补全）；
 * 5. 连续多句主线序列对齐（修复单 4-gram 误切前贴腰斩问题）+ 实测各源相对倍速倍率（relativeSpeedRatio）；
 * 6. 换源兼容性评估（倍速差 ≤14%、画质不降档、贴近视觉场景切点与句尾静音），支持高质量顺延接力续长。
 */

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);

const CTA_TAIL_RE =
  /(点击下方|点左下角|下方链接|观看全集|看全集|完整剧情|完整版|未完待续|不用下载|点击.*观看|后续.*完整|点个关注|主页看|更多精彩|移步评论区|点击.*剧场|河马剧场|红果短剧)/;

const GENERIC_HASHTAG_RE =
  /^(短剧|漫剧|短剧推荐|漫剧推荐|好剧推荐|新剧来袭|热门短剧|热门短剧推荐|国产短剧|乡村短剧|情感|热播剧|精彩片段分享|剧有力量计划|剧有引力计划|云初令|ai生成|ai漫剧|星图短剧千万流量扶持|万亿流量加持|故事分享|故事推荐|每日好文|每日推文|一口气|都市|系统|美食|逆袭|虐文|新聊斋|追剧|免费短剧|爆款短剧|ai短剧推荐)$/i;

const OCR_GARBAGE_RE = /[氵钅亻艹宀灬丿丨丶彐丆厂／＼·•`~^_|<>«»]/g;

function isNumericOrDateName(name: string): boolean {
  const t = name.trim();
  return /^(\d{1,4}|\d{1,2}月\d{1,2}日.*|\d{4,8}|新建文件夹.*|下载.*|素材.*)$/.test(t);
}

/**
 * 从目录名或目录内文件名（`#剧名` / `《剧名》` / 共同前缀）智能猜测真实剧名。
 */
export function guessDramaTitleFromFolder(folderPath: string, fileNames: string[]): string {
  const base = path.basename(folderPath.replace(/\\/g, "/")).trim();
  if (!isNumericOrDateName(base) && base.length >= 2) {
    return base.replace(/[-_](12\d\d|原创|达|\d+条).*$/i, "").trim() || base;
  }

  const votes = new Map<string, number>();
  const addVote = (cand: string, weight: number) => {
    const clean = cand.trim().replace(/^《|》$/g, "").replace(/[+＋]xyl$/i, "").trim();
    if (clean.length < 3 || clean.length > 26) return;
    if (GENERIC_HASHTAG_RE.test(clean)) return;
    if (/^(发现更多|高质量|重点推荐|高分|熬夜|导演真敢拍|第一集|第\d+集)/.test(clean)) return;
    votes.set(clean, (votes.get(clean) ?? 0) + weight);
  };

  for (const fn of fileNames) {
    const stem = path.basename(fn, path.extname(fn));
    const leadParen = stem.match(/^[（(]([^（）()]{2,18})[)）]/);
    if (leadParen && !/(短剧|漫剧|合集|热播|全集|解说|推荐|高燃|精选)/.test(leadParen[1])) {
      addVote(leadParen[1], 4);
    }
    const leadUnder = stem.match(/^([^\s_（(【《]{3,14})_(?:看了一集|熬夜|一口气|全集|合集|热播)/);
    if (leadUnder) {
      addVote(leadUnder[1], 4);
    }
    for (const m of stem.matchAll(/《([^《》]{3,24})》/g)) {
      addVote(m[1], 4);
    }
    for (const m of stem.matchAll(/#([^\s#_!！?？。，,]{3,24})/g)) {
      addVote(m[1], 3);
    }
    const underscoreParts = stem.split("_");
    if (underscoreParts.length >= 2) {
      const after = underscoreParts[1].trim().split(/[\s#（(【［]/)[0]?.trim();
      if (after && after.length >= 4 && after.length <= 20 && !/[0-9a-f]{12}/i.test(after)) {
        addVote(after, 2);
      }
    }
  }

  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  if (ranked.length > 0) return ranked[0][0];
  return base.length > 0 ? `混剪剧目_${base}` : "未命名混剪";
}

/**
 * 扫描父目录（如 d:\抖音素材下载），列出所有含视频文件的子目录，供一键批量多剧入队。
 */
export function scanMashupBatchRoot(rootDir: string): MashupBatchFolderItemDto[] {
  const resolved = path.resolve(rootDir);
  if (!fs.existsSync(resolved)) return [];
  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  const results: MashupBatchFolderItemDto[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subPath = path.join(resolved, entry.name);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(subPath, { withFileTypes: true });
    } catch {
      continue;
    }
    const videoFiles = files.filter(
      (f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase()),
    );
    if (videoFiles.length === 0) continue;

    let totalBytes = 0;
    for (const vf of videoFiles) {
      try {
        totalBytes += fs.statSync(path.join(subPath, vf.name)).size;
      } catch {
        // ignore
      }
    }

    results.push({
      folderPath: subPath,
      folderName: entry.name,
      guessedDramaTitle: guessDramaTitleFromFolder(
        subPath,
        videoFiles.map((f) => f.name),
      ),
      videoCount: videoFiles.length,
      totalSizeMb: Math.round((totalBytes / (1024 * 1024)) * 10) / 10,
    });
  }

  return results.sort((a, b) =>
    a.folderName.localeCompare(b.folderName, "zh-CN", { numeric: true }),
  );
}

function fastFileContentHash(filePath: string, sizeBytes: number): string {
  const hash = crypto.createHash("sha256");
  hash.update(String(sizeBytes));
  const chunk = 65536;
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(Math.min(chunk, Math.max(1, sizeBytes)));
    const offsets =
      sizeBytes <= chunk * 3
        ? [0]
        : [0, Math.floor(sizeBytes / 2) - Math.floor(chunk / 2), Math.max(0, sizeBytes - chunk)];
    for (const off of offsets) {
      const n = fs.readSync(fd, buf, 0, buf.length, Math.max(0, off));
      if (n > 0) hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * 探测视频真实有效画面矩形（检测竖屏黑边包横片、或横屏黑边包竖片）。
 */
export async function detectVideoActiveCrop(
  filePath: string,
  durationSec: number,
  width: number,
  height: number,
  signal?: AbortSignal,
): Promise<MashupSourceCropDto | null> {
  if (width <= 0 || height <= 0 || durationSec <= 0.5) return null;
  const fractions = [0.22, 0.45, 0.68, 0.82];
  const samples: Array<{ w: number; h: number; x: number; y: number }> = [];

  for (const frac of fractions) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const ts = Math.max(0.5, Math.min(durationSec - 0.5, durationSec * frac));
    try {
      const stderr = await runFfmpegStderr(
        [
          "-hide_banner",
          "-ss",
          ts.toFixed(2),
          "-i",
          filePath,
          "-frames:v",
          "2",
          "-vf",
          "cropdetect=limit=24:round=2:reset=0",
          "-f",
          "null",
          "-",
        ],
        signal,
      );
      const matches = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
      const last = matches[matches.length - 1];
      if (last) {
        const cw = Number(last[1]);
        const ch = Number(last[2]);
        const cx = Number(last[3]);
        const cy = Number(last[4]);
        if (cw >= 200 && ch >= 200 && cw <= width && ch <= height) {
          samples.push({ w: cw, h: ch, x: cx, y: cy });
        }
      }
    } catch {
      // ignore single-frame probe error
    }
  }

  if (samples.length < 2) return null;
  const med = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const w = med(samples.map((s) => s.w));
  const h = med(samples.map((s) => s.h));
  const x = med(samples.map((s) => s.x));
  const y = med(samples.map((s) => s.y));
  const blackBarRatio = Math.round((1 - (w * h) / (width * height)) * 1000) / 1000;

  if (blackBarRatio < 0.16) return null;
  return { w, h, x, y, blackBarRatio };
}

/**
 * 快速采样测量视频集成响度（EBU R128 LUFS）与真峰值（True Peak dBFS）。
 */
export async function measureSourceLoudness(
  filePath: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<{ loudnessLufs: number | null; truePeakDb: number | null }> {
  const start = Math.max(0, Math.min(20, durationSec * 0.2));
  const dur = Math.min(28, Math.max(4, durationSec - start));
  try {
    const stderr = await runFfmpegStderr(
      [
        "-hide_banner",
        "-ss",
        start.toFixed(2),
        "-t",
        dur.toFixed(2),
        "-i",
        filePath,
        "-vn",
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
      ],
      signal,
    );
    const iMatch = stderr.match(/Integrated loudness:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
    const pMatch = stderr.match(/True peak:[\s\S]*?Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i);
    const loudnessLufs = iMatch ? Math.round(Number(iMatch[1]) * 10) / 10 : null;
    const truePeakDb = pMatch ? Math.round(Number(pMatch[1]) * 10) / 10 : null;
    return { loudnessLufs, truePeakDb };
  } catch {
    return { loudnessLufs: null, truePeakDb: null };
  }
}

/**
 * 低分辨率快速扫描全片视觉场景突变切点（scdet），同时服务于：
 * 1) 识别尾段静态同行引导卡切入点；
 * 2) 校验中段换源是否贴近真实镜头切换（Match-Cut 平滑换源）。
 */
async function detectVideoSceneCuts(
  filePath: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<number[]> {
  if (durationSec < 4) return [];
  try {
    const stderr = await runFfmpegStderr(
      [
        "-hide_banner",
        "-i",
        filePath,
        "-vf",
        "fps=4,scale=160:-2,scdet=threshold=15",
        "-an",
        "-f",
        "null",
        "-",
      ],
      signal,
    );
    const cuts: number[] = [];
    for (const m of stderr.matchAll(/lavfi\.scd\.time:\s*(\d+(?:\.\d+)?)/g)) {
      const t = Math.round(Number(m[1]) * 100) / 100;
      if (t > 0.4 && t < durationSec - 0.3) {
        if (cuts.length === 0 || t - cuts[cuts.length - 1] >= 0.45) {
          cuts.push(t);
        }
      }
    }
    return cuts;
  } catch {
    return [];
  }
}

function scoreSourceQuality(item: {
  width: number;
  height: number;
  activeCrop: MashupSourceCropDto | null;
  bitrateKbps: number;
  fps: number;
  fileName: string;
}): { qualityScore: number; qualityTier: "high" | "medium" | "low"; watermarkRiskNote?: string } {
  const effW = item.activeCrop ? item.activeCrop.w : item.width;
  const effH = item.activeCrop ? item.activeCrop.h : item.height;
  const shortEdge = Math.min(effW, effH);

  let score = 0;
  if (shortEdge >= 1000) score += 45;
  else if (shortEdge >= 680) score += 32;
  else score += 14;

  if (item.bitrateKbps >= 1800) score += 20;
  else if (item.bitrateKbps >= 900) score += 14;
  else score += 6;

  if (!item.activeCrop) score += 15;
  else if (item.activeCrop.blackBarRatio < 0.35) score += 9;
  else score += 3;

  if (item.fps >= 28) score += 10;
  else if (item.fps >= 23) score += 7;
  else score += 3;

  let watermarkRiskNote: string | undefined;
  if (shortEdge < 620) {
    watermarkRiskNote = `低清源 (${effW}×${effH})，建议仅取前贴或降权使用`;
  } else if (item.activeCrop && item.activeCrop.blackBarRatio >= 0.35) {
    watermarkRiskNote = `检测到 ${Math.round(item.activeCrop.blackBarRatio * 100)}% 黑边，已自动规划裁切还原真实画幅`;
  }
  score += watermarkRiskNote ? 4 : 10;

  const qualityScore = Math.max(10, Math.min(100, Math.round(score)));
  const qualityTier = qualityScore >= 75 ? "high" : qualityScore >= 52 ? "medium" : "low";
  return { qualityScore, qualityTier, watermarkRiskNote };
}

function normalizeAlignmentText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fffa-z0-9]/g, "")
    .replace(/(内容由ai生成|画面为ai生成|热门漫剧|点击下方|观看全集)/g, "")
    .trim();
}

function isOcrTextClean(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const garbageHits = (trimmed.match(OCR_GARBAGE_RE) ?? []).length;
  if (garbageHits >= 2 || garbageHits / trimmed.length > 0.14) return false;
  // Reject punctuation-dominated garbage like "． ！" or "一了"
  const meaningful = (trimmed.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
  return meaningful >= 2 && meaningful / trimmed.length >= 0.55;
}

function buildGrams(norm: string, n = 3): Set<string> {
  const out = new Set<string>();
  if (norm.length < n) return out;
  for (let i = 0; i <= norm.length - n; i++) {
    out.add(norm.slice(i, i + n));
  }
  return out;
}

function countSharedGrams(a: Set<string>, b: Set<string>): number {
  let c = 0;
  for (const g of a) {
    if (b.has(g)) c++;
  }
  return c;
}

function jaccardGrams(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const shared = countSharedGrams(a, b);
  return shared / Math.max(1, a.size + b.size - shared);
}

/**
 * 双轨字幕融合：
 * - 以 Whisper 精准口播时间轴为主轨（免疫花字干扰，断句精确到 ±0.08s）；
 * - 若同时间段内存在干净的 WinOCR 字幕且与口播长度/字符匹配（如 OCR 准确拼出专有名词/金额 "16亿遗产"、"苏佩兰"），自动融合校对；
 * - 若开头/局部存在静默画面文字卡（Whisper 空白 ≥1.8s 且 WinOCR 有干净长句），自动补录进时间轴。
 */
export function fuseWhisperAndOcrLines(
  whisperLines: SubtitleLine[],
  ocrLines: SubtitleLine[],
): SubtitleLine[] {
  const cleanOcr = ocrLines.filter((l) => isOcrTextClean(l.text));
  if (whisperLines.length === 0) return cleanOcr;
  if (cleanOcr.length === 0) return whisperLines;

  const fused: SubtitleLine[] = whisperLines.map((wl) => {
    const overlapping = cleanOcr.filter(
      (ol) => ol.absEndSec >= wl.absStartSec - 0.55 && ol.absStartSec <= wl.absEndSec + 0.55,
    );
    if (overlapping.length === 0) return wl;

    const wNorm = normalizeAlignmentText(wl.text);
    const wChars = new Set(wNorm.split(""));
    let bestOcr: SubtitleLine | null = null;
    let bestScore = 0;

    for (const ol of overlapping) {
      const oNorm = normalizeAlignmentText(ol.text);
      if (oNorm.length < 3) continue;
      let charOverlap = 0;
      for (const ch of oNorm) {
        if (wChars.has(ch)) charOverlap++;
      }
      const ratio = charOverlap / Math.max(wNorm.length, oNorm.length, 1);
      // Prefer clean OCR when it has strong partial match AND similar length (fixes homophones like 一产->遗产)
      const lenRatio = Math.min(wNorm.length, oNorm.length) / Math.max(wNorm.length, oNorm.length, 1);
      const score = ratio * 0.7 + lenRatio * 0.3;
      if (ratio >= 0.42 && lenRatio >= 0.6 && score > bestScore) {
        bestScore = score;
        bestOcr = ol;
      }
    }

    if (bestOcr) {
      return {
        ...wl,
        text: bestOcr.text.replace(/\s+/g, " ").trim(),
      };
    }
    return wl;
  });

  // Rescue clean visual text cards in silent gaps (e.g. silent comic pre-rolls in 0..12s)
  for (const ol of cleanOcr) {
    if (normalizeAlignmentText(ol.text).length < 4) continue;
    const hasWhisperNear = whisperLines.some(
      (wl) => wl.absEndSec >= ol.absStartSec - 0.6 && wl.absStartSec <= ol.absEndSec + 0.6,
    );
    if (!hasWhisperNear) {
      fused.push(ol);
    }
  }

  return fused.sort((a, b) => a.absStartSec - b.absStartSec);
}

function snapToNearestSilenceBoundary(
  targetSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  maxDeltaBefore = 0.9,
  maxDeltaAfter = 0.5,
): number {
  if (!audioEp || audioEp.runs.length === 0) return Math.round(targetSec * 100) / 100;
  let bestT = targetSec;
  let bestScore = Infinity;

  for (const run of audioEp.runs) {
    const pre = Math.max(0, run.absStartSec - 0.06);
    const diff = pre - targetSec;
    if (diff >= -maxDeltaBefore && diff <= maxDeltaAfter) {
      const score = Math.abs(diff);
      if (score < bestScore) {
        bestScore = score;
        bestT = pre;
      }
    }
  }
  return Math.round(bestT * 100) / 100;
}

async function compute10HzEnergyVector(
  filePath: string,
  maxSec: number,
  signal?: AbortSignal,
): Promise<Float32Array> {
  try {
    const pcm = await decodeMono16kPcm(filePath, { startSec: 0, durationSec: maxSec, signal });
    const hop = 1600; // 100ms = 10Hz
    const n = Math.floor(pcm.length / hop);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const base = i * hop;
      for (let k = 0; k < hop; k++) {
        const v = pcm[base + k] / 32768;
        sum += v * v;
      }
      out[i] = Math.sqrt(sum / hop);
    }
    return out;
  } catch {
    return new Float32Array(0);
  }
}

function pearsonWindow(
  a: Float32Array,
  offA: number,
  b: Float32Array,
  offB: number,
  len: number,
): number {
  if (offA + len > a.length || offB + len > b.length || len < 15) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < len; i++) {
    sumA += a[offA + i];
    sumB += b[offB + i];
  }
  const meanA = sumA / len;
  const meanB = sumB / len;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < len; i++) {
    const da = a[offA + i] - meanA;
    const db = b[offB + i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 1e-9 ? num / den : 0;
}

function bestSlidingPearson(a: Float32Array, b: Float32Array, maxLagSteps = 20): number {
  const minLen = Math.min(a.length, b.length, 800);
  const winLen = Math.min(minLen - maxLagSteps, 360);
  if (winLen < 50) return 0;
  let best = 0;
  for (let lag = -maxLagSteps; lag <= maxLagSteps; lag += 2) {
    const offA = lag >= 0 ? lag : 0;
    const offB = lag >= 0 ? 0 : -lag;
    if (offA + winLen > a.length || offB + winLen > b.length) continue;
    const r = pearsonWindow(a, offA, b, offB, winLen);
    if (r > best) best = r;
  }
  return best;
}

/**
 * 扫描竖屏/横屏/统一片尾目标（每个路径既支持单个视频文件，也支持含一层子目录的文件夹），自动去重并识别横竖画幅。
 */
export async function probeOutroTargets(options: {
  outrosDir?: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  enableOutro?: boolean;
  signal?: AbortSignal;
}): Promise<{ outros: OutroItemDto[]; resolvedOutrosDir: string | null }> {
  if (options.enableOutro === false) {
    return { outros: [], resolvedOutrosDir: null };
  }
  const rawTargets = [
    options.portraitOutrosDir,
    options.landscapeOutrosDir,
    options.outrosDir,
  ]
    .map((p) => (p ?? "").trim())
    .filter(Boolean);

  if (rawTargets.length === 0) {
    return { outros: [], resolvedOutrosDir: null };
  }

  const seenPaths = new Set<string>();
  const videoFiles: Array<{ fileName: string; filePath: string }> = [];
  let resolvedOutrosDir: string | null = null;

  const collectFromTarget = (targetPath: string) => {
    const abs = path.resolve(targetPath);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isFile()) {
      if (VIDEO_EXTS.has(path.extname(abs).toLowerCase())) {
        const key = abs.toLowerCase();
        if (!seenPaths.has(key)) {
          seenPaths.add(key);
          videoFiles.push({ fileName: path.basename(abs), filePath: abs });
        }
      }
      if (!resolvedOutrosDir) resolvedOutrosDir = path.dirname(abs);
      return;
    }
    if (!st.isDirectory()) return;
    if (!resolvedOutrosDir) resolvedOutrosDir = abs;
    const rootVideos = fs
      .readdirSync(abs)
      .filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
    for (const f of rootVideos) {
      const fp = path.join(abs, f);
      const key = fp.toLowerCase();
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        videoFiles.push({ fileName: f, filePath: fp });
      }
    }
    const subDirs = fs
      .readdirSync(abs)
      .map((d) => path.join(abs, d))
      .filter((p) => {
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
    for (const sub of subDirs) {
      const subVideos = fs
        .readdirSync(sub)
        .filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
        .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
      for (const f of subVideos) {
        const fp = path.join(sub, f);
        const key = fp.toLowerCase();
        if (!seenPaths.has(key)) {
          seenPaths.add(key);
          videoFiles.push({ fileName: f, filePath: fp });
        }
      }
    }
  };

  for (const t of rawTargets) {
    collectFromTarget(t);
  }

  const outros: OutroItemDto[] = [];
  for (let i = 0; i < videoFiles.length; i++) {
    if (options.signal?.aborted) throw new Error("TASK_CANCELLED");
    const vf = videoFiles[i];
    try {
      const info = await probeMedia(vf.filePath);
      if (info.durationSec > 0) {
        outros.push({
          id: `t${outros.length + 1}`,
          fileName: vf.fileName,
          filePath: vf.filePath,
          durationSec: info.durationSec,
          width: info.width,
          height: info.height,
        });
      }
    } catch {
      // skip unreadable file
    }
  }
  return { outros, resolvedOutrosDir };
}

/**
 * 第一步快速体检（不跑 Whisper）：盘点所有原片、检测重复下载、cropdetect 黑边检测、画质分层与时长可行性估算。
 */
export async function inspectMashupSourcesQuick(options: {
  sourcesDir: string;
  outrosDir?: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  enableOutro?: boolean;
  signal?: AbortSignal;
}): Promise<MashupSourceInspectionDto> {
  const dir = path.resolve(options.sourcesDir);
  if (!fs.existsSync(dir)) {
    throw new Error(`找不到混剪素材目录：${dir}`);
  }
  const fileNames = fs
    .readdirSync(dir)
    .filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));

  if (fileNames.length === 0) {
    throw new Error(`目录中没有找到视频文件 (.mp4/.mov/.mkv)：${dir}`);
  }

  const dramaTitle = guessDramaTitleFromFolder(dir, fileNames);
  const rawProbes: Array<{
    idx: number;
    fileName: string;
    filePath: string;
    sizeBytes: number;
    fastHash: string;
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    bitrateKbps: number;
    hasAudio: boolean;
    activeCrop: MashupSourceCropDto | null;
  }> = [];

  for (let i = 0; i < fileNames.length; i++) {
    if (options.signal?.aborted) throw new Error("TASK_CANCELLED");
    const fileName = fileNames[i];
    const filePath = path.join(dir, fileName);
    const sizeBytes = fs.statSync(filePath).size;
    const fastHash = fastFileContentHash(filePath, sizeBytes);
    const meta = await probeMedia(filePath);
    const bitrateKbps =
      meta.durationSec > 0 ? Math.round(((sizeBytes * 8) / meta.durationSec) / 1000) : 0;
    const activeCrop = await detectVideoActiveCrop(
      filePath,
      meta.durationSec,
      meta.width,
      meta.height,
      options.signal,
    );
    rawProbes.push({
      idx: i + 1,
      fileName,
      filePath,
      sizeBytes,
      fastHash,
      durationSec: Math.round(meta.durationSec * 100) / 100,
      width: meta.width,
      height: meta.height,
      fps: Math.round(meta.fps * 100) / 100,
      bitrateKbps,
      hasAudio: meta.hasAudio,
      activeCrop,
    });
  }

  const seenHashToId = new Map<string, string>();
  const sources: MashupSourceItemDto[] = rawProbes.map((p) => {
    const id = `src_${p.idx}`;
    const effW = p.activeCrop ? p.activeCrop.w : p.width;
    const effH = p.activeCrop ? p.activeCrop.h : p.height;
    const effectiveOrientation: "portrait" | "landscape" = effW >= effH ? "landscape" : "portrait";
    const { qualityScore, qualityTier, watermarkRiskNote } = scoreSourceQuality({
      width: p.width,
      height: p.height,
      activeCrop: p.activeCrop,
      bitrateKbps: p.bitrateKbps,
      fps: p.fps,
      fileName: p.fileName,
    });

    let isDuplicateOfId: string | null = null;
    if (seenHashToId.has(p.fastHash)) {
      isDuplicateOfId = seenHashToId.get(p.fastHash)!;
    } else {
      seenHashToId.set(p.fastHash, id);
    }

    return {
      id,
      fileName: p.fileName,
      filePath: p.filePath,
      fileSizeBytes: p.sizeBytes,
      durationSec: p.durationSec,
      width: p.width,
      height: p.height,
      fps: p.fps,
      bitrateKbps: p.bitrateKbps,
      hasAudio: p.hasAudio,
      loudnessLufs: null,
      truePeakDb: null,
      isDuplicateOfId,
      activeCrop: p.activeCrop,
      effectiveOrientation,
      qualityScore,
      qualityTier,
      watermarkRiskNote,
      hookEndSec: 0,
      hookConfidence: 0,
      hasDistinctHook: false,
      hookText: "",
      ctaTrimStartSec: p.durationSec,
      ctaDetected: false,
      ctaText: "",
      bodyStartSec: 0,
      bodyEndSec: p.durationSec,
      usableBodySec: p.durationSec,
      isLongCompilation: p.durationSec >= 300,
      relativeSpeedRatio: 1.0,
    };
  });

  const probedOut = await probeOutroTargets({
    outrosDir: options.outrosDir,
    portraitOutrosDir: options.portraitOutrosDir,
    landscapeOutrosDir: options.landscapeOutrosDir,
    enableOutro: options.enableOutro,
    signal: options.signal,
  });
  const outros = probedOut.outros;
  const resolvedOutrosDir = probedOut.resolvedOutrosDir;

  const nonDup = sources.filter((s) => !s.isDuplicateOfId);
  const maxSingleSourceSec = nonDup.reduce((mx, s) => Math.max(mx, s.durationSec), 0);
  const avgOutro = outros.length > 0 ? outros.reduce((a, o) => a + o.durationSec, 0) / outros.length : 0;
  // Max realistic single mashup duration ≈ longest source + ~10s hook + outro
  const estimatedMaxDurationSec = Math.round((maxSingleSourceSec + 10 + avgOutro) * 10) / 10;

  return {
    sourcesDir: dir,
    dramaTitle,
    totalFiles: sources.length,
    duplicateCount: sources.length - nonDup.length,
    portraitCount: nonDup.filter((s) => s.effectiveOrientation === "portrait").length,
    landscapeCount: nonDup.filter((s) => s.effectiveOrientation === "landscape").length,
    blackBarCount: nonDup.filter((s) => s.activeCrop !== null).length,
    totalDurationSec: Math.round(nonDup.reduce((acc, s) => acc + s.durationSec, 0) * 100) / 100,
    maxSingleSourceSec: Math.round(maxSingleSourceSec * 10) / 10,
    estimatedMaxDurationSec,
    sources,
    outrosDir: resolvedOutrosDir,
    outros,
  };
}

export interface FullMashupAnalysisResult {
  inspection: MashupSourceInspectionDto;
  sources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  audioIndex: EpisodeAudioIndex[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  cacheHits: { audio: boolean; subtitles: boolean };
}

/**
 * 完整混剪素材深度分析 v0.7：
 * 体检 → 响度 + 场景切点 + 滑动音频指纹去重 → 20ms RMS → Whisper+WinOCR 双轨融合字幕 →
 * 字幕级近重复二次去重（抓出 540p/720p 同源副本）→ 相对倍速测量 → 连续多句前贴粗定界 + 兼容性中段/顺延接力点表。
 */
export async function analyzeMashupSourcesDeep(options: {
  sourcesDir: string;
  outrosDir?: string | null;
  portraitOutrosDir?: string | null;
  landscapeOutrosDir?: string | null;
  enableOutro?: boolean;
  skipWhisper?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number, message: string, detail?: string) => void;
}): Promise<FullMashupAnalysisResult> {
  const { signal, onProgress } = options;
  onProgress?.(4, "正在体检多源素材（画质、重复下载与黑边检测）…");
  const inspection = await inspectMashupSourcesQuick({
    sourcesDir: options.sourcesDir,
    outrosDir: options.outrosDir,
    portraitOutrosDir: options.portraitOutrosDir,
    landscapeOutrosDir: options.landscapeOutrosDir,
    enableOutro: options.enableOutro,
    signal,
  });

  const sources = inspection.sources.map((s) => ({ ...s }));
  const uniqueSources = sources.filter((s) => !s.isDuplicateOfId);

  // Measure loudness + audio energy vector + scene cuts
  onProgress?.(12, "正在测量响度 (EBU R128)、视觉场景切点与音频指纹…");
  const energyVecs = new Map<string, Float32Array>();
  for (let i = 0; i < uniqueSources.length; i++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const src = uniqueSources[i];
    const [loud, vec, cuts] = await Promise.all([
      src.hasAudio
        ? measureSourceLoudness(src.filePath, src.durationSec, signal)
        : Promise.resolve({ loudnessLufs: null, truePeakDb: null }),
      src.hasAudio
        ? compute10HzEnergyVector(src.filePath, Math.min(900, src.durationSec), signal)
        : Promise.resolve(new Float32Array(0)),
      detectVideoSceneCuts(src.filePath, src.durationSec, signal),
    ]);
    src.loudnessLufs = loud.loudnessLufs;
    src.truePeakDb = loud.truePeakDb;
    src.sceneCutTimes = cuts;
    if (vec.length > 0) energyVecs.set(src.id, vec);
    onProgress?.(
      12 + Math.round(((i + 1) / Math.max(1, uniqueSources.length)) * 12),
      "正在测量响度、镜头切点与音频指纹…",
      `${i + 1}/${uniqueSources.length}`,
    );
  }

  // Stage 1 Content Dedupe: sliding-window audio correlation (catches re-encoded copies even with ±8s different outro length!)
  for (let i = 0; i < uniqueSources.length; i++) {
    const a = uniqueSources[i];
    if (a.isDuplicateOfId) continue;
    const va = energyVecs.get(a.id);
    if (!va || va.length < 70) continue;
    for (let j = i + 1; j < uniqueSources.length; j++) {
      const b = uniqueSources[j];
      if (b.isDuplicateOfId) continue;
      if (Math.abs(a.durationSec - b.durationSec) > 8.0) continue;
      const vb = energyVecs.get(b.id);
      if (!vb || vb.length < 70) continue;
      const r = bestSlidingPearson(va, vb, 16);
      if (r >= 0.93) {
        // Keep higher quality copy; on tie keep slightly cleaner/longer copy
        if (b.qualityScore > a.qualityScore || (b.qualityScore === a.qualityScore && b.bitrateKbps > a.bitrateKbps)) {
          a.isDuplicateOfId = b.id;
        } else {
          b.isDuplicateOfId = a.id;
        }
      }
    }
  }

  let activeSources = sources.filter((s) => !s.isDuplicateOfId);
  let cursorAbs = 0;
  const pseudoEps: EpisodeItemDto[] = activeSources.map((s, idx) => {
    const ep: EpisodeItemDto = {
      episodeNum: idx + 1,
      fileName: s.fileName,
      filePath: s.filePath,
      durationSec: s.durationSec,
      absStartSec: Math.round(cursorAbs * 100) / 100,
      width: s.width,
      height: s.height,
      fps: s.fps,
      hasAudio: s.hasAudio,
    };
    cursorAbs += s.durationSec;
    return ep;
  });
  const epNumToSource = new Map(activeSources.map((s, idx) => [idx + 1, s]));
  const epByNum = new Map(pseudoEps.map((e) => [e.episodeNum, e]));
  const fingerprint = `mashup_${computeDramaFingerprint(pseudoEps)}`;
  const dualFingerprint = `mashup_dual_${computeDramaFingerprint(pseudoEps)}`;

  // 20ms RMS Audio Index (cached)
  let audioCacheHit = false;
  onProgress?.(26, "正在计算 20ms RMS 人声静音边界…");
  let audioIndex = loadCachedAudioIndex(fingerprint);
  if (audioIndex && audioIndex.length === pseudoEps.length) {
    audioCacheHit = true;
  } else {
    audioIndex = await buildDramaAudioIndex({
      episodes: pseudoEps,
      signal,
      onProgress: (pct, detail) =>
        onProgress?.(26 + Math.round(pct * 0.12), "正在计算 20ms RMS 人声静音边界…", detail),
    });
    saveCachedAudioIndex(fingerprint, audioIndex);
  }
  const audioBySourceId = new Map<string, EpisodeAudioIndex>();
  const localAudioIndex: EpisodeAudioIndex[] = [];
  for (const a of audioIndex) {
    const src = epNumToSource.get(a.episodeNum);
    const ep = epByNum.get(a.episodeNum);
    const offset = ep?.absStartSec ?? 0;
    const localEpAudio: EpisodeAudioIndex = {
      episodeNum: a.episodeNum,
      noiseFloorDb: a.noiseFloorDb,
      runs: a.runs.map((r) => ({
        ...r,
        absStartSec: Math.round(Math.max(0, r.absStartSec - offset) * 100) / 100,
        absEndSec: Math.round(Math.max(0, r.absEndSec - offset) * 100) / 100,
      })),
    };
    localAudioIndex.push(localEpAudio);
    if (src) audioBySourceId.set(src.id, localEpAudio);
  }

  // Dual-track Whisper + WinOCR fusion (cached under mashup_dual_*)
  let subtitleCacheHit = false;
  let fusedAllLines: SubtitleLine[] = [];
  if (!options.skipWhisper) {
    const cachedDual = loadCachedSubtitles(dualFingerprint);
    if (cachedDual && cachedDual.lines.length > 0) {
      fusedAllLines = cachedDual.lines;
      subtitleCacheHit = true;
      onProgress?.(68, `⚡ 命中双轨融合字幕缓存（${fusedAllLines.length} 句）`);
    } else {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-mashup-asr-"));
      try {
        // Track A: Parallel Whisper ASR (±0.08s accurate dialogue timestamps, immune to stylized fonts)
        onProgress?.(40, "双轨提取 (1/2)：正在并行执行离线 Whisper 精准口播转写…");
        const whisperRes = await runParallelWhisperTranscription(
          pseudoEps,
          tmpDir,
          (pct, detail) =>
            onProgress?.(40 + Math.round(pct * 0.16), "双轨提取 (1/2)：离线 Whisper 口播转写…", detail),
          signal,
        );

        // Track B: WinOCR (reuse existing v0.6 OCR cache if present!)
        let ocrLines: SubtitleLine[] = [];
        const cachedOcr = loadCachedSubtitles(fingerprint);
        if (cachedOcr && cachedOcr.source === "win_ocr" && cachedOcr.lines.length > 0) {
          ocrLines = cachedOcr.lines;
          onProgress?.(64, `⚡ 复用本地 WinOCR 缓存（${ocrLines.length} 句）进行专有名词融合…`);
        } else {
          onProgress?.(57, "双轨提取 (2/2)：正在并行提取画面 OCR 校对专有名词与静默花字…");
          const ocrRes = await extractDramaSubtitles({
            episodes: pseudoEps,
            fps: 1.5,
            skipOcr: false,
            signal,
            onProgress: (pct, detail) =>
              onProgress?.(57 + Math.round(pct * 0.11), "双轨提取 (2/2)：画面字幕 OCR 校对…", detail),
          });
          ocrLines = ocrRes.source === "win_ocr" ? ocrRes.lines : [];
          if (ocrLines.length > 0) {
            saveCachedSubtitles(fingerprint, ocrRes.source, ocrLines, {
              detectedLanguage: ocrRes.detectedLanguage,
              engineUsed: ocrRes.engineUsed,
              cjkNoiseFilteredCount: ocrRes.cjkNoiseFilteredCount,
            });
          }
        }

        // Fuse per episode!
        const byEpW = new Map<number, SubtitleLine[]>();
        const byEpO = new Map<number, SubtitleLine[]>();
        for (const l of whisperRes.lines) {
          const arr = byEpW.get(l.episodeNum) ?? [];
          arr.push(l);
          byEpW.set(l.episodeNum, arr);
        }
        for (const l of ocrLines) {
          const arr = byEpO.get(l.episodeNum) ?? [];
          arr.push(l);
          byEpO.set(l.episodeNum, arr);
        }
        for (const ep of pseudoEps) {
          const wArr = byEpW.get(ep.episodeNum) ?? [];
          const oArr = byEpO.get(ep.episodeNum) ?? [];
          const src = epNumToSource.get(ep.episodeNum);
          if (src) {
            src.whisperLineCount = wArr.length;
            src.ocrLineCount = oArr.length;
          }
          fusedAllLines.push(...fuseWhisperAndOcrLines(wArr, oArr));
        }

        if (fusedAllLines.length > 0) {
          saveCachedSubtitles(
            dualFingerprint,
            whisperRes.lines.length > 0 ? "whisper" : "win_ocr",
            fusedAllLines,
            {
              detectedLanguage: whisperRes.detectedLanguage ?? "zh",
              engineUsed: "whisper+winocr-dual-fusion",
              cjkNoiseFilteredCount: 0,
            },
          );
        }
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  }

  const subtitlesBySourceId = new Map<string, SubtitleLine[]>();
  for (const src of activeSources) subtitlesBySourceId.set(src.id, []);
  for (const line of fusedAllLines) {
    const src = epNumToSource.get(line.episodeNum);
    const ep = epByNum.get(line.episodeNum);
    if (!src || !ep) continue;
    subtitlesBySourceId.get(src.id)!.push({
      ...line,
      absStartSec: Math.round(Math.max(0, line.absStartSec - ep.absStartSec) * 100) / 100,
      absEndSec: Math.round(Math.max(0, line.absEndSec - ep.absStartSec) * 100) / 100,
    });
  }

  // Stage 2 Content Dedupe: transcript overlap >= 82% on near-equal duration sources (catches 540p vs 720p same-creator re-encodes!)
  for (let i = 0; i < activeSources.length; i++) {
    const a = activeSources[i];
    if (a.isDuplicateOfId) continue;
    const textA = (subtitlesBySourceId.get(a.id) ?? []).map((l) => normalizeAlignmentText(l.text)).join("");
    const gramsA = buildGrams(textA, 4);
    if (gramsA.size < 25) continue;
    for (let j = i + 1; j < activeSources.length; j++) {
      const b = activeSources[j];
      if (b.isDuplicateOfId) continue;
      const durRatio = Math.min(a.durationSec, b.durationSec) / Math.max(a.durationSec, b.durationSec, 1);
      if (durRatio < 0.86) continue;
      const textB = (subtitlesBySourceId.get(b.id) ?? []).map((l) => normalizeAlignmentText(l.text)).join("");
      const gramsB = buildGrams(textB, 4);
      if (gramsB.size < 25) continue;
      const overlap = countSharedGrams(gramsA, gramsB) / Math.min(gramsA.size, gramsB.size);
      // Also verify head similarity so a distinct pre-roll copy (like src_3 vs src_1!) is NOT treated as duplicate!
      const headA = (subtitlesBySourceId.get(a.id) ?? [])
        .filter((l) => l.absStartSec <= 9.0)
        .map((l) => normalizeAlignmentText(l.text))
        .join("");
      const headB = (subtitlesBySourceId.get(b.id) ?? [])
        .filter((l) => l.absStartSec <= 9.0)
        .map((l) => normalizeAlignmentText(l.text))
        .join("");
      const headSim = jaccardGrams(buildGrams(headA, 3), buildGrams(headB, 3));
      if (overlap >= 0.80 && headSim >= 0.55) {
        if (b.qualityScore > a.qualityScore || (b.qualityScore === a.qualityScore && b.bitrateKbps > a.bitrateKbps)) {
          a.isDuplicateOfId = b.id;
        } else {
          b.isDuplicateOfId = a.id;
        }
      }
    }
  }
  activeSources = sources.filter((s) => !s.isDuplicateOfId);

  // Sequence-aligned cross-source mainline boundary detection (fixes 4-gram premature hook chop!)
  onProgress?.(72, "正在通过连续多句序列对齐定位每条前贴分界点与相对倍速…");
  if (activeSources.length >= 2) {
    const segsBySrc = new Map<
      string,
      Array<{ start: number; end: number; text: string; norm: string; g3: Set<string> }>
    >();
    for (const src of activeSources) {
      const lines = (subtitlesBySourceId.get(src.id) ?? []).filter(
        (l) => l.absStartSec <= Math.min(60, src.durationSec * 0.5),
      );
      segsBySrc.set(
        src.id,
        lines
          .map((l) => {
            const norm = normalizeAlignmentText(l.text);
            return {
              start: l.absStartSec,
              end: l.absEndSec,
              text: l.text,
              norm,
              g3: buildGrams(norm, 3),
            };
          })
          .filter((x) => x.norm.length >= 4),
      );
    }

    const lineMatches = (
      a: { norm: string; g3: Set<string> },
      b: { norm: string; g3: Set<string> },
    ) => {
      if (a.norm.length >= 6 && b.norm.includes(a.norm.slice(0, 6))) return true;
      if (b.norm.length >= 6 && a.norm.includes(b.norm.slice(0, 6))) return true;
      return countSharedGrams(a.g3, b.g3) >= 3;
    };

    for (const src of activeSources) {
      const segs = segsBySrc.get(src.id) ?? [];
      let matchedStart: number | null = null;
      let matchConfidence = 0;

      // Require sustained sequence match: line i matches other[k] AND another line in [i+1..i+4] matches other[k+1..k+5]
      // This completely eliminates false cuts on a single shared keyword like "16亿遗产" inside a viral pre-roll!
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        let confirmedOthers = 0;
        for (const other of activeSources) {
          if (other.id === src.id) continue;
          const otherSegs = segsBySrc.get(other.id) ?? [];
          for (let k = 0; k < otherSegs.length; k++) {
            if (!lineMatches(seg, otherSegs[k])) continue;
            // Verify sequence continuation within next 4 lines (or 15 seconds)
            let followHit = false;
            for (let i2 = i + 1; i2 < Math.min(segs.length, i + 5); i2++) {
              if (segs[i2].start - seg.start > 16) break;
              for (let k2 = k + 1; k2 < Math.min(otherSegs.length, k + 6); k2++) {
                if (otherSegs[k2].start - otherSegs[k].start > 18) break;
                if (lineMatches(segs[i2], otherSegs[k2])) {
                  followHit = true;
                  break;
                }
              }
              if (followHit) break;
            }
            if (followHit) {
              confirmedOthers++;
              break;
            }
          }
        }
        if (confirmedOthers >= 1) {
          matchedStart = seg.start;
          matchConfidence = Math.min(1, 0.65 + confirmedOthers * 0.12);
          break;
        }
      }

      if (matchedStart !== null && matchedStart >= 2.2 && matchedStart <= 34) {
        const snapped = snapToNearestSilenceBoundary(matchedStart, audioBySourceId.get(src.id));
        src.hookEndSec = Math.max(2.0, Math.min(34, snapped));
        src.hookConfidence = Math.round(matchConfidence * 100) / 100;
        src.hasDistinctHook = true;
        src.bodyStartSec = src.hookEndSec;
        const hookLines = (subtitlesBySourceId.get(src.id) ?? []).filter(
          (l) => l.absStartSec < src.hookEndSec - 0.12,
        );
        src.hookText = hookLines.map((l) => l.text).join(" ").slice(0, 120);
      } else {
        src.hookEndSec = 0;
        src.hookConfidence = matchedStart !== null ? Math.round(matchConfidence * 100) / 100 : 0;
        src.hasDistinctHook = false;
        src.bodyStartSec = 0;
        const firstLines = (subtitlesBySourceId.get(src.id) ?? []).slice(0, 2);
        src.hookText = firstLines.map((l) => l.text).join(" ").slice(0, 100);
      }
    }
  }

  // Competitor CTA tail detection & stripping
  onProgress?.(80, "正在识别并剥离末段同行引导片尾卡…");
  for (const src of activeSources) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const lines = subtitlesBySourceId.get(src.id) ?? [];
    const tailLines = lines.filter((l) => l.absStartSec >= Math.max(10, src.durationSec - 11.5));
    const tailCuts = (src.sceneCutTimes ?? []).filter(
      (t) => t > src.durationSec - 8.5 && t < src.durationSec - 0.8,
    );
    const ctaLine = tailLines.find((l) => CTA_TAIL_RE.test(l.text));

    if (ctaLine) {
      const nearbyCut = tailCuts.find(
        (c) => c >= ctaLine.absStartSec - 1.8 && c <= ctaLine.absStartSec + 1.0,
      );
      const rawTrim =
        nearbyCut ??
        snapToNearestSilenceBoundary(ctaLine.absStartSec, audioBySourceId.get(src.id), 0.7, 0.2);
      src.ctaTrimStartSec = Math.max(src.bodyStartSec + 15, Math.min(src.durationSec - 0.5, rawTrim));
      src.ctaDetected = true;
      src.ctaText = ctaLine.text.slice(0, 60);
    } else if (tailCuts.length > 0) {
      const lastCut = tailCuts[tailCuts.length - 1];
      const audioEp = audioBySourceId.get(src.id);
      const speechAfterCut = (audioEp?.runs ?? []).some(
        (r) => r.absStartSec > lastCut + 0.25 && r.absEndSec - r.absStartSec > 0.6,
      );
      if (lastCut >= src.durationSec - 4.8 && lastCut <= src.durationSec - 1.2 && !speechAfterCut) {
        src.ctaTrimStartSec = Math.max(src.bodyStartSec + 15, lastCut);
        src.ctaDetected = true;
        src.ctaText = `末段 ${(src.durationSec - lastCut).toFixed(1)}s 静态引导卡`;
      } else {
        src.ctaTrimStartSec = src.durationSec;
        src.ctaDetected = false;
      }
    } else {
      src.ctaTrimStartSec = src.durationSec;
      src.ctaDetected = false;
    }

    src.bodyEndSec = src.ctaTrimStartSec;
    src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec - src.bodyStartSec) * 100) / 100;
  }

  // Build cross-source splice alignment table with neighborhood confirmation, RANSAC outlier rejection & 10Hz audio verification!
  onProgress?.(87, "正在构建多源兼容换源/顺延续长对齐点表并执行音轨波形精校…");
  const { splicePoints, pairSlopes } = buildVerifiedSplicePoints({
    activeSources,
    subtitlesBySourceId,
    audioBySourceId,
    energyVecsBySourceId: energyVecs,
  });

  // Assign each source's relativeSpeedRatio anchored to the longest active source (=1.00)
  const longestRef = [...activeSources].sort((x, y) => y.durationSec - x.durationSec)[0];
  if (longestRef) {
    longestRef.relativeSpeedRatio = 1.0;
    for (const s of activeSources) {
      if (s.id === longestRef.id) continue;
      const direct = pairSlopes.get(`${longestRef.id}|${s.id}`);
      if (direct) s.relativeSpeedRatio = direct;
    }
  }

  // Extract 1 representative thumbnail per active source
  onProgress?.(94, "正在生成原片缩略图…");
  for (const src of activeSources) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: src.fileName,
      filePath: src.filePath,
      durationSec: src.durationSec,
      absStartSec: 0,
      width: src.width,
      height: src.height,
      fps: src.fps,
      hasAudio: src.hasAudio,
    };
    const thumbTs = src.hasDistinctHook
      ? Math.min(2.0, src.hookEndSec * 0.5)
      : Math.min(4.0, src.durationSec * 0.2);
    src.thumbDataUrl = await extractFrameThumbDataUrl([ep], thumbTs, signal).catch(() => null);
  }

  const finalInspection: MashupSourceInspectionDto = {
    ...inspection,
    duplicateCount: sources.filter((s) => Boolean(s.isDuplicateOfId)).length,
    sources,
  };

  return {
    inspection: finalInspection,
    sources,
    splicePoints,
    audioIndex: localAudioIndex,
    subtitlesBySourceId,
    cacheHits: { audio: audioCacheHit, subtitles: subtitleCacheHit },
  };
}

function findPostSilenceAfter(
  timeSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  durationSec: number,
): number {
  if (!audioEp || audioEp.runs.length === 0) return 0.4;
  for (let i = 0; i < audioEp.runs.length; i++) {
    const r = audioEp.runs[i];
    if (r.absEndSec >= timeSec - 0.5 && r.absStartSec <= timeSec + 0.5) {
      const next = audioEp.runs[i + 1];
      if (!next) return Math.max(0.3, durationSec - r.absEndSec);
      return Math.max(0, next.absStartSec - r.absEndSec);
    }
  }
  return 0.35;
}

function snapSymmetricPostSpeechSilence(
  endSec: number,
  gapSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  minSec: number,
  maxSec: number,
): number {
  let cut = endSec + Math.min(0.12, gapSec * 0.45);
  if (audioEp && audioEp.runs.length > 0) {
    const runIdx = audioEp.runs.findIndex(
      (r) => r.absEndSec >= endSec - 0.5 && r.absStartSec <= endSec + 0.4,
    );
    if (runIdx >= 0) {
      const r = audioEp.runs[runIdx];
      const nextR = audioEp.runs[runIdx + 1];
      const safeEnd = r.absEndSec + Math.min(0.1, Math.max(0.03, gapSec * 0.4));
      cut = nextR ? Math.min(safeEnd, Math.max(r.absEndSec + 0.02, nextR.absStartSec - 0.04)) : safeEnd;
    }
  }
  return Math.round(Math.min(maxSec, Math.max(minSec, cut)) * 100) / 100;
}

function refineCutWithinLocalSilence(
  targetSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  minSec: number,
  maxSec: number,
  maxShiftSec = 0.25,
): number {
  let cut = Math.min(maxSec, Math.max(minSec, targetSec));
  if (audioEp && audioEp.runs.length > 0) {
    const inside = audioEp.runs.find((r) => cut > r.absStartSec + 0.04 && cut < r.absEndSec - 0.04);
    if (inside) {
      const toEnd = inside.absEndSec + 0.04 - cut;
      const toStart = cut - (inside.absStartSec - 0.04);
      if (toEnd <= maxShiftSec && toEnd <= toStart) {
        cut = inside.absEndSec + 0.04;
      } else if (toStart <= maxShiftSec) {
        cut = inside.absStartSec - 0.04;
      }
    }
  }
  return Math.round(Math.min(maxSec, Math.max(minSec, cut)) * 100) / 100;
}

/**
 * 10Hz 对数响度包络跨源波形精校（支持相对倍速重采样）：
 * 以切点前后共 8s 跨接窗口 [tA - 5s, tA + 3s] 做时间缩放后的皮尔逊相关性滑动搜索，
 * 既能把字幕时间戳误差锁定回 ±0.1s，也能在切点后出现镜头/剪辑分支时立即拉低 r 并拦断错误换源。
 */
export function verifyAndAlignSpliceAudio(
  vecA: Float32Array,
  vecB: Float32Array,
  tA: number,
  tBEst: number,
  slopeBoverA: number,
): { alignedB: number; peakR: number } | null {
  if (vecA.length < 40 || vecB.length < 40) return null;
  if (!Number.isFinite(slopeBoverA) || slopeBoverA < 0.7 || slopeBoverA > 1.45) return null;

  const durA = vecA.length / 10;
  const postSec = Math.max(1.0, Math.min(3.0, durA - tA - 0.2));
  const preSec = Math.max(2.5, Math.min(8.0 - postSec, tA - 0.1));
  const totalSecA = preSec + postSec;
  if (totalSecA < 4.5) return null;

  const sA0 = Math.max(0, Math.round((tA - preSec) * 10));
  const wA = Math.round(totalSecA * 10);
  if (sA0 + wA > vecA.length) return null;

  const wB = Math.round(wA / slopeBoverA);
  if (wB < 30 || wB >= vecB.length) return null;

  // Build slope-rescaled log-RMS template from A (dA / dB = slopeBoverA)
  const pat = new Float32Array(wB);
  let sumX = 0;
  for (let i = 0; i < wB; i++) {
    const pos = sA0 + i * slopeBoverA;
    const lo = Math.min(vecA.length - 1, Math.floor(pos));
    const hi = Math.min(vecA.length - 1, lo + 1);
    const frac = pos - Math.floor(pos);
    const val = vecA[lo] * (1 - frac) + vecA[hi] * frac;
    const logV = Math.log10(Math.max(0, val) + 1e-4);
    pat[i] = logV;
    sumX += logV;
  }
  const meanX = sumX / wB;
  let denX = 0;
  for (let i = 0; i < wB; i++) {
    const dx = pat[i] - meanX;
    pat[i] = dx;
    denX += dx * dx;
  }
  if (denX < 1e-8) return null;

  const preStepsB = (tA * 10 - sA0) / slopeBoverA;
  const estStartB = Math.round(tBEst * 10 - preStepsB);
  const searchMin = Math.max(0, estStartB - 100);
  const searchMax = Math.min(vecB.length - wB, estStartB + 100);
  if (searchMin > searchMax) return null;

  // Precompute log-RMS for search slice of B
  const bSliceStart = searchMin;
  const bSliceEnd = searchMax + wB;
  const logB = new Float32Array(bSliceEnd - bSliceStart);
  for (let i = 0; i < logB.length; i++) {
    logB[i] = Math.log10(Math.max(0, vecB[bSliceStart + i]) + 1e-4);
  }

  const corrAt = (startIdx: number): number => {
    const base = startIdx - bSliceStart;
    let sumY = 0;
    for (let i = 0; i < wB; i++) sumY += logB[base + i];
    const meanY = sumY / wB;
    let num = 0;
    let denY = 0;
    for (let i = 0; i < wB; i++) {
      const dy = logB[base + i] - meanY;
      num += pat[i] * dy;
      denY += dy * dy;
    }
    const den = Math.sqrt(denX * denY);
    return den > 1e-9 ? num / den : 0;
  };

  let bestIdx = searchMin;
  let bestR = -2;
  for (let idx = searchMin; idx <= searchMax; idx++) {
    const r = corrAt(idx);
    if (r > bestR) {
      bestR = r;
      bestIdx = idx;
    }
  }

  // Sub-100ms 3-point parabolic refinement around peak
  let refinedIdx = bestIdx;
  if (bestIdx > searchMin && bestIdx < searchMax) {
    const rPrev = corrAt(bestIdx - 1);
    const rNext = corrAt(bestIdx + 1);
    const denom = rPrev - 2 * bestR + rNext;
    if (denom < -1e-6) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (rPrev - rNext)) / denom));
      refinedIdx = bestIdx + delta;
    }
  }

  const alignedB = Math.round(((refinedIdx + preStepsB) / 10) * 100) / 100;
  return { alignedB, peakR: Math.round(bestR * 1000) / 1000 };
}

/**
 * 构建经过「长跨度异常字幕过滤 + 邻域多句序列确认 + 全局 RANSAC 线性离群剔除 + 10Hz 音轨波形精校」的跨源换源点表。
 * 保证每条兼容换源点在 A→B 与 B→A 双向切换时均落在同一句间静音中点，彻底杜绝跳剧情、倒带与复读。
 */
export function buildVerifiedSplicePoints(options: {
  activeSources: MashupSourceItemDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  energyVecsBySourceId?: Map<string, Float32Array>;
}): { splicePoints: MashupMidSplicePointDto[]; pairSlopes: Map<string, number> } {
  const { activeSources, subtitlesBySourceId, audioBySourceId, energyVecsBySourceId } = options;
  const splicePoints: MashupMidSplicePointDto[] = [];
  const pairSlopes = new Map<string, number>();

  interface PreLine {
    line: SubtitleLine;
    norm: string;
    g3: Set<string>;
  }

  const prepLines = (src: MashupSourceItemDto): PreLine[] => {
    const raw = subtitlesBySourceId.get(src.id) ?? [];
    const out: PreLine[] = [];
    for (const l of raw) {
      if (l.absEndSec < src.bodyStartSec + 12 || l.absEndSec > src.bodyEndSec - 8) continue;
      // Reject collapsed/merged long Whisper blocks (>4.8s) whose absEndSec drifts 5–20s past actual dialogue!
      if (l.absEndSec - l.absStartSec > 4.8) continue;
      const norm = normalizeAlignmentText(l.text);
      if (norm.length < 5) continue;
      out.push({ line: l, norm, g3: buildGrams(norm, 3) });
    }
    return out;
  };

  const textSim = (a: PreLine, b: PreLine): number => {
    const shared = countSharedGrams(a.g3, b.g3);
    const minG = Math.max(1, Math.min(a.g3.size, b.g3.size));
    const ratio = shared / minG;
    const sub6 =
      (a.norm.length >= 6 && b.norm.includes(a.norm.slice(0, 6))) ||
      (b.norm.length >= 6 && a.norm.includes(b.norm.slice(0, 6)));
    if ((shared >= 3 && ratio >= 0.45) || sub6) {
      return ratio + (sub6 ? 0.25 : 0);
    }
    return 0;
  };

  const preBySrc = new Map<string, PreLine[]>();
  for (const s of activeSources) preBySrc.set(s.id, prepLines(s));

  for (let i = 0; i < activeSources.length; i++) {
    const a = activeSources[i];
    const preA = preBySrc.get(a.id) ?? [];
    const audioA = audioBySourceId.get(a.id);
    const vecA = energyVecsBySourceId?.get(a.id);

    for (let j = i + 1; j < activeSources.length; j++) {
      const b = activeSources[j];
      if (b.effectiveOrientation !== a.effectiveOrientation) continue;
      const preB = preBySrc.get(b.id) ?? [];
      if (preA.length === 0 || preB.length === 0) continue;
      const audioB = audioBySourceId.get(b.id);
      const vecB = energyVecsBySourceId?.get(b.id);
      const hasAudioVecs = Boolean(vecA && vecA.length >= 40 && vecB && vecB.length >= 40);

      interface RawMatch {
        la: SubtitleLine;
        lb: SubtitleLine;
        gapA: number;
        gapB: number;
        support: number;
        sim: number;
      }

      const rawMatches: RawMatch[] = [];
      for (let idxA = 0; idxA < preA.length; idxA++) {
        const pa = preA[idxA];
        let bestIdxB = -1;
        let bestScore = -1;
        let bestSupport = 0;
        let bestSim = 0;

        for (let idxB = 0; idxB < preB.length; idxB++) {
          const pb = preB[idxB];
          const sim = textSim(pa, pb);
          if (sim <= 0) continue;

          // Chronological neighborhood confirmation within ±3/±4 lines & ±14/±16s
          let support = 0;
          const aLo = Math.max(0, idxA - 3);
          const aHi = Math.min(preA.length - 1, idxA + 3);
          const bLo = Math.max(0, idxB - 4);
          const bHi = Math.min(preB.length - 1, idxB + 4);
          for (let i2 = aLo; i2 <= aHi; i2++) {
            if (i2 === idxA) continue;
            const dA = preA[i2].line.absEndSec - pa.line.absEndSec;
            if (Math.abs(dA) > 14 || Math.abs(dA) < 0.3) continue;
            let hitNeighbor = false;
            for (let j2 = bLo; j2 <= bHi; j2++) {
              if (j2 === idxB) continue;
              const dB = preB[j2].line.absEndSec - pb.line.absEndSec;
              if (dA * dB <= 0 || Math.abs(dB) > 16) continue;
              const localRatio = dA / dB;
              if (localRatio < 0.7 || localRatio > 1.45) continue;
              if (textSim(preA[i2], preB[j2]) > 0) {
                hitNeighbor = true;
                break;
              }
            }
            if (hitNeighbor) support++;
          }

          const score = support * 2.0 + sim;
          if (score > bestScore) {
            bestScore = score;
            bestIdxB = idxB;
            bestSupport = support;
            bestSim = sim;
          }
        }

        if (bestIdxB < 0) continue;
        const la = pa.line;
        const lb = preB[bestIdxB].line;
        const gapA = findPostSilenceAfter(la.absEndSec, audioA, a.durationSec);
        const gapB = findPostSilenceAfter(lb.absEndSec, audioB, b.durationSec);

        // Deduplicate closely spaced matches (<6s in A) keeping stronger support/sim
        const prevM = rawMatches[rawMatches.length - 1];
        if (prevM && la.absEndSec - prevM.la.absEndSec < 6.0) {
          if (bestSupport * 2 + bestSim > prevM.support * 2 + prevM.sim) {
            rawMatches[rawMatches.length - 1] = { la, lb, gapA, gapB, support: bestSupport, sim: bestSim };
          }
        } else if (rawMatches.length < 48) {
          rawMatches.push({ la, lb, gapA, gapB, support: bestSupport, sim: bestSim });
        }
      }

      if (rawMatches.length === 0) continue;

      // Global RANSAC linear timeline fit: tB = invSlope * tA + intercept (slopeBoverA = 1 / invSlope = dA / dB)
      let bestModel: {
        invSlope: number;
        intercept: number;
        inliers: RawMatch[];
        supportSum: number;
        medRes: number;
      } | null = null;

      for (let m1 = 0; m1 < rawMatches.length; m1++) {
        for (let m2 = m1 + 1; m2 < rawMatches.length; m2++) {
          const dA = rawMatches[m2].la.absEndSec - rawMatches[m1].la.absEndSec;
          const dB = rawMatches[m2].lb.absEndSec - rawMatches[m1].lb.absEndSec;
          if (dA < 16 || dB < 12) continue;
          const sBoverA = dA / dB;
          if (sBoverA < 0.72 || sBoverA > 1.38) continue;
          const invSlope = dB / dA;
          const intercept = rawMatches[m1].lb.absEndSec - invSlope * rawMatches[m1].la.absEndSec;

          const inliers: RawMatch[] = [];
          const residuals: number[] = [];
          let supportSum = 0;
          for (const rm of rawMatches) {
            const res = Math.abs(rm.lb.absEndSec - (invSlope * rm.la.absEndSec + intercept));
            if (res <= 3.2) {
              inliers.push(rm);
              residuals.push(res);
              supportSum += rm.support;
            }
          }
          if (inliers.length < 2) continue;
          residuals.sort((x, y) => x - y);
          const medRes = residuals[Math.floor(residuals.length / 2)];
          if (
            !bestModel ||
            inliers.length > bestModel.inliers.length ||
            (inliers.length === bestModel.inliers.length && supportSum > bestModel.supportSum) ||
            (inliers.length === bestModel.inliers.length &&
              supportSum === bestModel.supportSum &&
              medRes < bestModel.medRes)
          ) {
            bestModel = { invSlope, intercept, inliers, supportSum, medRes };
          }
        }
      }

      let slopeBoverA = 1.0;
      let verifiedMatches: RawMatch[] = [];
      let hasLinearConsensus = false;

      if (bestModel && bestModel.inliers.length >= 2) {
        hasLinearConsensus = true;
        // Refine slope using median pairwise slope across inliers for maximum stability
        const inlierSlopes: number[] = [];
        const ins = bestModel.inliers;
        for (let m1 = 0; m1 < ins.length; m1++) {
          for (let m2 = m1 + 1; m2 < ins.length; m2++) {
            const dA = ins[m2].la.absEndSec - ins[m1].la.absEndSec;
            const dB = ins[m2].lb.absEndSec - ins[m1].lb.absEndSec;
            if (dA >= 16 && dB >= 12) {
              const s = dA / dB;
              if (s >= 0.72 && s <= 1.38) inlierSlopes.push(s);
            }
          }
        }
        if (inlierSlopes.length > 0) {
          inlierSlopes.sort((x, y) => x - y);
          slopeBoverA = Math.round(inlierSlopes[Math.floor(inlierSlopes.length / 2)] * 100) / 100;
        } else {
          slopeBoverA = Math.round((1 / bestModel.invSlope) * 100) / 100;
        }
        const refinedInvSlope = 1 / slopeBoverA;
        const intercepts = ins.map((rm) => rm.lb.absEndSec - refinedInvSlope * rm.la.absEndSec).sort((x, y) => x - y);
        const refinedIntercept = intercepts[Math.floor(intercepts.length / 2)];

        pairSlopes.set(`${a.id}|${b.id}`, slopeBoverA);
        pairSlopes.set(`${b.id}|${a.id}`, Math.round((1 / slopeBoverA) * 100) / 100);

        verifiedMatches = rawMatches.filter(
          (rm) => Math.abs(rm.lb.absEndSec - (refinedInvSlope * rm.la.absEndSec + refinedIntercept)) <= 3.2,
        );
      } else {
        // Without a 2-point global linear fit, require neighborhood confirmation (or strong audio check later)
        verifiedMatches = rawMatches.filter((rm) => rm.support >= 1);
      }

      if (verifiedMatches.length === 0) continue;

      // Thin verified matches to >= 12s spacing in A, preferring stronger support + cleaner silence
      const thinned: RawMatch[] = [];
      for (const rm of verifiedMatches) {
        const prevM = thinned[thinned.length - 1];
        if (prevM && rm.la.absEndSec - prevM.la.absEndSec < 12.0) {
          const curScore = rm.support * 2 + Math.min(0.6, Math.min(rm.gapA, rm.gapB));
          const prevScore = prevM.support * 2 + Math.min(0.6, Math.min(prevM.gapA, prevM.gapB));
          if (curScore > prevScore) thinned[thinned.length - 1] = rm;
        } else if (thinned.length < 24) {
          thinned.push(rm);
        }
      }

      const speedDelta = Math.round(Math.abs(slopeBoverA - 1.0) * 100) / 100;
      const minAudioCorr = hasLinearConsensus ? 0.62 : 0.75;

      for (const rm of thinned) {
        const minGap = Math.min(rm.gapA, rm.gapB);
        if (minGap < 0.22) continue;

        // Symmetric shared-silence exit/entry point in A right after rm.la
        const cutA = snapSymmetricPostSpeechSilence(
          rm.la.absEndSec,
          rm.gapA,
          audioA,
          a.bodyStartSec + 10,
          a.bodyEndSec,
        );

        let cutB = snapSymmetricPostSpeechSilence(
          rm.lb.absEndSec,
          rm.gapB,
          audioB,
          b.bodyStartSec,
          b.bodyEndSec - 10,
        );
        let audioCorr: number | undefined;

        let outOfBoundsAligned = false;
        if (hasAudioVecs && vecA && vecB) {
          const audioMatch = verifyAndAlignSpliceAudio(vecA, vecB, cutA, rm.lb.absEndSec, slopeBoverA);
          if (audioMatch) {
            audioCorr = audioMatch.peakR;
            if (audioMatch.peakR >= minAudioCorr) {
              // Never clamp an audio-locked point by >0.25s into b.bodyEndSec - 10; drop if too close to tail/head!
              if (audioMatch.alignedB < b.bodyStartSec || audioMatch.alignedB > b.bodyEndSec - 10) {
                outOfBoundsAligned = true;
              } else {
                cutB = refineCutWithinLocalSilence(
                  audioMatch.alignedB,
                  audioB,
                  b.bodyStartSec,
                  b.bodyEndSec - 10,
                  0.25,
                );
              }
            }
          }
        }

        if (outOfBoundsAligned || cutB < b.bodyStartSec || cutB > b.bodyEndSec - 10) continue;

        const nearCutA = (a.sceneCutTimes ?? []).some((t) => Math.abs(t - cutA) <= 0.85);
        const nearCutB = (b.sceneCutTimes ?? []).some((t) => Math.abs(t - cutB) <= 0.85);
        const nearSceneCut = nearCutA || nearCutB;

        const reasons: string[] = [];
        if (speedDelta > 0.14) reasons.push(`倍速差 ${Math.round(speedDelta * 100)}% (>14%)`);
        if (a.qualityTier === "low" || b.qualityTier === "low") reasons.push("含低清源");
        if (minGap < 0.24) reasons.push(`句尾静音仅 ${minGap.toFixed(2)}s`);
        if (audioCorr !== undefined && audioCorr < minAudioCorr) {
          reasons.push(`音轨波形不连续 (r=${audioCorr.toFixed(3)}<${minAudioCorr})`);
        }
        const compatible = reasons.length === 0;

        splicePoints.push({
          sourceIdA: a.id,
          timeA: cutA,
          sourceIdB: b.id,
          timeB: cutB,
          matchedText: rm.la.text.slice(0, 52),
          postSilenceSec: Math.round(minGap * 100) / 100,
          speedRatioDelta: speedDelta,
          ...(audioCorr !== undefined ? { audioCorr } : {}),
          nearSceneCut,
          compatible,
          ...(reasons.length > 0 ? { incompatReason: reasons.join("；") } : {}),
        });
      }
    }
  }

  return { splicePoints, pairSlopes };
}
