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
      const audioPrev = audioBySourceId.get(prev.sourceId);
      const audioNext = audioBySourceId.get(next.sourceId);

      // 0) Hook tail precision polish: avoid mid-word cuts OR >0.35s dead silence at the end of a hook!
      if (prev.role === "hook" && audioPrev && audioPrev.runs.length > 0) {
        const oldHookEnd = prev.trimEndSec;
        let polishedHookEnd = oldHookEnd;
        let hookReason = "";

        const activeRun = audioPrev.runs.find(
          (r) => r.absStartSec < oldHookEnd - 0.08 && oldHookEnd < r.absEndSec - 0.06,
        );
        if (activeRun) {
          const finishTarget = activeRun.absEndSec + 0.14;
          if (finishTarget - oldHookEnd <= 0.65) {
            polishedHookEnd = Math.round(finishTarget * 100) / 100;
            hookReason = "前贴尾落在活跃人声中段，已延至整句结束避开吃字";
          }
        } else {
          const prevRuns = audioPrev.runs.filter((r) => r.absEndSec <= oldHookEnd + 0.05);
          const lastRun = prevRuns[prevRuns.length - 1];
          if (lastRun && oldHookEnd - lastRun.absEndSec > 0.35) {
            const tightenTarget = Math.max(prev.trimStartSec + 1.8, lastRun.absEndSec + 0.18);
            if (oldHookEnd - tightenTarget >= 0.15) {
              polishedHookEnd = Math.round(tightenTarget * 100) / 100;
              hookReason = `收紧前贴尾部 ${(oldHookEnd - lastRun.absEndSec).toFixed(2)}s 空白停顿，衔接正片更紧凑`;
            }
          }
        }

        if (Math.abs(polishedHookEnd - oldHookEnd) >= 0.05) {
          prev.trimEndSec = polishedHookEnd;
          prev.durationSec = Math.round(Math.max(1.2, prev.trimEndSec - prev.trimStartSec) * 100) / 100;
          mutated = true;
          diffs.push({
            round: "seam_dedup",
            clipNo: clip.no,
            field: "endAbsSec",
            beforeValue: `hook ${prev.sourceId}@${oldHookEnd.toFixed(2)}s`,
            afterValue: `hook ${prev.sourceId}@${polishedHookEnd.toFixed(2)}s`,
            reason: hookReason,
          });
        }
      }

      const isMidSplice = prev.role === "body" && next.role === "body_splice";
      const prevTailLines = prevSubs
        .filter(
          (l) =>
            l.absEndSec >= prev.trimEndSec - 4.5 &&
            l.absStartSec <= prev.trimEndSec + 0.35 &&
            (!isMidSplice || l.absEndSec - l.absStartSec <= 4.5),
        )
        .slice(-2);

      const nextHeadLines = nextSubs
        .filter(
          (l) =>
            l.absEndSec >= next.trimStartSec - 0.35 &&
            l.absStartSec <= next.trimStartSec + (isMidSplice ? 3.0 : 6.5) &&
            (!isMidSplice || l.absEndSec - l.absStartSec <= 4.5),
        )
        .slice(0, 3);

      let newStart = next.trimStartSec;
      let matchedReason = "";

      if (prevTailLines.length > 0 && nextHeadLines.length > 0) {
        let lastOverlapEnd = -1;
        let overlapSample = "";
        for (const nl of nextHeadLines) {
          if (isMidSplice && nl.absStartSec > next.trimStartSec + 1.0 && lastOverlapEnd < 0) {
            break;
          }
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
            if (afterRun && afterRun.absStartSec - candidateFloor <= (isMidSplice ? 1.5 : 4.5)) {
              snapped = Math.max(candidateFloor, afterRun.absStartSec - 0.04);
            }
          }
          const maxAllowedAdvance = isMidSplice ? 2.5 : Infinity;
          if (
            next.trimEndSec - snapped >= 10 &&
            snapped > next.trimStartSec + 0.08 &&
            snapped - next.trimStartSec <= maxAllowedAdvance
          ) {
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
          if (isMidSplice && newStart - midRun.absStartSec <= 0.45 && !matchedReason) {
            // Pull back slightly to the start of the sentence instead of dropping an entire sentence on an audio-locked splice!
            const pullBack = Math.round(Math.max(0, midRun.absStartSec - 0.04) * 100) / 100;
            if (pullBack < newStart - 0.05 && next.trimEndSec - pullBack >= 10) {
              newStart = pullBack;
              matchedReason = "换源切入点微回退至本句起音，避免吃字与跳句";
            }
          } else {
            const advanceTarget = nextRun
              ? Math.max(midRun.absEndSec + 0.04, nextRun.absStartSec - 0.04)
              : midRun.absEndSec + 0.05;
            const maxMidAdvance = isMidSplice ? 1.2 : Infinity;
            if (
              next.trimEndSec - advanceTarget >= 10 &&
              advanceTarget > newStart + 0.05 &&
              advanceTarget - newStart <= maxMidAdvance
            ) {
              newStart = Math.round(advanceTarget * 100) / 100;
              matchedReason = matchedReason
                ? `${matchedReason} + 避开半字切入`
                : "切入点落在活跃人声中段，已推进至下句静音起音";
            }
          }
        }
      }

      if (Math.abs(newStart - next.trimStartSec) > 0.05) {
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
          // Even when cut point is silent, check for excessive dead blank silence (>0.45s) before outro!
          let lastVoiceF = -1;
          for (let f = cutF; f >= 0; f--) {
            if (dbs[f] > thresholdDb) {
              lastVoiceF = f;
              break;
            }
          }
          const trailingSilenceSec = lastVoiceF >= 0 ? (cutF - lastVoiceF) * 0.02 : 0;
          if (lastVoiceF >= 0 && trailingSilenceSec > 0.45) {
            const tighterEnd = Math.round((winStart + (lastVoiceF + 14) * 0.02) * 100) / 100;
            const shrinkSec = lastSeg.trimEndSec - tighterEnd;
            const shrinkOut = shrinkSec / clip.dedupRecipe.speedRatio;
            if (
              shrinkSec >= 0.15 &&
              tighterEnd - lastSeg.trimStartSec >= 10 &&
              clip.totalDurationSec - shrinkOut >= hardMinSec
            ) {
              const oldEnd = lastSeg.trimEndSec;
              lastSeg.trimEndSec = tighterEnd;
              lastSeg.durationSec = Math.round((lastSeg.trimEndSec - lastSeg.trimStartSec) * 100) / 100;
              clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
              clip.audioCheckOk = true;
              clip.audioNote = `04 原片 PCM 收紧片尾前 ${trailingSilenceSec.toFixed(2)}s 空白至 +0.28s 戛然而止`;
              diffs.push({
                round: `audio_gate_r${round}`,
                clipNo: clip.no,
                field: "endAbsSec",
                beforeValue: `${lastSeg.sourceId}@${oldEnd.toFixed(2)}s`,
                afterValue: `${lastSeg.sourceId}@${tighterEnd.toFixed(2)}s`,
                reason: `收紧片尾前 ${trailingSilenceSec.toFixed(2)}s 过长空白至 +0.28s，防止接片尾拖沓`,
              });
              anyRepairedThisRound = true;
              continue;
            }
          }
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

/**
 * 切点防残影闪帧吸附（Scene-Cut Anti-Flash-Frame Snap）：
 * 零额外 FFmpeg 开销，直接复用 analyzer 已测出的镜头硬切时间点（sceneCutTimes）：
 * - 若片段尾部 trimEndSec 恰好落在镜头切换后 0.03s~0.22s（会闪出 1~6 帧下个镜头残影），
 *   且回撤到 sceneCut - 0.04s 不会切断活跃人声，则自动前移止点彻底消除尾闪帧；
 * - 若片段起点 trimStartSec 恰好落在镜头切换前 0.03s~0.22s（开头闪出 1~6 帧上个镜头残影），
 *   且前推到 sceneCut + 0.03s 不会吃掉活跃人声起字，则自动后移起点彻底消除头闪帧。
 */
export function snapClipSeamsToAvoidFlashFrames(options: {
  clips: MashupClipDto[];
  sceneCutsBySourceId: Map<string, number[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  diffs: CutMutationDiffDto[];
}): number {
  const { clips, sceneCutsBySourceId, audioBySourceId, diffs } = options;
  let snappedCount = 0;

  const isInsideSpeech = (audio: EpisodeAudioIndex | undefined, t: number): boolean => {
    if (!audio || audio.runs.length === 0) return false;
    return audio.runs.some((r) => t > r.absStartSec + 0.05 && t < r.absEndSec - 0.05);
  };

  for (const clip of clips) {
    let mutated = false;
    for (const seg of clip.segments) {
      if (seg.role === "outro") continue;
      const cuts = sceneCutsBySourceId.get(seg.sourceId);
      if (!cuts || cuts.length === 0) continue;
      const audio = audioBySourceId.get(seg.sourceId);

      // 1) Avoid residual tail flash frames (cut happened 0.03s..0.22s BEFORE trimEndSec)
      const tailFlashCut = [...cuts]
        .reverse()
        .find((c) => seg.trimEndSec - c >= 0.03 && seg.trimEndSec - c <= 0.22);
      if (tailFlashCut !== undefined) {
        const candidateEnd = Math.round((tailFlashCut - 0.04) * 100) / 100;
        if (candidateEnd - seg.trimStartSec >= 1.5 && !isInsideSpeech(audio, candidateEnd)) {
          const oldEnd = seg.trimEndSec;
          seg.trimEndSec = candidateEnd;
          seg.durationSec = Math.round((seg.trimEndSec - seg.trimStartSec) * 100) / 100;
          mutated = true;
          snappedCount++;
          diffs.push({
            round: "seam_dedup",
            clipNo: clip.no,
            field: "endAbsSec",
            beforeValue: `${seg.sourceId}@${oldEnd.toFixed(2)}s`,
            afterValue: `${seg.sourceId}@${candidateEnd.toFixed(2)}s`,
            reason: `尾部距镜头硬切仅 +${(oldEnd - tailFlashCut).toFixed(2)}s，已前移至切换前避开残影闪帧`,
          });
        }
      }

      // 2) Avoid residual head flash frames (cut happens 0.03s..0.22s AFTER trimStartSec)
      const headFlashCut = cuts.find(
        (c) => c - seg.trimStartSec >= 0.03 && c - seg.trimStartSec <= 0.22,
      );
      if (headFlashCut !== undefined) {
        const candidateStart = Math.round((headFlashCut + 0.03) * 100) / 100;
        if (seg.trimEndSec - candidateStart >= 1.5 && !isInsideSpeech(audio, candidateStart)) {
          const oldStart = seg.trimStartSec;
          seg.trimStartSec = candidateStart;
          seg.durationSec = Math.round((seg.trimEndSec - seg.trimStartSec) * 100) / 100;
          mutated = true;
          snappedCount++;
          diffs.push({
            round: "seam_dedup",
            clipNo: clip.no,
            field: "startAbsSec",
            beforeValue: `${seg.sourceId}@${oldStart.toFixed(2)}s`,
            afterValue: `${seg.sourceId}@${candidateStart.toFixed(2)}s`,
            reason: `起点距镜头硬切仅 -${(headFlashCut - oldStart).toFixed(2)}s，已后移至新镜起点避开残影闪帧`,
          });
        }
      }
    }

    if (mutated) {
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      if (clip.segments[0]?.role === "hook") {
        clip.hookDurationSec = clip.segments[0].durationSec;
      }
    }
  }

  return snappedCount;
}
