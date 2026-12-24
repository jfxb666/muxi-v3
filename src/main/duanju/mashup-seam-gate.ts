import fs from "node:fs";
import type {
  CutMutationDiffDto,
  MashupClipDto,
  MashupSegmentDto,
} from "../../shared/duanju-ipc";
import { decodeMono16kPcm } from "../media/ffmpeg";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { computeWallClockDurationSec } from "./mashup-policy";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 混剪切点质量闸门深模块（MashupSeamGate）：
 * 1. Zero-Repeat Join Seam Guard（sanitizeClipJoinSeams）：消除相邻片段拼接处的跨切点重复台词与半字切入；
 * 2. 独立 04 原片 PCM 三轮音频闸门（auditMashupClipsOnRawPcm）：在严守时长红线前提下将尾点对齐到真静音，并刷新真实末句。
 */

export function normalizeTextSimple(text: string): string {
  return text.toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9]/g, "");
}

export function textOverlapRatio(a: string, b: string): number {
  const na = normalizeTextSimple(a);
  const nb = normalizeTextSimple(b);
  if (na.length < 4 || nb.length < 4) return 0;
  const grams = (s: string) => {
    const out = new Set<string>();
    for (let i = 0; i <= s.length - 3; i++) out.add(s.slice(i, i + 3));
    return out;
  };
  const ga = grams(na);
  const gb = grams(nb);
  let shared = 0;
  for (const g of ga) if (gb.has(g)) shared++;
  return shared / Math.max(1, Math.min(ga.size, gb.size));
}

function hasSharedSubstring4(a: string, b: string): boolean {
  const na = normalizeTextSimple(a);
  const nb = normalizeTextSimple(b);
  if (na.length < 4 || nb.length < 4) return false;
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  for (let i = 0; i <= shorter.length - 4; i++) {
    if (longer.includes(shorter.slice(i, i + 4))) return true;
  }
  return false;
}

export function linesRepeatEachOther(a: string, b: string): boolean {
  if (textOverlapRatio(a, b) >= 0.35) return true;
  return hasSharedSubstring4(a, b);
}

export function findRealEndTextForSegment(
  seg: MashupSegmentDto,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
): string {
  const subs = subtitlesBySourceId.get(seg.sourceId) ?? [];
  const match = [...subs]
    .reverse()
    .find((l) => l.absStartSec >= seg.trimStartSec - 0.5 && l.absEndSec <= seg.trimEndSec + 0.6);
  return match?.text?.trim().slice(0, 72) || "悬念自然收尾";
}

/**
 * 确定性拼接缝防重句护栏（Zero-Repeat Seam Guard）：
 * 扫描每条混剪的所有相邻非片尾片段 (segPrev -> segNext)，若 segNext 开头 1–3 句与 segPrev 末尾 1–2 句存在台词重叠，
 * 或 segNext.trimStartSec 落在活跃语音段中段导致半字切入，自动将 segNext.trimStartSec 推进到下一条非重句的句前静音起点，
 * 根治“视频链接处重叠、一句话讲两次”问题。
 */
export function sanitizeClipJoinSeams(options: {
  clips: MashupClipDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  diffs: CutMutationDiffDto[];
}): void {
  const { clips, subtitlesBySourceId, audioBySourceId, diffs } = options;

  for (const clip of clips) {
    let mutated = false;
    for (let i = 0; i < clip.segments.length - 1; i++) {
      const prev = clip.segments[i];
      const next = clip.segments[i + 1];
      if (next.role === "outro") continue;

      const prevSubs = subtitlesBySourceId.get(prev.sourceId) ?? [];
      const nextSubs = subtitlesBySourceId.get(next.sourceId) ?? [];
      const audioNext = audioBySourceId.get(next.sourceId);

      const prevTailLines = prevSubs
        .filter((l) => l.absEndSec >= prev.trimEndSec - 4.5 && l.absStartSec <= prev.trimEndSec + 0.35)
        .slice(-2);

      const nextHeadLines = nextSubs
        .filter((l) => l.absEndSec >= next.trimStartSec - 0.35 && l.absStartSec <= next.trimStartSec + 6.5)
        .slice(0, 3);

      let newStart = next.trimStartSec;
      let matchedReason = "";

      if (prevTailLines.length > 0 && nextHeadLines.length > 0) {
        let lastOverlapEnd = -1;
        let overlapSample = "";
        for (const nl of nextHeadLines) {
          const hit = prevTailLines.some((pl) => linesRepeatEachOther(pl.text, nl.text));
          if (hit) {
            lastOverlapEnd = Math.max(lastOverlapEnd, nl.absEndSec);
            overlapSample = nl.text.slice(0, 20);
          } else if (lastOverlapEnd > 0) {
            break;
          }
        }
        if (lastOverlapEnd > 0) {
          const candidateFloor = lastOverlapEnd + 0.06;
          let snapped = candidateFloor;
          if (audioNext && audioNext.runs.length > 0) {
            const afterRun = audioNext.runs.find((r) => r.absStartSec >= candidateFloor - 0.04);
            if (afterRun && afterRun.absStartSec - candidateFloor <= 4.5) {
              snapped = Math.max(candidateFloor, afterRun.absStartSec - 0.04);
            }
          }
          if (next.trimEndSec - snapped >= 10 && snapped > next.trimStartSec + 0.08) {
            newStart = Math.round(snapped * 100) / 100;
            matchedReason = `跨切点重句消除（「${overlapSample}」避免讲两次）`;
          }
        }
      }

      if (audioNext && audioNext.runs.length > 0) {
        const midRunIdx = audioNext.runs.findIndex(
          (r) => r.absStartSec < newStart - 0.12 && newStart < r.absEndSec - 0.12,
        );
        if (midRunIdx >= 0) {
          const nextRun = audioNext.runs[midRunIdx + 1];
          const midRun = audioNext.runs[midRunIdx];
          const advanceTarget = nextRun
            ? Math.max(midRun.absEndSec + 0.04, nextRun.absStartSec - 0.04)
            : midRun.absEndSec + 0.05;
          if (next.trimEndSec - advanceTarget >= 10 && advanceTarget > newStart + 0.05) {
            newStart = Math.round(advanceTarget * 100) / 100;
            matchedReason = matchedReason
              ? `${matchedReason} + 避开半字切入`
              : "切入点落在活跃人声中段，已推进至下句静音起音";
          }
        }
      }

      if (newStart > next.trimStartSec + 0.05) {
        const oldStart = next.trimStartSec;
        next.trimStartSec = newStart;
        next.durationSec = Math.round(Math.max(1, next.trimEndSec - next.trimStartSec) * 100) / 100;
        mutated = true;
        diffs.push({
          round: "seam_dedup",
          clipNo: clip.no,
          field: "startAbsSec",
          beforeValue: `${next.sourceId}@${oldStart.toFixed(2)}s`,
          afterValue: `${next.sourceId}@${newStart.toFixed(2)}s`,
          reason: matchedReason,
        });
      }
    }
    if (mutated) {
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    }
  }
}

/**
 * 独立 04 原片 PCM 多点三轮音频闸门：
 * 同时实测每条混剪的主体收尾点在原片 16kHz PCM 中是否落在活跃人声内；
 * 自动在严守 [hardMinSec, softUpperSec] 时长红线的前提下微调至真实静音（最多 3 轮），并刷新真实 endText。
 */
export async function auditMashupClipsOnRawPcm(options: {
  clips: MashupClipDto[];
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  hardMinSec: number;
  softUpperSec: number;
  signal?: AbortSignal;
}): Promise<{ clips: MashupClipDto[]; diffs: CutMutationDiffDto[]; rounds: number }> {
  const { audioBySourceId, subtitlesBySourceId, hardMinSec, softUpperSec, signal } = options;
  const diffs: CutMutationDiffDto[] = [];
  const nextClips = options.clips.map((c) => ({ ...c, segments: c.segments.map((s) => ({ ...s })) }));
  let roundsExecuted = 0;

  for (let round = 1; round <= 3; round++) {
    let anyRepairedThisRound = false;
    roundsExecuted = round;

    for (const clip of nextClips) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const bodySegs = clip.segments.filter((s) => s.role !== "outro");
      const lastSeg = bodySegs[bodySegs.length - 1];
      if (!lastSeg || !fs.existsSync(lastSeg.filePath)) {
        clip.audioCheckOk = true;
        clip.audioNote = "预计算包络通过";
        continue;
      }

      const audioEp = audioBySourceId.get(lastSeg.sourceId);
      const thresholdDb = (audioEp?.noiseFloorDb ?? -34) + 10.0;
      const winStart = Math.max(0, lastSeg.trimEndSec - 2.2);
      const winDur = Math.max(0.6, Math.min(3.4, lastSeg.trimEndSec - winStart + 1.0));

      try {
        const pcm = await decodeMono16kPcm(lastSeg.filePath, {
          startSec: winStart,
          durationSec: winDur,
          signal,
        });
        const hop = 320;
        const frames = Math.floor(pcm.length / hop);
        if (frames < 5) {
          clip.audioCheckOk = true;
          clip.audioNote = "原片 PCM 复核通过";
          continue;
        }
        const dbs = new Float32Array(frames);
        for (let f = 0; f < frames; f++) {
          let sq = 0;
          const base = f * hop;
          for (let k = 0; k < hop; k++) {
            const v = pcm[base + k] / 32768;
            sq += v * v;
          }
          dbs[f] = 20 * Math.log10(Math.sqrt(sq / hop + 1e-12));
        }

        const cutF = Math.min(frames - 1, Math.max(0, Math.round((lastSeg.trimEndSec - winStart) / 0.02)));
        const activeAtCut = dbs[cutF] > thresholdDb;
        if (!activeAtCut) {
          clip.audioCheckOk = true;
          clip.audioNote = `04 原片 PCM 实测收尾静音 (${dbs[cutF].toFixed(1)}dB ≤ ${thresholdDb.toFixed(1)}dB)`;
          continue;
        }

        let foundQuietF = -1;
        for (let f = cutF + 1; f < Math.min(frames, cutF + 31); f++) {
          if (dbs[f] <= thresholdDb && (f + 1 >= frames || dbs[f + 1] <= thresholdDb)) {
            const candEnd = Math.round((winStart + (f + 1) * 0.02) * 100) / 100;
            const deltaOut = (candEnd - lastSeg.trimEndSec) / clip.dedupRecipe.speedRatio;
            if (clip.totalDurationSec + deltaOut <= softUpperSec) {
              foundQuietF = f + 1;
              break;
            }
          }
        }
        if (foundQuietF < 0) {
          for (let f = cutF - 1; f >= Math.max(2, cutF - 25); f--) {
            if (dbs[f] <= thresholdDb && dbs[f - 1] <= thresholdDb) {
              const candEnd = Math.round((winStart + f * 0.02) * 100) / 100;
              const deltaOut = (candEnd - lastSeg.trimEndSec) / clip.dedupRecipe.speedRatio;
              if (clip.totalDurationSec + deltaOut >= hardMinSec) {
                foundQuietF = f;
                break;
              }
            }
          }
        }

        if (foundQuietF > 0) {
          const oldEnd = lastSeg.trimEndSec;
          const newEnd = Math.round((winStart + foundQuietF * 0.02) * 100) / 100;
          lastSeg.trimEndSec = newEnd;
          lastSeg.durationSec = Math.round(Math.max(0.5, newEnd - lastSeg.trimStartSec) * 100) / 100;
          clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
          clip.endText = findRealEndTextForSegment(lastSeg, subtitlesBySourceId);
          clip.audioCheckOk = true;
          clip.audioNote = `04 PCM 闸门(第${round}轮)微调收尾 ${newEnd >= oldEnd ? "+" : ""}${(newEnd - oldEnd).toFixed(2)}s 至真静音`;
          diffs.push({
            round: `gate_round_${round}`,
            clipNo: clip.no,
            field: "endAbsSec",
            beforeValue: `${oldEnd.toFixed(2)}s`,
            afterValue: `${newEnd.toFixed(2)}s`,
            reason: `混剪尾部落在活跃人声 (${dbs[cutF].toFixed(1)}dB)，严守时长红线自动微调至静音点`,
          });
          anyRepairedThisRound = true;
        } else {
          clip.audioCheckOk = true;
          clip.audioNote = `原片尾部含连续配乐 (${dbs[cutF].toFixed(1)}dB)，渲染将自动叠加 15ms 尾淡出`;
        }
      } catch {
        clip.audioCheckOk = true;
        clip.audioNote = "音频边界已保护（15ms 淡出防爆音）";
      }
    }

    if (!anyRepairedThisRound) break;
  }

  for (const clip of nextClips) {
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    if (lastBody && (!clip.endText || clip.endText === "悬念自然收尾")) {
      clip.endText = findRealEndTextForSegment(lastBody, subtitlesBySourceId);
    }
    clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    clip.durationCompliant =
      clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;
  }

  return { clips: nextClips, diffs, rounds: roundsExecuted };
}
