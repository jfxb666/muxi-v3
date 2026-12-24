import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { EpisodeItemDto } from "../../shared/duanju-ipc";
import { resolveDataDir } from "../storage/app-store";
import type { EpisodeAudioIndex } from "./audio-envelope";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * AnalysisCache（按素材指纹缓存音频包络、多语字幕与导演分批分镜结果）：
 * - 指纹由每集 `(episodeNum, fileName, size, mtimeMs)` 生成 SHA-256，任意分集增删改自动失效；
 * - 用户切换条数、时长区间或排片分布策略时，秒级命中本地音频/字幕缓存，零重复抽帧与扫描；
 * - 导演高清视觉精看按批次落盘检查点，某批因网络抖动失败重跑时自动断点续跑，不重复消耗 Token。
 */

export interface CachedSubtitleBundle {
  version: 2;
  source: "win_ocr" | "whisper" | "audio_only";
  lines: SubtitleLine[];
  detectedLanguage?: string;
  engineUsed?: string;
  cjkNoiseFilteredCount?: number;
}

export interface CachedTextAiBatchResult {
  version: 1;
  episodeRangeLabel: string;
  detectedTitle: string | null;
  chunkSummary: string | null;
  characters: string[];
  climaxNotes: string[];
  topOpens: Array<{
    id: string;
    score: number;
    hookCategory?: string;
    zhTranslation?: string;
    whyWorks?: string;
  }>;
  topEnds: Array<{
    id: string;
    score: number;
    zhTranslation?: string;
    whyWorks?: string;
  }>;
}

export interface CachedDirectorBatchResult {
  version: 1;
  episodeRangeLabel: string;
  detectedTitle: string | null;
  summary: string | null;
  hooks: string[];
}

export function computeDramaFingerprint(episodes: EpisodeItemDto[]): string {
  const hash = crypto.createHash("sha256");
  hash.update("muxi-analysis-cache-v1\n");
  for (const ep of episodes) {
    let size = 0;
    let mtimeSec = 0;
    try {
      const st = fs.statSync(ep.filePath);
      size = st.size;
      mtimeSec = Math.floor(st.mtimeMs / 1000);
    } catch {
      // Synthetic unit-test episodes without real file on disk
      size = Math.round(ep.durationSec * 1000);
    }
    hash.update(
      `${ep.episodeNum}|${ep.fileName}|${ep.durationSec.toFixed(2)}|${size}|${mtimeSec}\n`,
    );
  }
  return hash.digest("hex").slice(0, 20);
}

function getFingerprintDir(fingerprint: string): string {
  const dir = path.join(resolveDataDir(), "analysis-cache", fingerprint);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadCachedAudioIndex(fingerprint: string): EpisodeAudioIndex[] | null {
  try {
    const file = path.join(getFingerprintDir(fingerprint), "audio-index.json");
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      version?: number;
      audioIndex?: EpisodeAudioIndex[];
    };
    if (parsed.version !== 1 || !Array.isArray(parsed.audioIndex)) return null;
    return parsed.audioIndex;
  } catch {
    return null;
  }
}

export function saveCachedAudioIndex(
  fingerprint: string,
  audioIndex: EpisodeAudioIndex[],
): void {
  try {
    const file = path.join(getFingerprintDir(fingerprint), "audio-index.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, audioIndex }), "utf8");
  } catch {
    // Cache write failures must never block planning
  }
}

export function loadCachedSubtitles(fingerprint: string): CachedSubtitleBundle | null {
  try {
    const file = path.join(getFingerprintDir(fingerprint), "subtitles.json");
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as CachedSubtitleBundle;
    if (parsed.version !== 2 || !Array.isArray(parsed.lines)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedSubtitles(
  fingerprint: string,
  source: "win_ocr" | "whisper" | "audio_only",
  lines: SubtitleLine[],
  meta?: { detectedLanguage?: string; engineUsed?: string; cjkNoiseFilteredCount?: number },
): void {
  try {
    const file = path.join(getFingerprintDir(fingerprint), "subtitles.json");
    const payload: CachedSubtitleBundle = {
      version: 2,
      source,
      lines,
      ...(meta?.detectedLanguage ? { detectedLanguage: meta.detectedLanguage } : {}),
      ...(meta?.engineUsed ? { engineUsed: meta.engineUsed } : {}),
      ...(meta?.cjkNoiseFilteredCount !== undefined
        ? { cjkNoiseFilteredCount: meta.cjkNoiseFilteredCount }
        : {}),
    };
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  } catch {
    // ignore
  }
}

function textBatchCacheFilePath(fingerprint: string, model: string, batchKey: string): string {
  const modelKey = crypto.createHash("sha1").update(model.trim().toLowerCase()).digest("hex").slice(0, 10);
  const safeBatch = batchKey.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(getFingerprintDir(fingerprint), "text-ai-batches");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${modelKey}-${safeBatch}.json`);
}

export function loadCachedTextAiBatch(
  fingerprint: string,
  model: string,
  batchKey: string,
): CachedTextAiBatchResult | null {
  try {
    const file = textBatchCacheFilePath(fingerprint, model, batchKey);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as CachedTextAiBatchResult;
    if (parsed.version !== 1 || !Array.isArray(parsed.topOpens) || !Array.isArray(parsed.topEnds)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedTextAiBatch(
  fingerprint: string,
  model: string,
  batchKey: string,
  result: Omit<CachedTextAiBatchResult, "version">,
): void {
  try {
    const file = textBatchCacheFilePath(fingerprint, model, batchKey);
    const payload: CachedTextAiBatchResult = { version: 1, ...result };
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  } catch {
    // ignore
  }
}

function batchCacheFilePath(fingerprint: string, model: string, batchKey: string): string {
  const modelKey = crypto.createHash("sha1").update(model.trim().toLowerCase()).digest("hex").slice(0, 10);
  const safeBatch = batchKey.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(getFingerprintDir(fingerprint), "director-batches");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${modelKey}-${safeBatch}.json`);
}

export function loadCachedDirectorBatch(
  fingerprint: string,
  model: string,
  batchKey: string,
): CachedDirectorBatchResult | null {
  try {
    const file = batchCacheFilePath(fingerprint, model, batchKey);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as CachedDirectorBatchResult;
    if (parsed.version !== 1 || !Array.isArray(parsed.hooks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedDirectorBatch(
  fingerprint: string,
  model: string,
  batchKey: string,
  result: Omit<CachedDirectorBatchResult, "version">,
): void {
  try {
    const file = batchCacheFilePath(fingerprint, model, batchKey);
    const payload: CachedDirectorBatchResult = { version: 1, ...result };
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  } catch {
    // ignore
  }
}
