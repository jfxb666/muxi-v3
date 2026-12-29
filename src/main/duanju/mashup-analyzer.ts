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
import { probeMedia, runFfmpegStderr } from "../media/ffmpeg";
import {
  computeDramaFingerprint,
  loadCachedAudioIndex,
  loadCachedSubtitles,
  saveCachedAudioIndex,
  saveCachedSubtitles,
} from "./analysis-cache";
import { buildDramaAudioIndex, type EpisodeAudioIndex } from "./audio-envelope";
import {
  bestSlidingPearson,
  buildGrams,
  buildVerifiedSplicePoints,
  compute10HzEnergyVector,
  countSharedGrams,
  jaccardGrams,
  normalizeAlignmentText,
  verifyAndAlignSpliceAudio,
} from "./mashup-splice-aligner";
import {
  CONJUNCTION_CONTINUATION_PREFIX_RE,
  classifySourceOpeningHook,
  scoreHookExcerptSalience,
} from "./mashup-candidate-pools";

export { classifySourceOpeningHook } from "./mashup-candidate-pools";
import {
  extractDramaSubtitles,
  readLocalFrameTexts,
  readLocalWhisperTail,
  runParallelWhisperTranscription,
  type SubtitleLine,
} from "./subtitle-extractor";
import { inspectDramaInputs } from "./timeline-probe";
import { extractFrameThumbDataUrl } from "./vision-storyboard";

export {
  buildVerifiedSplicePoints,
  compute10HzEnergyVector,
  verifyAndAlignSpliceAudio,
} from "./mashup-splice-aligner";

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
  /看全集|完整剧情|完整版|未完待续|不用下载|后续.*完整|点个关注|主页看|更多精彩|移步评论区|点击.*剧场|河马剧场|红果短剧/;

// 「点击…观看」也可能是剧情叙述。字幕与补帧只接受独立的链接指令。
const CTA_LINK_RE =
  /^[请請]?(?:[点點][击擊]?(?:左?下方|左下角)(?:[链鏈]接)?|下方[链鏈]接)(?:免费)?(?:[观觀]?看(?:[视視][频頻])?(?:全集|下一集|完整版))?$/;

const compactTailText = (text: string) => text.replace(/[\s\p{P}]/gu, "");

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

function isOcrTextClean(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const garbageHits = (trimmed.match(OCR_GARBAGE_RE) ?? []).length;
  if (garbageHits >= 2 || garbageHits / trimmed.length > 0.14) return false;
  // Reject punctuation-dominated garbage like "． ！" or "一了"
  const meaningful = (trimmed.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
  return meaningful >= 2 && meaningful / trimmed.length >= 0.55;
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
  /** C7: 按 sourceId 精确对齐的音频包络（与最终 activeSources 严格一致，绝无下标错配） */
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  /** C7/I12: 原始分析缓存指纹（与二阶段去重前 pseudoEps 对应），持久化到 session 供单条修复使用 */
  analysisFingerprint: string;
  /** C7/I12: sourceId → 原始 pseudoEps episodeNum 稳定映射 */
  analysisSourceEpisodeMap: Record<string, number>;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  energyVecsBySourceId?: Map<string, Float32Array>;
  cacheHits: { audio: boolean; subtitles: boolean };
}

/** 最后 6 秒内取尾卡之前的近黑转场，兼容只有一帧的黑闪。 */
async function findTailFade(src: MashupSourceItemDto, signal?: AbortSignal): Promise<number | undefined> {
  const start = Math.max(0, src.durationSec - 6);
  const log = await runFfmpegStderr([
    "-hide_banner", "-nostdin", "-v", "info", "-ss", start.toFixed(3), "-i", src.filePath,
    "-t", "6", "-vf", "scale=180:-2,blackdetect=d=0.12:pix_th=0.13:pic_th=0.86", "-an", "-f", "null", "-",
  ], signal);
  const fades = [...log.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)]
    .filter((m) => Number(m[2]) > Number(m[1]) && start + Number(m[2]) < src.durationSec - 0.5);
  const fade = fades.at(-1);
  return fade ? Math.round((start + Number(fade[1])) * 100) / 100 : undefined;
}

// 只接受完整的末段指令，容忍同音误字及局部 Whisper 将指令拆成多行。
const SPOKEN_CTA_RE =
  /^(?:请|請)?[点點][击擊]左?[下笑][方风風](?:[链鏈]接)?(?:[观觀关關]?看(?:[视視][频頻]|士兵)?(?:[全前][集级級击擊]|下一集)|下一?[集击擊]更精彩)$/;

function spokenTail(lines: SubtitleLine[], durationSec: number) {
  if ((lines.at(-1)?.absEndSec ?? 0) < durationSec - 1.5) return;
  let text = "";
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
    const line = lines[i];
    const next = lines[i + 1];
    if (line.absStartSec < durationSec - 5 || (next && next.absStartSec - line.absEndSec > 0.4)) break;
    text = compactTailText(line.text) + text;
    if (SPOKEN_CTA_RE.test(text)) return { start: line.absStartSec, text };
  }
}

export async function stripMashupCtaTail(
  src: MashupSourceItemDto, lines: SubtitleLine[], audio: EpisodeAudioIndex | undefined, signal?: AbortSignal,
): Promise<void> {
  const tailLines = lines.filter((l) => l.absStartSec >= Math.max(10, src.durationSec - 11.5));
  const tailCuts = (src.sceneCutTimes ?? []).filter((t) => t > src.durationSec - 8.5 && t < src.durationSec - 0.8);
  const ctaLine = tailLines.find((l) => CTA_TAIL_RE.test(l.text) || CTA_LINK_RE.test(compactTailText(l.text)));
  const spoken = spokenTail(tailLines, src.durationSec);
  const cuts = spoken ? tailCuts.filter((t) => t >= src.bodyStartSec + 15 && Math.abs(t - spoken.start) <= 1) : [];
  let trim = src.durationSec;
  let text = "";
  const applyCtaLineFallback = (): boolean => {
    if (!ctaLine || src.durationSec <= src.bodyStartSec + 15.5) return false;
    const nearbyCut = tailCuts.find((c) => c >= ctaLine.absStartSec - 1.8 && c <= ctaLine.absStartSec + 1);
    const raw = nearbyCut ?? snapToNearestSilenceBoundary(ctaLine.absStartSec, audio, 0.7, 0.2);
    const minTrim = src.bodyStartSec + 15;
    const maxTrim = src.durationSec - 0.5;
    if (maxTrim < minTrim) return false;
    trim = Math.max(minTrim, Math.min(maxTrim, raw));
    text = ctaLine.text.slice(0, 60);
    return true;
  };
  if (ctaLine && (!cuts.length || !src.hasAudio)) {
    applyCtaLineFallback();
  } else if (cuts.length && src.hasAudio) {
    // 融合字幕可能早于最后一句对白结束。只用它筛选切镜，复核口播起点后才按切镜收尾。
    try {
      const local = spokenTail(
        await Promise.race([
          readLocalWhisperTail(src.filePath, src.durationSec, signal),
          new Promise<SubtitleLine[] | undefined>((resolve) => setTimeout(() => resolve(undefined), 200)),
        ]) ?? [],
        src.durationSec,
      );
      if (local) {
        const nearest = cuts.sort((a, b) => Math.abs(a - local.start) - Math.abs(b - local.start))[0];
        if (Math.abs(nearest - local.start) <= 0.2) {
          trim = nearest;
          text = local.text;
        }
      }
    } catch {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
    }
    if (!text) applyCtaLineFallback();
  }
  if (!text && src.durationSec > src.bodyStartSec + 15.5) {
    try {
      const fade = await findTailFade(src, signal);
      const cut = tailCuts.at(-1);
      const silentCut = cut !== undefined && cut >= src.durationSec - 4.8 && cut <= src.durationSec - 1.2 &&
        audio?.runs.length && !audio.runs.some((r) => r.absEndSec > cut + 0.25 && r.absEndSec - r.absStartSec > 0.6);
      const boundary = fade ?? (silentCut ? cut : undefined);
      if (boundary !== undefined && boundary >= src.bodyStartSec + 15) {
        const times = [boundary + 0.3, src.durationSec - 0.5, src.durationSec - 0.1]
          .map((t) => Math.round(t * 100) / 100).filter((t) => t > boundary);
        const frames = await readLocalFrameTexts(src.filePath, [...new Set(times)], signal);
        const confirmed = frames.map(compactTailText)
          .find((s) => CTA_LINK_RE.test(s) || /[观觀]看全集|[点點]个关注/.test(s));
        if (confirmed) {
          trim = boundary;
          text = confirmed.slice(0, 60);
        }
      }
    } catch {
      // 缺少 OCR 或无法读帧时，单凭静音或黑屏不足以删除正片。
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
    }
  }
  src.ctaTrimStartSec = trim;
  src.ctaDetected = Boolean(text);
  src.ctaText = text;
  src.bodyEndSec = trim;
  src.usableBodySec = Math.round(Math.max(0, trim - src.bodyStartSec) * 100) / 100;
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
        ? compute10HzEnergyVector(src.filePath, Math.min(900, src.durationSec), signal).catch((err) => {
            if (signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw err;
            return new Float32Array(0);
          })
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
      let dualSourceConfirmed = false;

      // Require sustained sequence match: line i matches other[k] AND another line in [i+1..i+4] matches other[k+1..k+5]
      // This completely eliminates false cuts on a single shared keyword like "16亿遗产" inside a viral pre-roll!
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        let confirmedOthers = 0;
        let dualSourceCount = 0;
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
              if (otherSegs[k].start >= 2.0) dualSourceCount++;
              break;
            }
          }
        }
        if (confirmedOthers >= 1) {
          matchedStart = seg.start;
          dualSourceConfirmed = dualSourceCount >= 1;
          // Dual-source confirmation auto-boosts confidence to >= 0.85
          matchConfidence = dualSourceConfirmed
            ? Math.max(0.85, Math.min(1, 0.74 + confirmedOthers * 0.12))
            : Math.min(1, 0.65 + confirmedOthers * 0.12);
          break;
        }
      }

      if (matchedStart !== null && matchedStart >= 2.2 && matchedStart <= 34) {
        const snapped = snapToNearestSilenceBoundary(matchedStart, audioBySourceId.get(src.id));
        const clampedEnd = Math.max(2.0, Math.min(34, snapped));

        // Guard: never snap hookEndSec into the middle of the last pre-roll line
        // Find the last line whose start is before matchedStart (not clampedEnd, which may already be pulled back)
        const allSubs = subtitlesBySourceId.get(src.id) ?? [];
        const lastPreLine = [...allSubs]
          .reverse()
          .find((l) => l.absStartSec < matchedStart! - 0.15);
        let safeEnd = clampedEnd;
        if (lastPreLine && clampedEnd < lastPreLine.absEndSec - 0.12) {
          safeEnd = Math.min(matchedStart, lastPreLine.absEndSec + 0.08);
        }

        // Dual-source independent pre-roll mutual confirmation
        if (dualSourceConfirmed) {
          src.hookEndSec = Math.max(2.0, Math.min(34, safeEnd));
          src.hookConfidence = Math.round(matchConfidence * 100) / 100;
          src.hasDistinctHook = true;
          src.bodyStartSec = src.hookEndSec;
          const hookLines = (subtitlesBySourceId.get(src.id) ?? []).filter(
            (l) => l.absStartSec < src.hookEndSec - 0.12,
          );
          src.hookText = hookLines.map((l) => l.text).join(" ").slice(0, 120);
          src.hookDetectionNote = `双源独立前贴互证：${src.hookEndSec.toFixed(1)}s 处匹配到其他源相同正片主线，置信度 ${(matchConfidence * 100).toFixed(0)}%`;
        } else {
          // Single-side pre-roll: I6 使用提炼的纯函数进行结构证据判定
          const preText = allSubs
            .filter((l) => l.absEndSec <= clampedEnd)
            .map((l) => l.text)
            .join(" ");
          const openingVerdict = classifySourceOpeningHook({
            preText,
            sceneCutTimes: src.sceneCutTimes ?? [],
            boundarySec: clampedEnd,
          });

          if (!openingVerdict.isDistinctHook) {
            // The other source simply trimmed its opening; this source just retains normal body opening
            src.hookEndSec = 0;
            src.hookConfidence = 0;
            src.hasDistinctHook = false;
            src.bodyStartSec = 0;
            const firstLines = (subtitlesBySourceId.get(src.id) ?? []).slice(0, 2);
            src.hookText = firstLines.map((l) => l.text).join(" ").slice(0, 100);
            src.hookDetectionNote = openingVerdict.reason;
          } else {
            src.hookEndSec = Math.max(2.0, Math.min(34, safeEnd));
            src.hookConfidence = Math.round(matchConfidence * 100) / 100;
            src.hasDistinctHook = true;
            src.bodyStartSec = src.hookEndSec;
            const hookLines = (subtitlesBySourceId.get(src.id) ?? []).filter(
              (l) => l.absStartSec < src.hookEndSec - 0.12,
            );
            src.hookText = hookLines.map((l) => l.text).join(" ").slice(0, 120);
            src.hookDetectionNote = `${openingVerdict.reason}（置信度 ${(matchConfidence * 100).toFixed(0)}%）`;
          }
        }
      } else {
        src.hookEndSec = 0;
        src.hookConfidence = matchedStart !== null ? Math.round(matchConfidence * 100) / 100 : 0;
        src.hasDistinctHook = false;
        src.bodyStartSec = 0;
        const firstLines = (subtitlesBySourceId.get(src.id) ?? []).slice(0, 2);
        src.hookText = firstLines.map((l) => l.text).join(" ").slice(0, 100);
        if (matchedStart === null) {
          src.hookDetectionNote = "未检测到跨源主线对齐点，未识别到独立片头前贴";
        } else if (matchedStart < 2.2) {
          src.hookDetectionNote = `主线匹配点 ${matchedStart.toFixed(1)}s 过早（<2.2s），不构成独立前贴`;
        } else {
          src.hookDetectionNote = `主线匹配点 ${matchedStart.toFixed(1)}s 超出前贴上限（>34s）`;
        }
      }
    }
  }

  // Competitor CTA tail detection & stripping
  onProgress?.(80, "正在识别并剥离末段同行引导片尾卡…");
  for (const src of activeSources) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    await stripMashupCtaTail(src, subtitlesBySourceId.get(src.id) ?? [], audioBySourceId.get(src.id), signal);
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

  // C7: 构造稳定的 sourceId→episodeNum 映射（基于二阶段去重前的 pseudoEps）
  const analysisSourceEpisodeMap: Record<string, number> = {};
  for (const [epNum, src] of epNumToSource) {
    analysisSourceEpisodeMap[src.id] = epNum;
  }

  return {
    inspection: finalInspection,
    sources,
    splicePoints,
    audioIndex: localAudioIndex,
    audioBySourceId,
    analysisFingerprint: fingerprint,
    analysisSourceEpisodeMap,
    subtitlesBySourceId,
    energyVecsBySourceId: energyVecs,
    cacheHits: { audio: audioCacheHit, subtitles: subtitleCacheHit },
  };
}
