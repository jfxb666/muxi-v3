import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EpisodeItemDto } from "../../shared/duanju-ipc";
import { resolveWhisperPaths, resolveWinOcrScriptPath } from "../media/bundled-paths";
import { runFfmpeg } from "../media/ffmpeg";

export interface SubtitleLine {
  episodeNum: number;
  localStartSec: number;
  localEndSec: number;
  absStartSec: number;
  absEndSec: number;
  text: string;
}

function hasCjkOrAlnum(text: string): boolean {
  return /[\u4e00-\u9fffA-Za-z0-9]/.test(text);
}

/**
 * 判断两帧 OCR 字幕是否属于同一句（处理标点抖动或首尾 1 字识别误差）。
 */
function isSameSubtitleLine(a: string, b: string): boolean {
  const clean = (s: string) => s.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "");
  const ca = clean(a);
  const cb = clean(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca))) {
    return Math.abs(ca.length - cb.length) <= 2;
  }
  let same = 0;
  const minLen = Math.min(ca.length, cb.length);
  const maxLen = Math.max(ca.length, cb.length);
  if (maxLen >= 5 && Math.abs(ca.length - cb.length) <= 1) {
    for (let i = 0; i < minLen; i++) {
      if (ca[i] === cb[i]) same++;
    }
    if (same / maxLen >= 0.8) return true;
  }
  return false;
}

/**
 * 将 2fps 逐帧 OCR 结果合并为带起止时间码的连续字幕段（移植自 03_merge_ocr.py）。
 */
export function mergeFrameOcrItems(
  rawItems: Array<{ ep: number; sec: number; text: string }>,
  episodes: EpisodeItemDto[],
  fps = 2,
): SubtitleLine[] {
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const step = 1 / fps;
  const sorted = [...rawItems]
    .filter((it) => it.text && hasCjkOrAlnum(it.text))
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
      if (item.text.length > prev.text.length) {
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

function runPowerShellWinOcr(
  scriptPath: string,
  items: Array<{ ep: number; sec: number; path: string }>,
  workDir: string,
  signal?: AbortSignal,
): Promise<{ available: boolean; items: Array<{ ep: number; sec: number; text: string }> }> {
  const inJson = path.join(workDir, `ocr-in-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const outJson = path.join(workDir, `ocr-out-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  fs.writeFileSync(inJson, JSON.stringify(items), "utf8");

  return new Promise((resolve, reject) => {
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-InputJson", inJson, "-OutputJson", outJson],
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
          items?: Array<{ ep: number; sec: number; text: string }> | { ep: number; sec: number; text: string };
        };
        const arr = Array.isArray(parsed.items)
          ? parsed.items
          : parsed.items
          ? [parsed.items]
          : [];
        resolve({ available: Boolean(parsed.available), items: arr });
      } catch (err) {
        reject(err);
      } finally {
        try { fs.unlinkSync(outJson); } catch { /* ignore */ }
      }
    });
  });
}

async function runWhisperFallback(
  episodes: EpisodeItemDto[],
  workDir: string,
  onProgress?: (pct: number, detail: string) => void,
  signal?: AbortSignal,
): Promise<SubtitleLine[]> {
  const whisper = resolveWhisperPaths();
  if (!whisper) return [];

  const lines: SubtitleLine[] = [];
  for (let idx = 0; idx < episodes.length; idx++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const ep = episodes[idx];
    if (!ep.hasAudio) continue;
    onProgress?.(
      Math.round(((idx + 0.2) / episodes.length) * 100),
      `第 ${ep.episodeNum} 集未检出画面字幕，正在使用离线语音识别兜底…`,
    );
    const wavPath = path.join(workDir, `ep_${ep.episodeNum}.wav`);
    const outPrefix = path.join(workDir, `ep_${ep.episodeNum}_asr`);
    const jsonPath = `${outPrefix}.json`;
    try {
      await runFfmpeg(
        ["-y", "-v", "error", "-i", ep.filePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavPath],
        signal,
      );
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(
          whisper.cliPath,
          ["-m", whisper.modelPath, "-l", "auto", "-oj", "-of", outPrefix, wavPath],
          { windowsHide: true },
        );
        const onAbort = () => { try { proc.kill("SIGKILL"); } catch { /* ignore */ } };
        signal?.addEventListener("abort", onAbort, { once: true });
        proc.on("error", (e) => { signal?.removeEventListener("abort", onAbort); reject(e); });
        proc.on("close", () => { signal?.removeEventListener("abort", onAbort); resolve(); });
      });
      if (fs.existsSync(jsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as {
          transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }>;
        };
        for (const seg of parsed.transcription ?? []) {
          const txt = (seg.text ?? "").trim();
          if (!txt || !hasCjkOrAlnum(txt)) continue;
          const s = Math.max(0, (seg.offsets?.from ?? 0) / 1000);
          const e = Math.min(ep.durationSec, (seg.offsets?.to ?? s * 1000 + 800) / 1000);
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
    } finally {
      try { fs.unlinkSync(wavPath); } catch { /* ignore */ }
      try { fs.unlinkSync(jsonPath); } catch { /* ignore */ }
    }
  }
  return lines;
}

/**
 * 提取全剧字幕时间轴：
 * 1) 默认使用内置 FFmpeg 2fps 裁切底部字幕带 + Windows 原生离线 OCR（零模型下载、极快、烧录字准）；
 * 2) 若原片无烧录字幕（生肉）且本机装有 Whisper 扩展包，自动走 Whisper 兜底；
 * 3) 若两者均无文本，返回 audio_only 由下游 20ms RMS 音频包络句子锚点驱动排片，永不阻断出片。
 */
export async function extractDramaSubtitles(options: {
  episodes: EpisodeItemDto[];
  fps?: number;
  skipOcr?: boolean;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<{ source: "win_ocr" | "whisper" | "audio_only"; lines: SubtitleLine[] }> {
  const { episodes, fps = 2, skipOcr = false, onProgress, signal } = options;
  if (skipOcr || episodes.length === 0) {
    return { source: "audio_only", lines: [] };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-subs-"));
  try {
    const ocrScript = resolveWinOcrScriptPath();
    if (ocrScript) {
      const frameEntries: Array<{ ep: number; sec: number; path: string }> = [];
      // Extract 2fps cropped subtitle strips in batches across episodes
      for (let i = 0; i < episodes.length; i++) {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        const ep = episodes[i];
        const epFrameDir = path.join(workDir, `ep_${ep.episodeNum}`);
        fs.mkdirSync(epFrameDir, { recursive: true });

        // Vertical short drama burned-in subtitle zone: y = 54%..90% of height (covers both Chinese & overseas English dramas)
        // Horizontal video fallback: y = 70%..96%
        const isVertical = ep.height >= ep.width;
        const cropY = Math.floor(ep.height * (isVertical ? 0.54 : 0.70));
        const cropH = Math.max(60, Math.floor(ep.height * (isVertical ? 0.36 : 0.26)));
        const cropW = ep.width;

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
        for (let fi = 0; fi < files.length; fi++) {
          frameEntries.push({
            ep: ep.episodeNum,
            sec: Math.round(((fi + 0.5) / fps) * 100) / 100,
            path: path.join(epFrameDir, files[fi]),
          });
        }
        onProgress?.(
          Math.round(((i + 1) / episodes.length) * 45),
          `已抽取字幕帧 ${i + 1}/${episodes.length} 集`,
        );
      }

      // Run Windows native OCR in chunks of 240 frames so progress updates smoothly
      const rawOcrItems: Array<{ ep: number; sec: number; text: string }> = [];
      const chunkSize = 240;
      let ocrAvailable = true;
      for (let offset = 0; offset < frameEntries.length; offset += chunkSize) {
        if (signal?.aborted) throw new Error("TASK_CANCELLED");
        const slice = frameEntries.slice(offset, offset + chunkSize);
        const res = await runPowerShellWinOcr(ocrScript, slice, workDir, signal);
        if (!res.available) {
          ocrAvailable = false;
          break;
        }
        rawOcrItems.push(...res.items);
        const done = Math.min(frameEntries.length, offset + slice.length);
        onProgress?.(
          45 + Math.round((done / Math.max(1, frameEntries.length)) * 50),
          `离线识别画面字幕 ${done}/${frameEntries.length} 帧`,
        );
      }

      if (ocrAvailable) {
        const merged = mergeFrameOcrItems(rawOcrItems, episodes, fps);
        if (merged.length >= Math.max(2, Math.floor(episodes.length * 0.5))) {
          onProgress?.(100, `已提取 ${merged.length} 句画面烧录字幕`);
          return { source: "win_ocr", lines: merged };
        }
      }
    }

    // Fallback to Whisper if bundled and video had no burned-in subtitles
    const whisperLines = await runWhisperFallback(episodes, workDir, onProgress, signal);
    if (whisperLines.length > 0) {
      onProgress?.(100, `已通过离线语音识别提取 ${whisperLines.length} 句台词`);
      return { source: "whisper", lines: whisperLines };
    }

    onProgress?.(100, "未检出烧录字幕，将使用人声能量句群卡点");
    return { source: "audio_only", lines: [] };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
