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

// 换源只对上段已播完的短对白去重。切出后才开口的下句仍须由接力源播放。
export function isPlayedSpliceLine(line: SubtitleLine, cutOutSec: number): boolean {
  return line.absEndSec <= cutOutSec && line.absEndSec - line.absStartSec <= 4.5;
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

function hasSharedSubstring(a: string, b: string, minLen: number): boolean {
  const na = normalizeTextSimple(a);
  const nb = normalizeTextSimple(b);
  if (na.length < minLen || nb.length < minLen) return false;
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  for (let i = 0; i <= shorter.length - minLen; i++) {
    if (longer.includes(shorter.slice(i, i + minLen))) return true;
  }
  return false;
}

export function linesRepeatEachOther(a: string, b: string): boolean {
  if (textOverlapRatio(a, b) >= 0.35) return true;
  return hasSharedSubstring(a, b, 4);
}

/** Strict repeat check for hook→body (non-midSplice): higher threshold to avoid eating body opening line.
 * 0.45 overlap or ≥6-char shared substring — 4-char proper nouns like "沈氏集团" must NOT be treated as repeat. */
export function hookBodyLinesRepeat(a: string, b: string): boolean {
  if (textOverlapRatio(a, b) >= 0.45) return true;
  return hasSharedSubstring(a, b, 6);
}

export function isSameSourceAtomicHookBodySeam(
  prev: MashupSegmentDto,
  next: MashupSegmentDto,
): boolean {
  return prev.role === "hook" && next.role === "body" &&
    prev.sourceId === next.sourceId &&
    Math.abs(prev.trimEndSec - next.trimStartSec) <= 0.25;
}

/** Repair both sides of a same-source hook/body seam as one indivisible boundary. */
export function repairSameSourceAtomicSeam(options: {
  prev: MashupSegmentDto;
  next: MashupSegmentDto;
  audio?: EpisodeAudioIndex;
}): { boundarySec: number; changed: boolean; inSpeech: boolean; reason: string } {
  const { prev, next, audio } = options;
  const sharedBoundary = prev.trimEndSec;
  const activeRun = audio?.runs.find(
    (r) => r.absStartSec < sharedBoundary - 0.05 && sharedBoundary < r.absEndSec - 0.04,
  );
  let boundarySec = sharedBoundary;
  let reason = "同源原子边界处于静音，保持两端完全相等";
  if (activeRun) {
    const nextRun = audio?.runs.find((r) => r.absStartSec >= activeRun.absEndSec + 0.05);
    boundarySec = Math.min(
      activeRun.absEndSec + 0.14,
      nextRun ? nextRun.absStartSec - 0.04 : Infinity,
    );
    reason = "同源原子边界落在活跃人声中，已同步移至本句后的静音点";
  } else if (audio) {
    const previousRuns = audio.runs.filter((r) => r.absEndSec <= sharedBoundary + 0.05);
    const lastRun = previousRuns[previousRuns.length - 1];
    if (lastRun && sharedBoundary - lastRun.absEndSec > 0.60) {
      boundarySec = Math.max(prev.trimStartSec + 1.8, lastRun.absEndSec + 0.28);
      reason = "同源原子边界尾部空白过长，已同步收紧";
    }
  }
  boundarySec = Math.round(Math.min(next.trimEndSec - 0.4, boundarySec) * 100) / 100;
  const changed = Math.abs(boundarySec - prev.trimEndSec) >= 0.05 ||
    Math.abs(boundarySec - next.trimStartSec) >= 0.05;
  prev.trimEndSec = boundarySec;
  prev.durationSec = Math.round(Math.max(0.5, boundarySec - prev.trimStartSec) * 100) / 100;
  next.trimStartSec = boundarySec;
  next.durationSec = Math.round(Math.max(0.5, next.trimEndSec - boundarySec) * 100) / 100;
  return { boundarySec, changed, inSpeech: Boolean(activeRun), reason };
}

/** 前贴与正片换源时，字幕是换句上限，音频决定上句可留的余量。 */
export function snapHookSentenceEnd(
  lineEnd: number,
  nextLineStart: number | undefined,
  audio: EpisodeAudioIndex | undefined,
): number {
  const ceiling = nextLineStart ?? Infinity;
  const desired = Math.min(lineEnd + 0.14, ceiling);
  const runs = audio?.runs ?? [];
  const nextIndex = runs.findIndex((r) => r.absStartSec >= lineEnd - 0.04);
  const last = runs[nextIndex < 0 ? runs.length - 1 : nextIndex - 1];
  const next = runs[nextIndex];
  const limit = Math.min(ceiling, next ? next.absStartSec - 0.04 : Infinity);
  if (last && Math.abs(last.absEndSec - lineEnd) <= 0.35 && last.absEndSec + 0.15 <= limit) {
    return Math.round(Math.min(limit, last.absEndSec + 0.18) * 100) / 100;
  }
  return Math.round(Math.min(desired, limit) * 100) / 100;
}

/** 只在跨源时独立修剪前贴。上一句与下一句之间必须同时容得下收声余量与起音保护。 */
export function resolveCrossSourceHookEnd(
  start: number,
  end: number,
  subs: SubtitleLine[],
  audio?: EpisodeAudioIndex,
): number | null {
  const runs = audio?.runs ?? [];
  const index = runs.findIndex((r) => r.absEndSec > end);
  const current = runs[index];
  const active = current && current.absStartSec < end;
  const lastIndex = index < 0 ? runs.length - 1 : index - 1;
  const last = runs[lastIndex];
  const maxShift = 0.65;
  const pad = 0.18;
  const withinWindow = (cut: number) => cut >= start + 1.8 && Math.abs(cut - end) <= maxShift + 0.001;
  const gapAfter = (i: number): number | null => {
    const run = runs[i];
    if (!run || run.absEndSec <= start) return null;
    const following = runs[i + 1];
    const nextLine = subs.find((l) => l.absStartSec >= run.absEndSec - 0.04);
    const limit = Math.min(
      following ? following.absStartSec - 0.04 : Infinity,
      nextLine?.absStartSec ?? Infinity,
    );
    const cut = Math.round(Math.min(run.absEndSec + pad, limit) * 100) / 100;
    if (cut < run.absEndSec + 0.15 - 0.001 || cut < start + 1.8 || (active && !withinWindow(cut))) return null;
    // 不把同一句中间的短停顿当作收尾。
    if (subs.some((l) => l.absStartSec < cut && l.absEndSec > cut + 0.3 &&
        l.absEndSec - l.absStartSec <= 4.8)) return null;
    return cut;
  };

  if (!active) {
    // 收紧过长空白最多只看最后一段，不能跨过整段对白去找更早的空隙。
    if (last && end - last.absEndSec > 0.35) {
      const tightened = gapAfter(lastIndex);
      if (tightened !== null && !subs.some((l) => l.absStartSec >= tightened &&
          l.absEndSec <= end && l.absEndSec - l.absStartSec <= 4.8)) return tightened;
    }
    const oncoming = subs.find((l) => l.absStartSec >= end - 0.15 && l.absStartSec < end &&
      l.absEndSec > end + 0.18 && l.absEndSec - l.absStartSec <= 4.8);
    const limit = Math.min(oncoming?.absStartSec ?? end, current ? current.absStartSec - 0.04 : end);
    if (last && limit < last.absEndSec + 0.15 - 0.001) return gapAfter(lastIndex);
    if (limit >= end - 0.001) return end;
    return withinWindow(limit) && (!last || limit >= last.absEndSec + 0.15 - 0.001)
      ? Math.round(limit * 100) / 100 : null;
  }

  // 已越过明确的下句起音时，不为补齐半个字而吞入一整句新对白。
  if (!subs.some((l) => l.absStartSec >= current.absStartSec - 0.12 &&
      l.absStartSec <= end && end - l.absStartSec <= 0.25)) {
    const finish = gapAfter(index);
    if (finish !== null) return finish;
  }
  for (let i = lastIndex; i >= 0 && end - runs[i].absEndSec <= maxShift + pad; i--) {
    const cut = gapAfter(i);
    if (cut !== null) return cut;
  }
  return null;
}

/** 同一句内可以有多段人声。推进至下一段前核对字幕，也检查旧计划已经落在换气处的入口。 */
export function resolveCrossSourceBodyStart(
  start: number,
  subs: SubtitleLine[],
  audio?: EpisodeAudioIndex,
): number | null {
  if (!audio?.runs.length || !subs.length) return start;
  const runs = audio.runs;
  const index = runs.findIndex((r) => r.absEndSec > start);
  if (index < 0) return start;
  const run = runs[index];
  const active = run.absStartSec < start - 0.12 && start < run.absEndSec - 0.12;
  // 短距离回拉仍交给接缝去重逻辑，不能跳过本可从头保留的首句。
  if (active && start - run.absStartSec <= 0.75) return start;
  const next = runs[index + 1];
  const proposed = active
    ? (next ? Math.max(run.absEndSec + 0.04, next.absStartSec - 0.04) : run.absEndSec + 0.05)
    : start;
  // 连续背景声可能把多句并入同一段。若推进会整句跳过下一条新对白，换候选。
  if (active && subs.some((l) => l.absStartSec > start + 0.15 && l.absEndSec <= proposed &&
      l.absEndSec - l.absStartSec <= 4.8)) return null;
  const preceding = active ? run : runs[index - 1];
  const split = subs.find((l) =>
    l.absStartSec < proposed - 0.15 && l.absEndSec > proposed + 0.06 &&
    l.absEndSec - l.absStartSec <= 4.8 && (active || (
      preceding && preceding.absEndSec > l.absStartSec + 0.1 &&
      run.absStartSec >= start && run.absStartSec < l.absEndSec
    )));
  if (!split) return start;

  for (const line of subs) {
    if (line.absStartSec < split.absEndSec - 0.04 || line.absEndSec - line.absStartSec > 4.8) continue;
    const candidate = Math.round((line.absStartSec - 0.04) * 100) / 100;
    if (candidate <= start || candidate - start > 5.5) return null;
    return runs.some((r) => r.absStartSec < candidate && candidate < r.absEndSec + 0.04)
      ? null : candidate;
  }
  return null;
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
}): Set<MashupClipDto> {
  const { clips, subtitlesBySourceId, audioBySourceId, diffs } = options;
  const rejected = new Set<MashupClipDto>();

  for (const clip of clips) {
    if (clip.locked) continue;
    let mutated = false;
    // 0) Hook head precision polish: never open a hook in the middle of a spoken word/sentence!
    const firstSeg = clip.segments[0];
    if (firstSeg && firstSeg.role === "hook") {
      const audioHook = audioBySourceId.get(firstSeg.sourceId);
      if (audioHook && audioHook.runs.length > 0) {
        const oldHeadStart = firstSeg.trimStartSec;
        let polishedHeadStart = oldHeadStart;
        let headReason = "";
        const headRun = audioHook.runs.find(
          (r) => r.absStartSec < oldHeadStart - 0.1 && oldHeadStart < r.absEndSec - 0.1,
        );
        if (headRun) {
          const pullBack = Math.round(Math.max(0, headRun.absStartSec - 0.04) * 100) / 100;
          if (oldHeadStart - pullBack <= 1.5 && firstSeg.trimEndSec - pullBack >= 1.8) {
            polishedHeadStart = pullBack;
            headReason = "前贴开口落在活跃人声中段，已回退至本句起音避开半字切入";
          } else {
            const nextStart = Math.round((headRun.absEndSec + 0.05) * 100) / 100;
            if (firstSeg.trimEndSec - nextStart >= 1.8) {
              polishedHeadStart = nextStart;
              headReason = "前贴开口落在句尾残音，已推进至下一句起音";
            }
          }
        }
        if (Math.abs(polishedHeadStart - oldHeadStart) >= 0.05) {
          firstSeg.trimStartSec = polishedHeadStart;
          firstSeg.durationSec = Math.round(
            Math.max(1.2, firstSeg.trimEndSec - firstSeg.trimStartSec) * 100,
          ) / 100;
          mutated = true;
          diffs.push({
            round: "seam_dedup",
            clipNo: clip.no,
            field: "startAbsSec",
            beforeValue: `hook ${firstSeg.sourceId}@${oldHeadStart.toFixed(2)}s`,
            afterValue: `hook ${firstSeg.sourceId}@${polishedHeadStart.toFixed(2)}s`,
            reason: headReason,
          });
        }
      }
    }
    for (let i = 0; i < clip.segments.length - 1; i++) {
      const prev = clip.segments[i];
      const next = clip.segments[i + 1];
      if (next.role === "outro") continue;

      const prevSubs = subtitlesBySourceId.get(prev.sourceId) ?? [];
      const nextSubs = subtitlesBySourceId.get(next.sourceId) ?? [];
      const audioPrev = audioBySourceId.get(prev.sourceId);
      const audioNext = audioBySourceId.get(next.sourceId);

      // 0) Hook tail precision polish: avoid mid-word cuts OR >0.35s dead silence at the end of a hook!
      // C5: 同源连续 hook→body（|prev.trimEndSec - next.trimStartSec| <= 0.25）作为原子共享边界处理：
      // 同步延至本句人声结束静音处（不吃进下句），或同步回退至本句起音前；最终 prev.trimEndSec === next.trimStartSec。
      if (prev.role === "hook") {
        const oldHookEnd = prev.trimEndSec;
        const isAtomicSameSourceBoundary = isSameSourceAtomicHookBodySeam(prev, next);

        if (isAtomicSameSourceBoundary) {
          const oldBodyStart = next.trimStartSec;
          const repair = repairSameSourceAtomicSeam({ prev, next, audio: audioPrev });
          if (repair.changed) {
            mutated = true;
            diffs.push({
              round: "seam_dedup",
              clipNo: clip.no,
              field: "endAbsSec",
              beforeValue: `hook ${prev.sourceId}@${oldHookEnd.toFixed(2)}s / body @${oldBodyStart.toFixed(2)}s`,
              afterValue: `同源原子边界 ${prev.sourceId}@${repair.boundarySec.toFixed(2)}s`,
              reason: repair.reason,
            });
          }
          // Atomic pairs never enter the independent body-start repair, whether or not it moved.
          continue;
        }
        const crossSource = prev.sourceId !== next.sourceId && next.role === "body";
        if (crossSource || audioPrev?.runs.length) {
          let polishedHookEnd = oldHookEnd;
          let hookReason = "";

          const activeRun = audioPrev?.runs.find(
            (r) => r.absStartSec < oldHookEnd - 0.08 && oldHookEnd < r.absEndSec - 0.06,
          );
          if (crossSource) {
            const safeEnd = resolveCrossSourceHookEnd(prev.trimStartSec, oldHookEnd, prevSubs, audioPrev);
            if (safeEnd === null) {
              rejected.add(clip);
              break;
            }
            polishedHookEnd = safeEnd;
            hookReason = safeEnd < oldHookEnd
              ? "跨源前贴回退至上一句收声后的间隙，避开下句起音"
              : "跨源前贴延至完整收声后的间隙";
          } else if (activeRun) {
            const finishTarget = activeRun.absEndSec + 0.14;
            if (finishTarget - oldHookEnd <= 0.65) {
              polishedHookEnd = Math.round(finishTarget * 100) / 100;
              hookReason = "前贴尾落在活跃人声中段，已延至整句结束避开吃字";
            }
          } else {
            const prevRuns = audioPrev?.runs.filter((r) => r.absEndSec <= oldHookEnd + 0.05) ?? [];
            const lastRun = prevRuns[prevRuns.length - 1];
            if (lastRun && oldHookEnd - lastRun.absEndSec > 0.35) {
              const tightenTarget = Math.max(prev.trimStartSec + 1.8, lastRun.absEndSec + 0.18);
              if (oldHookEnd - tightenTarget >= 0.15) {
                polishedHookEnd = Math.round(tightenTarget * 100) / 100;
                hookReason = `收紧前贴尾部 ${(oldHookEnd - lastRun.absEndSec).toFixed(2)}s 空白停顿，衔接正片更紧凑`;
              }
            }
          }

          // Guard: never extend polishedHookEnd beyond next.trimStartSec (same-source)
          if (prev.sourceId === next.sourceId && polishedHookEnd > next.trimStartSec) {
            polishedHookEnd = next.trimStartSec;
            if (polishedHookEnd < oldHookEnd - 0.05) {
              polishedHookEnd = oldHookEnd; // don't shrink if we'd eat into hook content
            } else {
              hookReason = "前贴尾延展受限：不超过同源正片起点，避免吃进正片首句";
            }
          }

          if (Math.abs(polishedHookEnd - oldHookEnd) >= (crossSource ? 0.005 : 0.05)) {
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
      }

      // v2.3：4 素材两段连续接力中 body_splice→body_splice 同样是换源接缝
      const isMidSplice =
        (prev.role === "body" || prev.role === "body_splice") && next.role === "body_splice";
      const prevTailLines = prevSubs
        .filter(
          (l) =>
            l.absEndSec >= prev.trimEndSec - 4.5 &&
            (isMidSplice
              ? isPlayedSpliceLine(l, prev.trimEndSec)
              : prev.role === "hook" && next.role === "body" && prev.sourceId !== next.sourceId
                // 前贴已退回到下句前，不能再拿尚未开口的台词去删正片首句。
                ? l.absStartSec < prev.trimEndSec
                : l.absStartSec <= prev.trimEndSec + 0.35),
        )
        .slice(-2);

      const nextHeadLines = nextSubs
        .filter(
          (l) =>
            l.absEndSec >= next.trimStartSec - 0.35 &&
            l.absStartSec <= next.trimStartSec + (isMidSplice ? 3.0 : 6.5) &&
            (!isMidSplice ||
              (l.absEndSec - l.absStartSec <= 4.5 &&
                l.absStartSec >= next.trimStartSec - 0.15 &&
                (l.absStartSec + l.absEndSec) / 2 >= next.trimStartSec + 0.25)),
        )
        .slice(0, 3);

      let newStart = next.trimStartSec;
      let matchedReason = "";
      // Fix Pass A：接力正片段（body_splice）原段 >=25s 时，推进/回退后安全下限保持 25s
      const minNextDur =
        next.role === "body_splice" && next.trimEndSec - next.trimStartSec >= 25 ? 25 : 10;

      if (prevTailLines.length > 0 && nextHeadLines.length > 0) {
        const isHookToBody = prev.role === "hook" && next.role === "body";
        const repeatCheck = isHookToBody && !isMidSplice ? hookBodyLinesRepeat : linesRepeatEachOther;
        let lastOverlapEnd = -1;
        let overlapSample = "";
        for (const nl of nextHeadLines) {
          if (isMidSplice && nl.absStartSec > next.trimStartSec + 1.0 && lastOverlapEnd < 0) {
            break;
          }
          const hit = prevTailLines.some((pl) => repeatCheck(pl.text, nl.text));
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
          const maxAllowedAdvance = isMidSplice ? 2.5 : 5.5;
          if (
            next.trimEndSec - snapped >= minNextDur &&
            snapped > next.trimStartSec + 0.08 &&
            snapped - next.trimStartSec <= maxAllowedAdvance
          ) {
            newStart = Math.round(snapped * 100) / 100;
            matchedReason = `跨切点重句消除（「${overlapSample}」避免讲两次）`;
          }
        }
      }

      if (prev.role === "hook" && next.role === "body" && prev.sourceId !== next.sourceId) {
        const sentenceStart = resolveCrossSourceBodyStart(newStart, nextSubs, audioNext);
        if (sentenceStart === null || (sentenceStart !== newStart &&
            (next.trimEndSec - sentenceStart < minNextDur || sentenceStart - next.trimStartSec > 5.5))) {
          rejected.add(clip);
          break;
        }
        if (sentenceStart !== newStart) {
          newStart = sentenceStart;
          matchedReason = [matchedReason, "避开正片句中换气，移至下一完整句前"].filter(Boolean).join("，");
        }
      }

      if (audioNext && audioNext.runs.length > 0) {
        const midRunIdx = audioNext.runs.findIndex(
          (r) => r.absStartSec < newStart - 0.12 && newStart < r.absEndSec - 0.12,
        );
        if (midRunIdx >= 0) {
          const nextRun = audioNext.runs[midRunIdx + 1];
          const midRun = audioNext.runs[midRunIdx];
          const isHookToBody = prev.role === "hook" && next.role === "body";
          if (isMidSplice && newStart - midRun.absStartSec <= 0.45 && !matchedReason) {
            // Pull back slightly to the start of the sentence instead of dropping an entire sentence on an audio-locked splice!
            const pullBack = Math.round(Math.max(0, midRun.absStartSec - 0.04) * 100) / 100;
            if (pullBack < newStart - 0.05 && next.trimEndSec - pullBack >= minNextDur) {
              newStart = pullBack;
              matchedReason = "换源切入点微回退至本句起音，避免吃字与跳句";
            }
          } else if (
            isHookToBody &&
            prev.sourceId !== next.sourceId &&
            newStart - midRun.absStartSec <= 0.75 &&
            !matchedReason
          ) {
            // 跨源前贴 → 正片：入口落在首句人声中段（≤0.75s）时回退到本句起音，避免半字切入或整句被推丢
            const pullBack = Math.round(Math.max(0, midRun.absStartSec - 0.04) * 100) / 100;
            if (pullBack < newStart - 0.05 && next.trimEndSec - pullBack >= minNextDur) {
              newStart = pullBack;
              matchedReason = "前贴接正片入口微回退至首句起音，避免半字切入与丢首句";
            }
          } else {
            const advanceTarget = nextRun
              ? Math.max(midRun.absEndSec + 0.04, nextRun.absStartSec - 0.04)
              : midRun.absEndSec + 0.05;
            const maxMidAdvance = isMidSplice ? 1.2 : Infinity;
            if (
              next.trimEndSec - advanceTarget >= minNextDur &&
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
      if (firstSeg?.role === "hook") clip.hookDurationSec = firstSeg.durationSec;
    }
  }
  // 正常排片已在求解时换候选，这里兜住复核阶段重写过的接缝。
  if (rejected.size) clips.splice(0, clips.length, ...clips.filter((clip) => !rejected.has(clip)));
  return rejected;
}

type PcmCutVerdict = {
  ok: boolean;
  status: "pass" | "failed" | "unverified";
  note: string;
  lastVoiceF: number;
  nextVoiceF: number;
  trailingSilenceSec: number;
  interLineGapSec: number;
  clearanceToNextSec: number;
};

/** Apply the same tail/inter-line silence contract to decoded PCM as to the precomputed envelope. */
function evaluateDecodedPcmCut(dbs: Float32Array, thresholdDb: number, cutF: number): PcmCutVerdict {
  let lastVoiceF = -1;
  for (let f = cutF; f >= 0; f--) {
    if (dbs[f] > thresholdDb) {
      lastVoiceF = f;
      break;
    }
  }
  let nextVoiceF = -1;
  for (let f = cutF + 1; f < dbs.length; f++) {
    if (dbs[f] > thresholdDb) {
      nextVoiceF = f;
      break;
    }
  }
  const trailingSilenceSec = lastVoiceF >= 0 ? (cutF - lastVoiceF) * 0.02 : Infinity;
  const interLineGapSec = nextVoiceF >= 0 ? (nextVoiceF - lastVoiceF) * 0.02 : Infinity;
  const clearanceToNextSec = nextVoiceF >= 0 ? (nextVoiceF - cutF) * 0.02 : Infinity;
  const base = { lastVoiceF, nextVoiceF, trailingSilenceSec, interLineGapSec, clearanceToNextSec };
  if (lastVoiceF < 0) {
    return { ...base, ok: false, status: "unverified", note: "04 原片 PCM 在切点前 2.2s 内未检测到人声，无法验证句尾静音" };
  }
  if (trailingSilenceSec > 0.60) {
    return { ...base, ok: false, status: "unverified", note: "04 原片 PCM 实测尾空白超 0.60s，因时长红线未自动收紧" };
  }
  if (nextVoiceF >= 0 && interLineGapSec < 0.35) {
    return { ...base, ok: false, status: "failed", note: `04 原片 PCM 实测句间真静音仅 ${interLineGapSec.toFixed(2)}s，未达到 0.35s` };
  }
  if (nextVoiceF >= 0 && clearanceToNextSec < 0.04) {
    return { ...base, ok: false, status: "failed", note: `04 原片 PCM 实测切点距下一句开口仅 ${clearanceToNextSec.toFixed(2)}s，未达到 0.04s 安全余量` };
  }
  if (trailingSilenceSec < 0.15) {
    return { ...base, ok: false, status: "failed", note: `04 原片 PCM 实测切点距句尾仅 ${trailingSilenceSec.toFixed(2)}s，不在 0.15–0.60s 干净静音区` };
  }
  const gapNote = nextVoiceF >= 0 ? `句间真静音 ${interLineGapSec.toFixed(2)}s（≥0.35s），` : "后续无人声，";
  return {
    ...base,
    ok: true,
    status: "pass",
    note: `04 原片 PCM 实测${gapNote}切点位于句尾干净静音区 +${trailingSilenceSec.toFixed(2)}s（0.15–0.60s，未越过下一句）`,
  };
}

async function decodePcmWindow(filePath: string, endSec: number, signal?: AbortSignal) {
  const winStart = Math.max(0, endSec - 2.2);
  const pcm = await decodeMono16kPcm(filePath, {
    startSec: winStart,
    durationSec: Math.max(0.6, Math.min(3.4, endSec - winStart + 1.0)),
    signal,
  });
  const hop = 320;
  const frames = Math.floor(pcm.length / hop);
  const dbs = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sq = 0;
    for (let k = 0; k < hop; k++) {
      const v = pcm[f * hop + k] / 32768;
      sq += v * v;
    }
    dbs[f] = 20 * Math.log10(Math.sqrt(sq / hop + 1e-12));
  }
  return { winStart, dbs, frames, requestedFrame: Math.round((endSec - winStart) / 0.02) };
}

/** 备选必须在原切点直接实测通过，不做会改变末句或破坏防撞的二次移动。 */
export async function verifyAlternatePcmEnding(
  filePath: string, endSec: number, audio: EpisodeAudioIndex, signal?: AbortSignal,
): Promise<string | null> {
  const { dbs, frames, requestedFrame } = await decodePcmWindow(filePath, endSec, signal);
  if (requestedFrame >= frames) return null;
  const verdict = evaluateDecodedPcmCut(dbs, audio.noiseFloorDb + 10, requestedFrame);
  if (!verdict.ok) return null;
  // 解码接近文件末尾时，不能将不足 350ms 的观测窗当成无限静音。
  if (verdict.nextVoiceF < 0 && (frames - 1 - verdict.lastVoiceF) * 0.02 < 0.35) return null;
  return verdict.note;
}

/**
 * A changed final raw-source boundary invalidates any previous PCM evidence.
 * Keep the clip explicitly unverified until the final source file and cut are
 * decoded again. Locked clips are immutable and retain their frozen evidence.
 */
export function invalidateMashupClipAudioEvidence(
  clip: MashupClipDto,
  reason = "raw PCM evidence invalidated after final-boundary mutation; awaiting final recheck",
  origin: "automatic" | "manual" = "automatic",
): void {
  // 锁定保护自动重排与修复。用户手动改动切点后，原切点的实测结果已失效。
  if (clip.locked && origin === "automatic") return;
  clip.audioCheckOk = false;
  clip.audioCheckStatus = "unverified";
  clip.audioNote = reason;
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
}): Promise<{ clips: MashupClipDto[]; diffs: CutMutationDiffDto[]; rounds: number; shortPcmTails: Set<number> }> {
  const { audioBySourceId, subtitlesBySourceId, hardMinSec, softUpperSec, signal } = options;
  const diffs: CutMutationDiffDto[] = [];
  const nextClips = options.clips.map((c) => ({ ...c, segments: c.segments.map((s) => ({ ...s })) }));
  let roundsExecuted = 0;
  const shortPcmTails = new Set<number>();

  for (let round = 1; round <= 3; round++) {
    shortPcmTails.clear();
    let anyRepairedThisRound = false;
    roundsExecuted = round;

    for (const clip of nextClips) {
      if (clip.locked) continue;
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const bodySegs = clip.segments.filter((s) => s.role !== "outro");
      const lastSeg = bodySegs[bodySegs.length - 1];
      if (!lastSeg) {
        clip.audioCheckOk = false;
        clip.audioCheckStatus = "unverified";
        clip.audioNote = "无有效正片片段，无法执行 PCM 复核";
        continue;
      }
      if (!fs.existsSync(lastSeg.filePath)) {
        // 文件未落盘（虚拟路径/portable golden）：仅当显式提供了预计算包络时才算"已验证"；否则标 unverified，绝不虚构通过。
        const precomputed = audioBySourceId.get(lastSeg.sourceId);
        if (precomputed && precomputed.runs.length > 0) {
          const cut = lastSeg.trimEndSec;
          const activeRun = precomputed.runs.find(
            (r) => r.absStartSec < cut - 0.05 && cut < r.absEndSec - 0.04,
          );
          const priorRuns = precomputed.runs.filter((r) => r.absEndSec <= cut + 0.05);
          const lastRun = priorRuns[priorRuns.length - 1];
          const nextRun = precomputed.runs.find((r) => r.absStartSec >= cut - 0.05 && r !== activeRun);
          const trailingSilence = lastRun ? cut - lastRun.absEndSec : Infinity;
          if (activeRun) {
            clip.audioCheckOk = false;
            clip.audioCheckStatus = "failed";
            clip.audioNote = `预计算 20ms RMS 包络实测尾点 ${cut.toFixed(2)}s 位于活跃人声 ${activeRun.absStartSec.toFixed(2)}–${activeRun.absEndSec.toFixed(2)}s 内`;
          } else if (lastRun && trailingSilence > 0.60) {
            const tightened = Math.round((lastRun.absEndSec + 0.28) * 100) / 100;
            const shrinkOut = (cut - tightened) / clip.dedupRecipe.speedRatio;
            if (tightened - lastSeg.trimStartSec >= 10 && clip.totalDurationSec - shrinkOut >= hardMinSec - 0.3) {
              lastSeg.trimEndSec = tightened;
              lastSeg.durationSec = Math.round((tightened - lastSeg.trimStartSec) * 100) / 100;
              clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
              clip.endText = findRealEndTextForSegment(lastSeg, subtitlesBySourceId);
              clip.audioCheckOk = true;
              clip.audioCheckStatus = "pass";
              clip.audioNote = `预计算包络实测尾空白 ${trailingSilence.toFixed(2)}s，已收紧至 +0.28s`;
              // Re-read the true next run and trailing gap after moving the cut.
              const tightenedNextRun = precomputed.runs.find((r) => r.absStartSec >= tightened - 0.05);
              if (tightenedNextRun && tightened > tightenedNextRun.absStartSec - 0.04) {
                clip.audioCheckOk = false;
                clip.audioCheckStatus = "failed";
                clip.audioNote = `预计算包络收紧后切点越过下一句开口 ${tightenedNextRun.absStartSec.toFixed(2)}s`;
              }
              diffs.push({
                round: `audio_gate_r${round}`, clipNo: clip.no, field: "endAbsSec",
                beforeValue: `${lastSeg.sourceId}@${cut.toFixed(2)}s`,
                afterValue: `${lastSeg.sourceId}@${tightened.toFixed(2)}s`,
                reason: "文件未落盘时按预计算包络实测收紧超长尾空白",
              });
              anyRepairedThisRound = true;
            } else {
              clip.audioCheckOk = false;
              clip.audioCheckStatus = "unverified";
              clip.audioNote = `预计算包络实测尾空白 ${trailingSilence.toFixed(2)}s，因时长红线未自动收紧`;
            }
          } else if (priorRuns.length === 0) {
            clip.audioCheckOk = false;
            clip.audioCheckStatus = "unverified";
            clip.audioNote = "预计算包络在切点前未检测到有效人声，无法验证句尾静音";
          } else if (nextRun && nextRun.absStartSec - lastRun.absEndSec < 0.35) {
            clip.audioCheckOk = false;
            clip.audioCheckStatus = "failed";
            clip.audioNote = `预计算包络实测句间真静音仅 ${(nextRun.absStartSec - lastRun.absEndSec).toFixed(2)}s，未达到 0.35s`;
          } else if (nextRun && cut > nextRun.absStartSec - 0.04) {
            clip.audioCheckOk = false;
            clip.audioCheckStatus = "failed";
            clip.audioNote = `预计算包络实测切点 ${cut.toFixed(2)}s 越过下一句开口 ${nextRun.absStartSec.toFixed(2)}s`;
          } else if (trailingSilence >= 0.15 && trailingSilence <= 0.60) {
            clip.audioCheckOk = true;
            clip.audioCheckStatus = "pass";
            const gapNote = nextRun
              ? `句间真静音 ${(nextRun.absStartSec - lastRun.absEndSec).toFixed(2)}s（≥0.35s），`
              : "后续无人声，";
            clip.audioNote = `预计算 20ms RMS 包络实测${gapNote}切点位于句尾干净静音区 +${trailingSilence.toFixed(2)}s（0.15–0.60s，未越过下一句）`;
          } else {
            clip.audioCheckOk = false;
            clip.audioCheckStatus = "failed";
            clip.audioNote = `预计算包络实测切点距句尾 ${trailingSilence.toFixed(2)}s，不在 0.15–0.60s 干净静音区`;
          }
        } else {
          clip.audioCheckOk = false;
          clip.audioCheckStatus = "unverified";
          clip.audioNote = "原片文件不存在且无预计算包络，无法执行 PCM 复核（未实测）";
        }
        continue;
      }

      const audioEp = audioBySourceId.get(lastSeg.sourceId);
      // Pre-tighten >1.8s dead air beyond the 2.2s local PCM lookback window using the full episode audio envelope
      if (audioEp && audioEp.runs.length > 0) {
        const prevRuns = audioEp.runs.filter((r) => r.absEndSec <= lastSeg.trimEndSec + 0.05);
        const lastRun = prevRuns[prevRuns.length - 1];
        if (lastRun && lastSeg.trimEndSec - lastRun.absEndSec > 1.8) {
          const preTightEnd = Math.round((lastRun.absEndSec + 0.28) * 100) / 100;
          const shrinkSec = lastSeg.trimEndSec - preTightEnd;
          const shrinkOut = shrinkSec / clip.dedupRecipe.speedRatio;
          if (
            shrinkSec >= 0.2 &&
            preTightEnd - lastSeg.trimStartSec >= 10 &&
            clip.totalDurationSec - shrinkOut >= hardMinSec - 0.3
          ) {
            const oldEnd = lastSeg.trimEndSec;
            lastSeg.trimEndSec = preTightEnd;
            lastSeg.durationSec = Math.round((preTightEnd - lastSeg.trimStartSec) * 100) / 100;
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            clip.endText = findRealEndTextForSegment(lastSeg, subtitlesBySourceId);
            diffs.push({
              round: `audio_gate_r${round}`,
              clipNo: clip.no,
              field: "endAbsSec",
              beforeValue: `${lastSeg.sourceId}@${oldEnd.toFixed(2)}s`,
              afterValue: `${lastSeg.sourceId}@${preTightEnd.toFixed(2)}s`,
              reason: `04 闸门前置收紧 ${(oldEnd - lastRun.absEndSec).toFixed(2)}s 长尾空白至 +0.28s`,
            });
          }
        }
      }

      const thresholdDb = (audioEp?.noiseFloorDb ?? -34) + 10.0;
      try {
        const { winStart, frames, requestedFrame, dbs } = await decodePcmWindow(
          lastSeg.filePath, lastSeg.trimEndSec, signal,
        );
        if (frames < 5) {
          clip.audioCheckOk = false;
          clip.audioCheckStatus = "unverified";
          clip.audioNote = "原片 PCM 解码样本不足（<5 帧），无法实测收尾静音（未实测）";
          continue;
        }
        if (requestedFrame >= frames) {
          clip.audioCheckOk = false;
          clip.audioCheckStatus = "unverified";
          clip.audioNote = `PCM 复核请求帧 ${requestedFrame} 超出可解码范围（总帧 ${frames}），尾点超出可解码范围，请检查原片后复检`;
          continue;
        }
        const cutF = Math.max(0, requestedFrame);
        const activeAtCut = dbs[cutF] > thresholdDb;
        if (!activeAtCut) {
          const initialVerdict = evaluateDecodedPcmCut(dbs, thresholdDb, cutF);
          if (initialVerdict.trailingSilenceSec > 0.45) {
            const tighterEnd = Math.round((winStart + (initialVerdict.lastVoiceF + 14) * 0.02) * 100) / 100;
            const shrinkSec = lastSeg.trimEndSec - tighterEnd;
            const shrinkOut = shrinkSec / clip.dedupRecipe.speedRatio;
            if (
              shrinkSec >= 0.15 &&
              tighterEnd - lastSeg.trimStartSec >= 10 &&
              clip.totalDurationSec - shrinkOut >= hardMinSec
            ) {
              const tightenedCutF = Math.min(frames - 1, Math.max(0, Math.round((tighterEnd - winStart) / 0.02)));
              const tightenedVerdict = evaluateDecodedPcmCut(dbs, thresholdDb, tightenedCutF);
              if (tightenedVerdict.ok) {
                const oldEnd = lastSeg.trimEndSec;
                lastSeg.trimEndSec = tighterEnd;
                lastSeg.durationSec = Math.round((lastSeg.trimEndSec - lastSeg.trimStartSec) * 100) / 100;
                clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
                clip.endText = findRealEndTextForSegment(lastSeg, subtitlesBySourceId);
                clip.audioCheckOk = true;
                clip.audioCheckStatus = "pass";
                clip.audioNote = `04 原片 PCM 收紧片尾前 ${initialVerdict.trailingSilenceSec.toFixed(2)}s 空白至 +0.28s；${tightenedVerdict.note}`;
                diffs.push({
                  round: `audio_gate_r${round}`,
                  clipNo: clip.no,
                  field: "endAbsSec",
                  beforeValue: `${lastSeg.sourceId}@${oldEnd.toFixed(2)}s`,
                  afterValue: `${lastSeg.sourceId}@${tighterEnd.toFixed(2)}s`,
                  reason: `收紧片尾前 ${initialVerdict.trailingSilenceSec.toFixed(2)}s 过长空白至 +0.28s，防止接片尾拖沓`,
                });
                anyRepairedThisRound = true;
                continue;
              }
            }
          }
          clip.audioCheckOk = initialVerdict.ok;
          clip.audioCheckStatus = initialVerdict.status;
          clip.audioNote = initialVerdict.note;
          if (initialVerdict.status === "failed") shortPcmTails.add(clip.no);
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
          const quietVerdict = evaluateDecodedPcmCut(dbs, thresholdDb, foundQuietF);
          if (quietVerdict.ok) {
            const oldEnd = lastSeg.trimEndSec;
            const newEnd = Math.round((winStart + foundQuietF * 0.02) * 100) / 100;
            lastSeg.trimEndSec = newEnd;
            lastSeg.durationSec = Math.round(Math.max(0.5, newEnd - lastSeg.trimStartSec) * 100) / 100;
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            clip.endText = findRealEndTextForSegment(lastSeg, subtitlesBySourceId);
            clip.audioCheckOk = true;
            clip.audioCheckStatus = "pass";
            clip.audioNote = `04 PCM 闸门(第${round}轮)微调收尾 ${newEnd >= oldEnd ? "+" : ""}${(newEnd - oldEnd).toFixed(2)}s 至真静音；${quietVerdict.note}`;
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
            clip.audioCheckOk = false;
            // The probe candidate was not committed. Its measured interval
            // must never leak into the final warning. Re-evaluate the boundary
            // that remains on disk and report that measurement instead.
            const finalVerdict = evaluateDecodedPcmCut(dbs, thresholdDb, cutF);
            clip.audioCheckOk = false;
            clip.audioCheckStatus = finalVerdict.status;
            clip.audioNote = `04 PCM final on-disk cut recheck failed: ${finalVerdict.note}`;
            if (finalVerdict.status === "failed") shortPcmTails.add(clip.no);
          }
        } else {
          clip.audioCheckOk = false;
          clip.audioCheckStatus = "failed";
          clip.audioNote = `原片尾部含连续配乐 (${dbs[cutF].toFixed(1)}dB) 且无法在时长红线内找到静音点，渲染将自动叠加 15ms 尾淡出`;
        }
      } catch (err) {
        clip.audioCheckOk = false;
        clip.audioCheckStatus = "unverified";
        clip.audioNote = `PCM 解码异常（${err instanceof Error ? err.message.slice(0, 60) : "未知错误"}），音频边界已保护（15ms 淡出防爆音），但未实测`;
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

  return { clips: nextClips, diffs, rounds: roundsExecuted, shortPcmTails };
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

  for (const clip of clips) {
    if (clip.locked) continue;
    let mutated = false;
    for (const seg of clip.segments) {
      if (seg.role === "outro") continue;
      const segIdx = clip.segments.indexOf(seg);
      const previous = clip.segments[segIdx - 1];
      const next = clip.segments[segIdx + 1];
      if (previous && isSameSourceAtomicHookBodySeam(previous, seg)) continue;
      if (next && isSameSourceAtomicHookBodySeam(seg, next)) continue;
      const cuts = sceneCutsBySourceId.get(seg.sourceId);
      if (!cuts || cuts.length === 0) continue;
      const audio = audioBySourceId.get(seg.sourceId);

      // 1) Avoid residual tail flash frames (cut happened 0.03s..0.22s BEFORE trimEndSec)
      const tailFlashCut = [...cuts]
        .reverse()
        .find((c) => seg.trimEndSec - c >= 0.03 && seg.trimEndSec - c <= 0.22);
      if (tailFlashCut !== undefined) {
        const candidateEnd = Math.round((tailFlashCut - 0.04) * 100) / 100;
        // 防闪帧只可缩短空白。保护前贴收声及片尾已有的 150ms 余量，连短音节也不能跨过。
        const eatsTail = audio?.runs.some((r) =>
          r.absStartSec < seg.trimEndSec && r.absEndSec > candidateEnd - 0.15 + 0.001);
        if (candidateEnd - seg.trimStartSec >= 1.5 && !eatsTail) {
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
        const eatsHead = audio?.runs.some((r) =>
          r.absEndSec > seg.trimStartSec && r.absStartSec < candidateStart);
        if (seg.trimEndSec - candidateStart >= 1.5 && !eatsHead) {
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
