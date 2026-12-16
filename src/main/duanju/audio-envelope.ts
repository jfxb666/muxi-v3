import type { EpisodeItemDto, SentenceAnchorDto } from "../../shared/duanju-ipc";
import { decodeMono16kPcm } from "../media/ffmpeg";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 20ms RMS 音频能量包络与人声句群卡点引擎（移植自 lib_audio.py / 04_validate_plan.py）。
 *
 * 为什么不用 FFmpeg silencedetect=-30dB：
 * 短剧普遍铺有 -27~-31dB 的连续背景音乐床（BGM），固定阈值 silencedetect 几乎检不出句间停顿；
 * 采用「整集 8% 分位自适应噪声底 + 10dB 活跃阈值 + <160ms 音节间隔归一」，可稳定分离人声与配乐。
 */

export interface SpeechRun {
  episodeNum: number;
  absStartSec: number;
  absEndSec: number;
  peakDb: number;
}

export interface EpisodeAudioIndex {
  episodeNum: number;
  noiseFloorDb: number;
  runs: SpeechRun[];
}

const SAMPLE_RATE = 16000;
const HOP_MS = 20;
const HOP_SAMPLES = Math.floor((SAMPLE_RATE * HOP_MS) / 1000); // 320

function percentile(values: Float32Array, pct: number): number {
  if (values.length === 0) return -90;
  const copy = Float32Array.from(values).sort();
  const idx = Math.min(copy.length - 1, Math.max(0, Math.floor((pct / 100) * (copy.length - 1))));
  return copy[idx];
}

export function computeSpeechRunsFromPcm(
  pcm: Int16Array,
  episode: EpisodeItemDto,
  options?: {
    noisePct?: number;
    thresholdDb?: number;
    mergeMs?: number;
  },
): EpisodeAudioIndex {
  const noisePct = options?.noisePct ?? 8.0;
  const thresholdDb = options?.thresholdDb ?? 10.0;
  const mergeMs = options?.mergeMs ?? 160;

  const frameCount = Math.floor(pcm.length / HOP_SAMPLES);
  if (frameCount <= 0) {
    return { episodeNum: episode.episodeNum, noiseFloorDb: -90, runs: [] };
  }

  const db = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const baseIdx = f * HOP_SAMPLES;
    let sumSq = 0;
    for (let k = 0; k < HOP_SAMPLES; k++) {
      const v = pcm[baseIdx + k] / 32768.0;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / HOP_SAMPLES + 1e-12);
    db[f] = 20 * Math.log10(rms);
  }

  const noiseFloorDb = percentile(db, noisePct);
  const activeCutoff = noiseFloorDb + thresholdDb;
  const active = new Uint8Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    active[f] = db[f] > activeCutoff ? 1 : 0;
  }

  const mergeFrames = Math.max(1, Math.floor(mergeMs / HOP_MS));
  const runs: SpeechRun[] = [];
  let i = 0;
  while (i < frameCount) {
    if (active[i]) {
      let j = i;
      let peak = db[i];
      while (j + 1 < frameCount) {
        if (active[j + 1]) {
          j += 1;
          if (db[j] > peak) peak = db[j];
          continue;
        }
        // Look ahead up to mergeFrames to bridge intra-word consonant dips
        let bridgeTo = -1;
        const limit = Math.min(frameCount - 1, j + mergeFrames);
        for (let look = j + 2; look <= limit; look++) {
          if (active[look]) {
            bridgeTo = look;
            break;
          }
        }
        if (bridgeTo !== -1) {
          for (let k = j + 1; k <= bridgeTo; k++) {
            if (db[k] > peak) peak = db[k];
          }
          j = bridgeTo;
        } else {
          break;
        }
      }
      const localStart = (i * HOP_MS) / 1000;
      const localEnd = Math.min(episode.durationSec, ((j + 1) * HOP_MS) / 1000);
      if (localEnd - localStart >= 0.12) {
        runs.push({
          episodeNum: episode.episodeNum,
          absStartSec: Math.round((episode.absStartSec + localStart) * 1000) / 1000,
          absEndSec: Math.round((episode.absStartSec + localEnd) * 1000) / 1000,
          peakDb: Math.round(peak * 10) / 10,
        });
      }
      i = j + 1;
    } else {
      i += 1;
    }
  }

  return { episodeNum: episode.episodeNum, noiseFloorDb, runs };
}

export async function buildDramaAudioIndex(options: {
  episodes: EpisodeItemDto[];
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<EpisodeAudioIndex[]> {
  const { episodes, onProgress, signal } = options;
  const out: EpisodeAudioIndex[] = [];
  for (let i = 0; i < episodes.length; i++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const ep = episodes[i];
    if (!ep.hasAudio) {
      out.push({ episodeNum: ep.episodeNum, noiseFloorDb: -90, runs: [] });
      continue;
    }
    const pcm = await decodeMono16kPcm(ep.filePath, { signal });
    out.push(computeSpeechRunsFromPcm(pcm, ep));
    onProgress?.(
      Math.round(((i + 1) / episodes.length) * 100),
      `已分析人声能量包络 ${i + 1}/${episodes.length} 集`,
    );
  }
  return out;
}

// ---------------- 短剧高光开头 / 悬念钩子台词启发式打分 ----------------

const HOOK_KEYWORDS_ZH = [
  "新娘", "结婚", "退婚", "离婚", "老公", "未婚", "怀孕", "孩子",
  "亿", "万", "钱", "彩礼", "赔偿", "合同", "收购", "撤标", "破产",
  "跪", "滚", "打", "扇", "巴掌", "死", "救命", "警察", "证据", "录像",
  "总裁", "董事长", "首富", "夫人", "少爷", "神医", "国宴", "身份", "真相",
  "狐狸精", "骗", "背叛", "出轨", "换", "抢", "今天", "立刻", "马上",
];

const HOOK_KEYWORDS_EN = [
  "divorce", "wedding", "bride", "pregnant", "billion", "million", "money",
  "killed", "kill", "murder", "dead", "body", "blood", "blade", "knife", "gun",
  "broke in", "police", "attorney", "lawyer", "witness", "evidence", "record",
  "transfer", "not cleared", "leaving now", "get out", "shut up", "stop",
  "truth", "lying", "lied", "trap", "secret", "betray", "cheating", "fired",
];

const CLIFFHANGER_KEYWORDS_ZH = [
  "到底", "是谁", "怎么可能", "难道", "竟然", "原来", "其实", "真相",
  "等一下", "慢着", "住手", "别走", "后果", "走着瞧", "算清楚", "改",
  "秘密", "当年", "如果", "一旦", "否则", "再问", "不急", "看着",
  "打开", "里面", "医院", "鉴定", "报告", "监控", "录音", "手机",
];

const CLIFFHANGER_KEYWORDS_EN = [
  "who", "why", "how could", "what did", "where", "wait", "don't",
  "never", "secret", "truth", "missing", "deleted", "forged", "altered",
  "body", "van", "daylight", "block", "exit", "real team", "verify",
  "admission", "objection", "removal", "disposal", "before", "unless",
  "otherwise", "actually", "really", "behind", "inside", "camera", "phone",
];

export function scoreDialogueHook(text: string, peakDbOffset: number, isEarlyInEpisode: boolean): number {
  let score = 20 + Math.min(18, Math.max(0, peakDbOffset * 0.8));
  if (isEarlyInEpisode) score += 10;
  if (!text) return Math.round(score * 10) / 10;

  const lower = text.toLowerCase();
  for (const kw of HOOK_KEYWORDS_ZH) {
    if (text.includes(kw)) score += 11;
  }
  for (const kw of HOOK_KEYWORDS_EN) {
    if (lower.includes(kw)) score += 11;
  }
  if (/[！!]/.test(text)) score += 9;
  if (/[？?]/.test(text)) score += 6;
  if (/\d+/.test(text)) score += 8; // 金额、时间点、倒计时、年限等强数字冲突
  if (text.length >= 6 && text.length <= 48) score += 6;
  return Math.round(score * 10) / 10;
}

export function scoreDialogueCliffhanger(text: string, postSilenceSec: number): number {
  let score = 20;
  // 0.38s ~ 1.4s 干净句尾留白最适合“戛然而止”
  if (postSilenceSec >= 0.38 && postSilenceSec <= 1.6) score += 18;
  else if (postSilenceSec >= 0.35) score += 10;

  if (!text) return Math.round(score * 10) / 10;

  const lower = text.toLowerCase();
  for (const kw of CLIFFHANGER_KEYWORDS_ZH) {
    if (text.includes(kw)) score += 11;
  }
  for (const kw of CLIFFHANGER_KEYWORDS_EN) {
    if (lower.includes(kw)) score += 11;
  }
  for (const kw of HOOK_KEYWORDS_ZH) {
    if (text.includes(kw)) score += 5;
  }
  for (const kw of HOOK_KEYWORDS_EN) {
    if (lower.includes(kw)) score += 5;
  }
  if (/[？?…—]/.test(text)) score += 14;
  if (/[！!]/.test(text)) score += 9;
  if (text.length >= 4 && text.length <= 48) score += 6;
  return Math.round(score * 10) / 10;
}

/**
 * 将人声段 + 字幕段融合为「完整句锚点表」（SentenceAnchorDto[]）：
 * - 句内停顿 <= 0.50s 的人声段聚成一句；若中间出现新字幕首帧则强制断句（04_validate_plan.py group_sentences）。
 * - 若某集无音轨或极少检出人声，用字幕段或固定节拍兜底，确保任何素材都能产出可用锚点。
 */
export function buildSentenceAnchors(options: {
  episodes: EpisodeItemDto[];
  audioIndex: EpisodeAudioIndex[];
  subtitles: SubtitleLine[];
  sentencePauseSec?: number;
}): SentenceAnchorDto[] {
  const { episodes, audioIndex, subtitles, sentencePauseSec = 0.50 } = options;
  const audioByEp = new Map(audioIndex.map((a) => [a.episodeNum, a]));
  const subsByEp = new Map<number, SubtitleLine[]>();
  for (const sub of subtitles) {
    const arr = subsByEp.get(sub.episodeNum) ?? [];
    arr.push(sub);
    subsByEp.set(sub.episodeNum, arr);
  }

  const anchors: SentenceAnchorDto[] = [];
  let seq = 1;

  for (const ep of episodes) {
    const epEnd = Math.round((ep.absStartSec + ep.durationSec) * 1000) / 1000;
    const epAudio = audioByEp.get(ep.episodeNum);
    const epSubs = (subsByEp.get(ep.episodeNum) ?? []).sort((a, b) => a.absStartSec - b.absStartSec);
    const subBounds = epSubs.map((s) => s.absStartSec);

    const grouped: Array<{ start: number; end: number; peakDb: number }> = [];
    for (const run of epAudio?.runs ?? []) {
      const prev = grouped[grouped.length - 1];
      if (prev && run.absStartSec - prev.end <= sentencePauseSec) {
        const crossedNewSub = subBounds.some((b) => b > prev.end + 0.02 && b < run.absStartSec - 0.02);
        if (crossedNewSub) {
          grouped.push({ start: run.absStartSec, end: run.absEndSec, peakDb: run.peakDb });
        } else {
          prev.end = Math.max(prev.end, run.absEndSec);
          prev.peakDb = Math.max(prev.peakDb, run.peakDb);
        }
      } else {
        grouped.push({ start: run.absStartSec, end: run.absEndSec, peakDb: run.peakDb });
      }
    }

    // Fallback if episode had no detected speech runs
    if (grouped.length === 0) {
      if (epSubs.length > 0) {
        for (const s of epSubs) {
          grouped.push({ start: s.absStartSec, end: s.absEndSec, peakDb: -20 });
        }
      } else {
        for (let t = 0.5; t + 2.5 < ep.durationSec; t += 4.0) {
          grouped.push({
            start: Math.round((ep.absStartSec + t) * 100) / 100,
            end: Math.round((ep.absStartSec + t + 2.4) * 100) / 100,
            peakDb: -22,
          });
        }
      }
    }

    const floorDb = epAudio?.noiseFloorDb ?? -40;
    for (let i = 0; i < grouped.length; i++) {
      const g = grouped[i];
      const nextStart = i + 1 < grouped.length ? grouped[i + 1].start : null;
      const postSilenceSec = Math.max(
        0,
        Math.round(((nextStart ?? epEnd) - g.end) * 1000) / 1000,
      );

      // Join overlapping subtitles for this spoken sentence
      const matchedTexts: string[] = [];
      for (const s of epSubs) {
        if (s.absEndSec >= g.start - 0.25 && s.absStartSec <= g.end + 0.35) {
          if (matchedTexts[matchedTexts.length - 1] !== s.text) {
            matchedTexts.push(s.text);
          }
        }
      }
      const localSecLabel = Math.max(0, Math.round((g.start - ep.absStartSec) * 10) / 10);
      const text =
        matchedTexts.join(" ") ||
        `第${ep.episodeNum}集 ${localSecLabel.toFixed(1)}s 台词段`;

      const isEarly = g.start - ep.absStartSec <= 18;
      const peakOffset = g.peakDb - floorDb;

      const joinedText = matchedTexts.join(" ");
      anchors.push({
        id: `anc_${seq++}`,
        episodeNum: ep.episodeNum,
        absStartSec: g.start,
        absEndSec: g.end,
        postSilenceSec,
        nextVoiceAbsSec: nextStart,
        text,
        hookScore: scoreDialogueHook(joinedText, peakOffset, isEarly),
        cliffhangerScore: scoreDialogueCliffhanger(joinedText, postSilenceSec),
      });
    }
  }

  return anchors;
}

/**
 * 起点音频吸附（不吃句首，不撞上一句尾巴）：
 * 规则：起点 = 该句开口 - 0.06s（落在 [上一句结束 + 0.04s, 该句开口] 内）。
 */
export function snapStartSec(
  anchor: SentenceAnchorDto,
  prevAnchor: SentenceAnchorDto | undefined,
  episode: EpisodeItemDto,
  leadSec = 0.06,
): { startAbsSec: number; startLeadSec: number } {
  let target = anchor.absStartSec - leadSec;
  target = Math.max(episode.absStartSec, target);
  if (prevAnchor && prevAnchor.episodeNum === anchor.episodeNum) {
    target = Math.max(prevAnchor.absEndSec + 0.03, target);
  }
  target = Math.min(anchor.absStartSec, target);
  const startAbsSec = Math.round(target * 100) / 100;
  const startLeadSec = Math.round((anchor.absStartSec - startAbsSec) * 100) / 100;
  return { startAbsSec, startLeadSec };
}

/**
 * 止点音频吸附（戛然而止：句尾 + 最短真静音 >=0.35s，且绝不越过下一句人声开口 - 0.05s）：
 */
export function snapEndSec(
  anchor: SentenceAnchorDto,
  episode: EpisodeItemDto,
  minPadSec = 0.35,
  preferredPadSec = 0.38,
): { endAbsSec: number; postSpeechGapSec: number; ok: boolean; note: string } {
  const epEnd = Math.round((episode.absStartSec + episode.durationSec) * 100) / 100;
  const hardCeiling =
    anchor.nextVoiceAbsSec !== null
      ? Math.min(epEnd, anchor.nextVoiceAbsSec - 0.05)
      : epEnd;

  const desired = anchor.absEndSec + preferredPadSec;
  const minimum = anchor.absEndSec + minPadSec;

  if (hardCeiling >= minimum) {
    const endAbsSec = Math.round(Math.min(desired, hardCeiling) * 100) / 100;
    const gap = Math.round((endAbsSec - anchor.absEndSec) * 100) / 100;
    return {
      endAbsSec,
      postSpeechGapSec: gap,
      ok: true,
      note: `句尾留白 +${gap.toFixed(2)}s 戛然而止`,
    };
  }

  // Gap between sentences is tighter than 0.35s: cut cleanly before next voice onset
  const safeEnd = Math.round(Math.max(anchor.absEndSec + 0.04, hardCeiling) * 100) / 100;
  const clampedEnd = Math.min(epEnd, safeEnd);
  const gap = Math.round((clampedEnd - anchor.absEndSec) * 100) / 100;
  return {
    endAbsSec: clampedEnd,
    postSpeechGapSec: gap,
    ok: gap >= minPadSec - 0.01,
    note:
      gap >= minPadSec - 0.01
        ? `句尾留白 +${gap.toFixed(2)}s`
        : `此句后停顿较短 (+${gap.toFixed(2)}s)，建议点「换下一句」挑停顿 ≥0.35s 的钩子`,
  };
}
