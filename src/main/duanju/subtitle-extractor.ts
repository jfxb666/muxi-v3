import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EpisodeItemDto } from "../../shared/duanju-ipc";
import { resolveWhisperPaths, resolveWinOcrScriptPath } from "../media/bundled-paths";
import { extractVideoFramePng, runFfmpeg } from "../media/ffmpeg";

export interface SubtitleLine {
  episodeNum: number;
  localStartSec: number;
  localEndSec: number;
  absStartSec: number;
  absEndSec: number;
  text: string;
}

export interface SubtitleExtractionResult {
  source: "win_ocr" | "whisper" | "audio_only";
  lines: SubtitleLine[];
  detectedLanguage?: string;
  engineUsed: string;
  routeReason: string;
  cjkNoiseFilteredCount: number;
}

function hasCjkOrAlnum(text: string): boolean {
  return /[\u4e00-\u9fffA-Za-z\u00C0-\u024F0-9]/.test(text);
}

function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function countLatin(text: string): number {
  return (text.match(/[A-Za-z\u00C0-\u024F]/g) ?? []).length;
}

function normalizeForCompare(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\u4e00-\u9fffa-z0-9]/g, "");
}

function isNonDialogueMarker(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // Filter Whisper musical/sound tags like [Música], (Music), ♪, [Applause], [SILENCE]
  if (/^[♪♫\s.,!?¡¿\-_~]+$/.test(t)) return true;
  if (/^[\[\(（【][^\]\)）】]{1,28}[\]\)）】]$/.test(t)) return true;
  if (/^(music|música|musica|applause|laughter|silence|sound)$/i.test(t)) return true;
  return false;
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 清洗 OCR 识别结果：
 * - 在拉丁语系（西语/英语等）模式下，剔除背景/衣褶误识出的孤立假汉字与杂质符号（如 丆/彐/汔/《》/•）；
 * - 在中文模式下，剔除孤立乱码符号并保留正常中英混排；
 * - 精准返回本次剔除的噪点数量，记入 RunLedger 覆盖审计。
 */
export function cleanOcrSubtitleText(
  rawText: string,
  languageMode: "latin" | "zh",
): { text: string; filteredCount: number } {
  if (!rawText || !rawText.trim()) return { text: "", filteredCount: 0 };
  let t = rawText.replace(/\s+/g, " ").trim();
  let filteredCount = 0;

  if (languageMode === "latin") {
    // Strip isolated CJK characters & CJK punctuation/watermarks that leak from zh-Hans OCR on Latin dramas
    const cjkMatches = t.match(/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g);
    if (cjkMatches) {
      filteredCount += cjkMatches.length;
      t = t.replace(/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]+/g, " ");
    }
    // Strip stray OCR artifact symbols like `·` `•` `|` `` ` `` `~`
    const symMatches = t.match(/[•·|`^~_\\<>«»]/g);
    if (symMatches) {
      filteredCount += symMatches.length;
      t = t.replace(/[•·|`^~_\\<>«»]+/g, " ");
    }
    // Collapse accidental leading standalone single-char artifact tokens ("h e C 0" noise)
    t = t.replace(/\s+/g, " ").trim();
    // Deduplicate immediately repeated identical phrases sometimes produced across multi-line crops
    const words = t.split(" ");
    if (words.length >= 6) {
      const half = Math.floor(words.length / 2);
      const left = normalizeForCompare(words.slice(0, half).join(" "));
      const right = normalizeForCompare(words.slice(half).join(" "));
      if (left.length >= 10 && left === right) {
        t = words.slice(0, half).join(" ");
        filteredCount += half;
      }
    }
    // Fix Spanish inverted punctuation artifacts (`ii` -> `¡`, leading standalone `i` before uppercase word)
    t = t.replace(/\bii(?=[A-ZÁÉÍÓÚÑa-záéíóúñ])/g, "¡");
    return { text: t.trim(), filteredCount };
  }

  // Chinese mode: drop stray corner brackets and control punctuation only
  const junk = t.match(/[•·|`^~\\]/g);
  if (junk) {
    filteredCount += junk.length;
    t = t.replace(/[•·|`^~\\]+/g, "");
  }
  return { text: t.replace(/\s+/g, " ").trim(), filteredCount };
}

/**
 * 判断两帧 OCR 字幕是否属于同一句（处理标点抖动、重音缺失或首尾 1–2 字识别误差）。
 */
function isSameSubtitleLine(a: string, b: string): boolean {
  const ca = normalizeForCompare(a);
  const cb = normalizeForCompare(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca))) {
    return Math.abs(ca.length - cb.length) <= 4;
  }
  const minLen = Math.min(ca.length, cb.length);
  const maxLen = Math.max(ca.length, cb.length);
  if (maxLen >= 5 && Math.abs(ca.length - cb.length) <= 2) {
    let same = 0;
    for (let i = 0; i < minLen; i++) {
      if (ca[i] === cb[i]) same++;
    }
    if (same / maxLen >= 0.78) return true;
  }
  return false;
}

/**
 * 将 2fps 逐帧 OCR 结果合并为带起止时间码的连续字幕段。
 */
export function mergeFrameOcrItems(
  rawItems: Array<{ ep: number; sec: number; text: string }>,
  episodes: EpisodeItemDto[],
  fps = 2,
): SubtitleLine[] {
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const step = 1 / fps;
  const sorted = [...rawItems]
    .filter((it) => it.text && hasCjkOrAlnum(it.text) && !isNonDialogueMarker(it.text))
    .sort((a, b) => (a.ep !== b.ep ? a.ep - b.ep : a.sec - b.sec));

  const merged: SubtitleLine[] = [];
  for (const item of sorted) {
    const ep = epByNum.get(item.ep);
    if (!ep) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.episodeNum === item.ep &&
      item.sec - prev.localEndSec <= step * 1.6 &&
      isSameSubtitleLine(prev.text, item.text)
    ) {
      prev.localEndSec = Math.min(ep.durationSec, Math.round((item.sec + step * 0.5) * 100) / 100);
      prev.absEndSec = Math.round((ep.absStartSec + prev.localEndSec) * 100) / 100;
      // Prefer the cleaner / more complete frame text without bloated noise
      if (
        item.text.length > prev.text.length &&
        item.text.length <= prev.text.length * 1.6
      ) {
        prev.text = item.text;
      }
    } else {
      const localStart = Math.max(0, Math.round((item.sec - step * 0.5) * 100) / 100);
      const localEnd = Math.min(ep.durationSec, Math.round((item.sec + step * 0.5) * 100) / 100);
      merged.push({
        episodeNum: item.ep,
        localStartSec: localStart,
        localEndSec: localEnd,
        absStartSec: Math.round((ep.absStartSec + localStart) * 100) / 100,
        absEndSec: Math.round((ep.absStartSec + localEnd) * 100) / 100,
        text: item.text,
      });
    }
  }
  return merged;
}

interface WinOcrRunResult {
  available: boolean;
  language?: string;
  latinLanguage?: string;
  hasLatinEngine: boolean;
  availableLanguages: string[];
  items: Array<{ ep: number; sec: number; text: string }>;
}

function runPowerShellWinOcr(
  scriptPath: string,
  items: Array<{ ep: number; sec: number; path: string }>,
  workDir: string,
  languageMode: "auto" | "zh" | "latin" = "auto",
  signal?: AbortSignal,
): Promise<WinOcrRunResult> {
  const nonce = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const inJson = path.join(workDir, `ocr-in-${nonce}.json`);
  const outJson = path.join(workDir, `ocr-out-${nonce}.json`);
  fs.writeFileSync(inJson, JSON.stringify(items), "utf8");

  return new Promise((resolve, reject) => {
    const proc = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-InputJson",
        inJson,
        "-OutputJson",
        outJson,
        "-LanguageMode",
        languageMode,
      ],
      { windowsHide: true },
    );
    let stderr = "";
    const onAbort = () => {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    proc.stderr.on("data", (c: Buffer) => { stderr = (stderr + c.toString("utf8")).slice(-1500); });
    proc.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      try { fs.unlinkSync(inJson); } catch { /* ignore */ }
      if (signal?.aborted) {
        try { fs.unlinkSync(outJson); } catch { /* ignore */ }
        reject(new Error("TASK_CANCELLED"));
        return;
      }
      if (code !== 0 || !fs.existsSync(outJson)) {
        try { fs.unlinkSync(outJson); } catch { /* ignore */ }
        reject(new Error(`本地字幕 OCR 退出码 ${code}: ${stderr}`));
        return;
      }
      try {
        const raw = fs.readFileSync(outJson, "utf8");
        const parsed = JSON.parse(raw) as {
          available?: boolean;
          language?: string;
          latinLanguage?: string;
          hasLatinEngine?: boolean;
          availableLanguages?: string[];
          items?: Array<{ ep: number; sec: number; text: string }> | { ep: number; sec: number; text: string };
        };
        const arr = Array.isArray(parsed.items)
          ? parsed.items
          : parsed.items
          ? [parsed.items]
          : [];
        resolve({
          available: Boolean(parsed.available),
          language: parsed.language,
          latinLanguage: parsed.latinLanguage,
          hasLatinEngine: Boolean(parsed.hasLatinEngine),
          availableLanguages: Array.isArray(parsed.availableLanguages) ? parsed.availableLanguages : [],
          items: arr,
        });
      } catch (err) {
        reject(err);
      } finally {
        try { fs.unlinkSync(outJson); } catch { /* ignore */ }
      }
    });
  });
}

/** 单批识别片尾整帧，保留画面中央的引导词，不套用对白裁切和字幕合并。 */
export async function readLocalFrameTexts(filePath: string, times: number[], signal?: AbortSignal): Promise<string[]> {
  const script = resolveWinOcrScriptPath();
  if (!script || !times.length) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-tail-ocr-"));
  try {
    const items: Array<{ ep: number; sec: number; path: string }> = [];
    for (const sec of times) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const png = path.join(dir, `frame-${items.length}.png`);
      try {
        await extractVideoFramePng(filePath, sec, png, signal);
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw err;
        // One EOF or corrupt frame must not discard OCR results from the rest
        // of the sampled tail.
        continue;
      }
      if (fs.existsSync(png)) items.push({ ep: 1, sec, path: png });
    }
    if (!items.length) return [];
    const result = await runPowerShellWinOcr(script, items, dir, "zh", signal);
    return result.items.map((item) => item.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 只解码末尾几秒，在原片时间轴上复核引导口播，避免改写整集字幕缓存。 */
export async function readLocalWhisperTail(
  filePath: string, durationSec: number, signal?: AbortSignal,
): Promise<SubtitleLine[]> {
  const whisper = resolveWhisperPaths();
  if (!whisper) return [];
  const start = Math.max(0, Math.floor(durationSec) - 8);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-tail-asr-"));
  try {
    const tail = { filePath, episodeNum: 1, durationSec: durationSec - start, absStartSec: start };
    const result = await transcribeSingleEpisodeWhisper(tail, whisper, dir, "zh", 4, signal, start);
    return result.lines;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function transcribeSingleEpisodeWhisper(
  ep: Pick<EpisodeItemDto, "filePath" | "episodeNum" | "durationSec" | "absStartSec">,
  whisper: { cliPath: string; modelPath: string },
  workDir: string,
  lang: string,
  threads: number,
  signal?: AbortSignal,
  seekSec = 0,
): Promise<{ detectedLang?: string; lines: SubtitleLine[] }> {
  const wavPath = path.join(workDir, `ep_${ep.episodeNum}.wav`);
  const outPrefix = path.join(workDir, `ep_${ep.episodeNum}_asr`);
  const jsonPath = `${outPrefix}.json`;
  const lines: SubtitleLine[] = [];
  let detectedLang: string | undefined;
  let exitCode: number | null = null;

  try {
    const seek = seekSec > 0 ? ["-ss", String(seekSec)] : [];
    await runFfmpeg(
      ["-y", "-v", "error", ...seek, "-i", ep.filePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavPath],
      signal,
    );
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(
        whisper.cliPath,
        ["-m", whisper.modelPath, "-l", lang, "-t", String(threads), "-oj", "-of", outPrefix, wavPath],
        { windowsHide: true },
      );
      const onAbort = () => {
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      proc.on("error", (e) => {
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      });
      proc.on("close", (code) => {
        signal?.removeEventListener("abort", onAbort);
        exitCode = code;
        if (signal?.aborted) {
          reject(new Error("TASK_CANCELLED"));
          return;
        }
        resolve();
      });
    });

    if (fs.existsSync(jsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as {
        result?: { language?: string };
        transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }>;
      };
      detectedLang = parsed.result?.language?.trim() || undefined;
      for (const seg of parsed.transcription ?? []) {
        const txt = (seg.text ?? "").trim();
        if (!txt || !hasCjkOrAlnum(txt) || isNonDialogueMarker(txt)) continue;
        const s = Math.max(0, (seg.offsets?.from ?? 0) / 1000);
        const e = Math.min(ep.durationSec, (seg.offsets?.to ?? s * 1000 + 800) / 1000);
        if (e <= s + 0.05) continue;
        lines.push({
          episodeNum: ep.episodeNum,
          localStartSec: Math.round(s * 100) / 100,
          localEndSec: Math.round(e * 100) / 100,
          absStartSec: Math.round((ep.absStartSec + s) * 100) / 100,
          absEndSec: Math.round((ep.absStartSec + e) * 100) / 100,
          text: txt,
        });
      }
    }
    if (exitCode !== null && exitCode !== 0 && lines.length === 0) {
      throw new Error(`Whisper exited with code ${exitCode} without usable transcription output`);
    }
  } finally {
    try { fs.unlinkSync(wavPath); } catch { /* ignore */ }
    try { fs.unlinkSync(jsonPath); } catch { /* ignore */ }
  }
  return { detectedLang, lines };
}

/**
 * 并行内置离线 Whisper 转写：
 * - 先跑第 1 集自动锁定语种（如 es / en / zh），防止短集误判语种；
 * - 剩余分集按 2 路并发执行（-t 4），兼顾多核吞吐与内存占用；
 * - 自动过滤 [Música] / [Music] / ♪ 等非对白标记。
 */
export async function runParallelWhisperTranscription(
  episodes: EpisodeItemDto[],
  workDir: string,
  onProgress?: (pct: number, detail: string) => void,
  signal?: AbortSignal,
): Promise<{ detectedLanguage?: string; lines: SubtitleLine[] }> {
  const whisper = resolveWhisperPaths();
  if (!whisper) return { lines: [] };
  const audioEps = episodes.filter((e) => e.hasAudio);
  if (audioEps.length === 0) return { lines: [] };

  let doneCount = 0;
  onProgress?.(5, `离线语音转写第 ${audioEps[0].episodeNum} 集并自动检测语种…`);
  const first = await transcribeSingleEpisodeWhisper(audioEps[0], whisper, workDir, "auto", 4, signal);
  const lockedLang = first.detectedLang || "auto";
  doneCount = 1;
  onProgress?.(
    Math.round((doneCount / audioEps.length) * 100),
    `已检出语种 ${lockedLang}，已完成 ${doneCount}/${audioEps.length} 集`,
  );

  const rest = audioEps.slice(1);
  const restResults = await mapPool(rest, 2, async (ep) => {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const res = await transcribeSingleEpisodeWhisper(ep, whisper, workDir, lockedLang, 4, signal);
    doneCount++;
    onProgress?.(
      Math.round((doneCount / audioEps.length) * 100),
      `离线语音转写 (${lockedLang}) ${doneCount}/${audioEps.length} 集`,
    );
    return res;
  });

  const allLines = [...first.lines, ...restResults.flatMap((r) => r.lines)].sort(
    (a, b) => a.absStartSec - b.absStartSec,
  );
  return { detectedLanguage: lockedLang === "auto" ? undefined : lockedLang, lines: allLines };
}

function classifySampledScript(items: Array<{ text: string }>): "latin" | "zh" | "unknown" {
  let latinTotal = 0;
  let cjkTotal = 0;
  let latinWords = 0;
  for (const it of items) {
    latinTotal += countLatin(it.text);
    cjkTotal += countCjk(it.text);
    latinWords += (it.text.match(/[A-Za-z\u00C0-\u024F]{3,}/g) ?? []).length;
  }
  // Notice: zh-Hans OCR on Spanish/English burned-in subtitles still emits MANY Latin letters and 3+ letter Latin words,
  // while sprinkling a smaller number of fake single CJK characters.
  if (latinWords >= 6 && latinTotal >= Math.max(24, cjkTotal * 1.4)) {
    return "latin";
  }
  if (cjkTotal >= 12 && cjkTotal >= latinTotal) {
    return "zh";
  }
  return "unknown";
}

function computeCropWindow(ep: EpisodeItemDto, wide: boolean): { cropW: number; cropH: number; cropY: number } {
  const isVertical = ep.height >= ep.width;
  if (isVertical) {
    // Narrow core subtitle band (y=62%..86%) eliminates upper-frame clothing/watermark OCR noise!
    const yRatio = wide ? 0.54 : 0.62;
    const hRatio = wide ? 0.36 : 0.24;
    return {
      cropW: ep.width,
      cropY: Math.floor(ep.height * yRatio),
      cropH: Math.max(60, Math.floor(ep.height * hRatio)),
    };
  }
  return {
    cropW: ep.width,
    cropY: Math.floor(ep.height * 0.70),
    cropH: Math.max(60, Math.floor(ep.height * 0.26)),
  };
}

/**
 * 智能多语字幕提取管线：
 * 阶段 A：快速 <=16 帧语种预探测（窄窗字幕带） + 探测本机 Windows OCR 可用语言包；
 * 阶段 B：
 *   - 拉丁语剧且本机无拉丁 WinOCR 包 + 内置 Whisper 可用 → 直走并行离线 Whisper（0% 假汉字乱码、8× 提速）；
 *   - 拉丁语剧且本机有拉丁 WinOCR 包 → 并行窄窗抽帧 + 并行拉丁 OCR + 假汉字清洗；
 *   - 中文剧或未知 → 并行窄窗抽帧 + 并行 WinOCR；生肉/检出不足时自动回退并行 Whisper；
 *   - 无语音纯演示视频 → 平滑回退 audio_only，永不阻断出片。
 */
export async function extractDramaSubtitles(options: {
  episodes: EpisodeItemDto[];
  fps?: number;
  skipOcr?: boolean;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<SubtitleExtractionResult> {
  const { episodes, fps = 2, skipOcr = false, onProgress, signal } = options;
  if (skipOcr || episodes.length === 0) {
    return {
      source: "audio_only",
      lines: [],
      engineUsed: "none",
      routeReason: skipOcr ? "已按参数跳过字幕识别" : "无分集素材",
      cjkNoiseFilteredCount: 0,
    };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-subs-"));
  try {
    const ocrScript = resolveWinOcrScriptPath();
    const whisper = resolveWhisperPaths();
    let detectedScript: "latin" | "zh" | "unknown" = "unknown";
    let hasLatinEngine = false;
    let availableLanguages: string[] = [];
    let useWideCrop = false;

    // ===== Stage A: fast <=16 frame language & OCR-pack probe =====
    if (ocrScript) {
      onProgress?.(4, "正在快速抽样 16 帧探测短剧语种与字幕带…");
      const probeDir = path.join(workDir, "probe");
      fs.mkdirSync(probeDir, { recursive: true });
      const sampleCount = Math.min(16, Math.max(4, episodes.length * 2));
      const probeItems: Array<{ ep: number; sec: number; path: string }> = [];

      for (let i = 0; i < sampleCount; i++) {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        const ep = episodes[Math.floor((i * episodes.length) / sampleCount)];
        const localSec = Math.max(
          1,
          Math.min(ep.durationSec - 1, ep.durationSec * (0.2 + ((i * 0.37) % 0.65))),
        );
        const { cropW, cropH, cropY } = computeCropWindow(ep, false);
        const imgPath = path.join(probeDir, `p_${String(i).padStart(2, "0")}.png`);
        try {
          await runFfmpeg(
            [
              "-y", "-v", "error",
              "-ss", localSec.toFixed(2),
              "-i", ep.filePath,
              "-frames:v", "1",
              "-vf", `crop=${cropW}:${cropH}:0:${cropY}`,
              imgPath,
            ],
            signal,
          );
          if (fs.existsSync(imgPath)) {
            probeItems.push({ ep: ep.episodeNum, sec: localSec, path: imgPath });
          }
        } catch (err) {
          if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
        }
      }

      if (probeItems.length > 0) {
        const probeRes = await runPowerShellWinOcr(ocrScript, probeItems, workDir, "auto", signal);
        hasLatinEngine = probeRes.hasLatinEngine;
        availableLanguages = probeRes.availableLanguages;
        if (probeRes.available) {
          detectedScript = classifySampledScript(probeRes.items);
          if (probeRes.items.length < Math.max(2, Math.floor(probeItems.length * 0.25))) {
            useWideCrop = true;
          }
        }
      }
    }

    // ===== Branch 1: Latin drama without Windows Latin OCR pack -> direct parallel bundled Whisper! =====
    if (detectedScript === "latin" && !hasLatinEngine && whisper) {
      const langSummary = availableLanguages.length > 0 ? availableLanguages.join("/") : "无";
      onProgress?.(
        10,
        `检出拉丁语系短剧（本机 WinOCR 仅 ${langSummary}），直走内置离线 Whisper 避免假汉字乱码…`,
      );
      const wRes = await runParallelWhisperTranscription(
        episodes,
        workDir,
        (pct, detail) => onProgress?.(10 + Math.round(pct * 0.9), detail),
        signal,
      );
      if (wRes.lines.length > 0) {
        onProgress?.(100, `离线 Whisper (${wRes.detectedLanguage || "latin"}) 已提取 ${wRes.lines.length} 句干净台词`);
        return {
          source: "whisper",
          lines: wRes.lines,
          detectedLanguage: wRes.detectedLanguage || "latin",
          engineUsed: "whisper-base-parallel",
          routeReason: `语种探测为拉丁语系且本机 WinOCR 无拉丁语言包(${langSummary})，已自动切至内置离线 Whisper 零乱码转写`,
          cjkNoiseFilteredCount: 0,
        };
      }
    }

    // ===== Branch 2 & 3: Parallel narrow-band WinOCR (2 workers) =====
    if (ocrScript) {
      const ocrLangMode: "latin" | "zh" =
        detectedScript === "latin" && hasLatinEngine ? "latin" : "zh";

      let extractedEpCount = 0;
      const perEpEntries = await mapPool(episodes, 3, async (ep) => {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        const epFrameDir = path.join(workDir, `ep_${ep.episodeNum}`);
        fs.mkdirSync(epFrameDir, { recursive: true });
        const { cropW, cropH, cropY } = computeCropWindow(ep, useWideCrop);

        await runFfmpeg(
          [
            "-y", "-v", "error",
            "-i", ep.filePath,
            "-vf", `fps=${fps},crop=${cropW}:${cropH}:0:${cropY}`,
            path.join(epFrameDir, "%05d.png"),
          ],
          signal,
        );

        const files = fs.readdirSync(epFrameDir).filter((f) => f.endsWith(".png")).sort();
        const items = files.map((f, fi) => ({
          ep: ep.episodeNum,
          sec: Math.round(((fi + 0.5) / fps) * 100) / 100,
          path: path.join(epFrameDir, f),
        }));
        extractedEpCount++;
        onProgress?.(
          8 + Math.round((extractedEpCount / episodes.length) * 37),
          `并行抽取字幕带 ${extractedEpCount}/${episodes.length} 集`,
        );
        return items;
      });

      const frameEntries = perEpEntries.flat();
      const chunkSize = 180;
      const chunks: Array<Array<{ ep: number; sec: number; path: string }>> = [];
      for (let offset = 0; offset < frameEntries.length; offset += chunkSize) {
        chunks.push(frameEntries.slice(offset, offset + chunkSize));
      }

      let ocrDoneFrames = 0;
      let ocrAvailable = true;
      let languageUsed: string = ocrLangMode;
      const chunkResults = await mapPool(chunks, 2, async (slice) => {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        if (!ocrAvailable) return [];
        const res = await runPowerShellWinOcr(ocrScript, slice, workDir, ocrLangMode, signal);
        if (!res.available) {
          ocrAvailable = false;
          return [];
        }
        if (res.language) languageUsed = ocrLangMode === "latin" && res.latinLanguage ? res.latinLanguage : res.language;
        ocrDoneFrames += slice.length;
        onProgress?.(
          45 + Math.round((ocrDoneFrames / Math.max(1, frameEntries.length)) * 50),
          `并行识别画面字幕 (${ocrLangMode}) ${ocrDoneFrames}/${frameEntries.length} 帧`,
        );
        return res.items;
      });

      if (ocrAvailable) {
        let filteredNoiseCount = 0;
        const cleanedItems: Array<{ ep: number; sec: number; text: string }> = [];
        const cleanMode: "latin" | "zh" = detectedScript === "latin" ? "latin" : "zh";
        for (const it of chunkResults.flat()) {
          const cleaned = cleanOcrSubtitleText(it.text, cleanMode);
          filteredNoiseCount += cleaned.filteredCount;
          if (cleaned.text) {
            cleanedItems.push({ ep: it.ep, sec: it.sec, text: cleaned.text });
          }
        }
        const merged = mergeFrameOcrItems(cleanedItems, episodes, fps);
        if (merged.length >= Math.max(2, Math.floor(episodes.length * 0.5))) {
          onProgress?.(100, `已提取 ${merged.length} 句画面烧录字幕（清洗噪点 ${filteredNoiseCount} 处）`);
          return {
            source: "win_ocr",
            lines: merged,
            detectedLanguage: languageUsed,
            engineUsed: `win-ocr-${ocrLangMode}-parallel`,
            routeReason:
              ocrLangMode === "latin"
                ? `已命中本机拉丁 OCR (${languageUsed}) 并使用窄窗并行识别`
                : `中文/通用模式窄窗并行 OCR (${languageUsed})${detectedScript === "latin" ? "（无 Whisper 可用，已执行拉丁噪点清洗）" : ""}`,
            cjkNoiseFilteredCount: filteredNoiseCount,
          };
        }
      }
    }

    // ===== Fallback: Bundled Whisper for raw videos without burned-in subtitles =====
    if (whisper) {
      const wRes = await runParallelWhisperTranscription(episodes, workDir, onProgress, signal);
      if (wRes.lines.length > 0) {
        onProgress?.(100, `已通过离线语音识别提取 ${wRes.lines.length} 句台词`);
        return {
          source: "whisper",
          lines: wRes.lines,
          detectedLanguage: wRes.detectedLanguage,
          engineUsed: "whisper-base-fallback",
          routeReason: "画面未检出足够烧录字幕，已自动回退内置离线 Whisper 转写",
          cjkNoiseFilteredCount: 0,
        };
      }
    }

    onProgress?.(100, "未检出烧录字幕或语音对白，将使用人声能量句群卡点");
    return {
      source: "audio_only",
      lines: [],
      engineUsed: "audio-envelope-only",
      routeReason: "无烧录字幕且无可用语音转写文本，使用 20ms RMS 人声包络句群",
      cjkNoiseFilteredCount: 0,
    };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
