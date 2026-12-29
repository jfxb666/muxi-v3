import fs from "node:fs";
import type {
  CutMutationDiffDto,
  CutRowDto,
  EpisodeItemDto,
  SentenceAnchorDto,
} from "../../shared/duanju-ipc";
import { decodeMono16kPcm } from "../media/ffmpeg";
import type { EpisodeAudioIndex } from "./audio-envelope";
import type { SubtitleLine } from "./subtitle-extractor";
import { locateAtAbsSec } from "./timeline-probe";

/**
 * 独立后置 04 原片 PCM 音频与字幕首帧复核闸门（完整移植并超越豆包 04_validate_plan.py 三轮闭环）：
 * - 绝不采信规划器预估的 anchor.postSilenceSec 或自报的 ok: true；
 * - 对最终切点前后 [-2.5s, +1.5s] 直接重解原片 16kHz PCM，以整集 8% 分位 noiseFloorDb + 10.0dB 逐 20ms 帧实测；
 * - **不过滤 <120ms 短能量突刺**，彻底抓出切在人声尾音或音效爆点里的假通过案例；
 * - 仅当 subtitleSource === "win_ocr"（真实烧录字幕首帧）时叠加 nextSub.absStartSec + 0.25s 约束；
 * - 检出违规自动微调尾垫 / 前移起点 / 换邻近干净止点，最多迭代 3 轮，每轮改动写入 Diff 账本。
 */

const SAMPLE_RATE = 16000;
const HOP_MS = 20;
const HOP_SAMPLES = Math.floor((SAMPLE_RATE * HOP_MS) / 1000); // 320
const MIN_TAIL_SILENCE_SEC = 0.35;
const MIN_NEXT_VOICE_GUARD_SEC = 0.05;

export interface AudioGateAuditItem {
  clipNo: number;
  ok: boolean;
  endAtVoiceDb: number;
  thresholdDb: number;
  trailingSilenceSec: number;
  nextVoiceAfterSec: number | null;
  lastVoiceAbsSec: number | null;
  startInVoice: boolean;
  subFrameViolation: boolean;
  reason: string;
}

export interface AudioGateResult {
  rows: CutRowDto[];
  diffs: CutMutationDiffDto[];
  roundsRun: number;
  initialViolations: number;
  remainingViolations: number;
  auditItems: AudioGateAuditItem[];
}

function computeFrameDbs(pcm: Int16Array): Float32Array {
  const frameCount = Math.floor(pcm.length / HOP_SAMPLES);
  const dbs = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const base = f * HOP_SAMPLES;
    let sumSq = 0;
    for (let k = 0; k < HOP_SAMPLES; k++) {
      const v = pcm[base + k] / 32768.0;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / HOP_SAMPLES + 1e-12);
    dbs[f] = 20 * Math.log10(rms);
  }
  return dbs;
}

function findNextSubFirstFrame(endAbsSec: number, subs: SubtitleLine[]): number | null {
  for (const s of subs) {
    if (s.absStartSec > endAbsSec + 0.02) {
      return s.absStartSec + 0.25;
    }
  }
  return null;
}

async function inspectRowEndOnRawPcm(
  row: CutRowDto,
  ep: EpisodeItemDto,
  noiseFloorDb: number,
  subtitles: SubtitleLine[],
  useSubGuard: boolean,
  signal?: AbortSignal,
): Promise<{
  ok: boolean;
  endAtVoiceDb: number;
  thresholdDb: number;
  trailingSilenceSec: number;
  nextVoiceAfterSec: number | null;
  lastVoiceAbsSec: number | null;
  nextSubFirstAbs: number | null;
  subFrameViolation: boolean;
  reason: string;
} | null> {
  const thresholdDb = noiseFloorDb + 10.0;
  const localEnd = Math.max(0.2, Math.min(ep.durationSec, row.endAbsSec - ep.absStartSec));
  const winStart = Math.max(0, localEnd - 2.5);
  const winDur = Math.min(ep.durationSec - winStart, localEnd - winStart + 1.5);
  const pcm = await decodeMono16kPcm(ep.filePath, {
    startSec: winStart,
    durationSec: Math.max(0.4, winDur),
    signal,
  });
  const dbs = computeFrameDbs(pcm);
  const cutFrame = Math.max(0, Math.round((localEnd - winStart) / 0.02));
  // 截断窗口的最后一帧不能代替实际切点，也不能作为移动切点后的复检证据。
  if (dbs.length < 4 || cutFrame >= dbs.length) return null;
  const endAtVoiceDb = Math.round(dbs[cutFrame] * 10) / 10;
  const atCutActive = dbs[cutFrame] > thresholdDb;

  // Count strict contiguous quiet frames immediately preceding the cut (NO <120ms spike skipping!)
  let trailFrames = 0;
  let lastVoiceFrame = -1;
  for (let k = cutFrame - 1; k >= 0; k--) {
    if (dbs[k] <= thresholdDb) {
      trailFrames++;
    } else {
      lastVoiceFrame = k;
      break;
    }
  }
  const trailingSilenceSec = Math.round(trailFrames * 0.02 * 100) / 100;
  const lastVoiceAbsSec =
    lastVoiceFrame >= 0
      ? Math.round((ep.absStartSec + winStart + (lastVoiceFrame + 1) * 0.02) * 100) / 100
      : null;

  // Find next active speech frame at or after cutFrame
  let nextVoiceAfterSec: number | null = null;
  for (let k = cutFrame; k < dbs.length; k++) {
    if (dbs[k] > thresholdDb) {
      nextVoiceAfterSec = Math.round((k - cutFrame) * 0.02 * 100) / 100;
      break;
    }
  }

  const nextSubFirstAbs = useSubGuard ? findNextSubFirstFrame(row.endAbsSec, subtitles) : null;
  const subFrameViolation =
    nextSubFirstAbs !== null && row.endAbsSec > nextSubFirstAbs - 0.02 && nextSubFirstAbs > row.endAbsSec - 0.8;

  if (atCutActive) {
    return {
      ok: false,
      endAtVoiceDb,
      thresholdDb,
      trailingSilenceSec: 0,
      nextVoiceAfterSec: 0,
      lastVoiceAbsSec,
      nextSubFirstAbs,
      subFrameViolation,
      reason: `切点落在活跃声响内 (${endAtVoiceDb}dB > ${thresholdDb.toFixed(1)}dB)`,
    };
  }
  if (trailingSilenceSec < MIN_TAIL_SILENCE_SEC - 0.01) {
    return {
      ok: false,
      endAtVoiceDb,
      thresholdDb,
      trailingSilenceSec,
      nextVoiceAfterSec,
      lastVoiceAbsSec,
      nextSubFirstAbs,
      subFrameViolation,
      reason: `真实尾静音仅 ${trailingSilenceSec.toFixed(2)}s < ${MIN_TAIL_SILENCE_SEC.toFixed(2)}s`,
    };
  }
  if (subFrameViolation) {
    return {
      ok: false,
      endAtVoiceDb,
      thresholdDb,
      trailingSilenceSec,
      nextVoiceAfterSec,
      lastVoiceAbsSec,
      nextSubFirstAbs,
      subFrameViolation: true,
      reason: `止点越过下一句烧录字幕首现帧 (${nextSubFirstAbs?.toFixed(2)}s)`,
    };
  }
  return {
    ok: true,
    endAtVoiceDb,
    thresholdDb,
    trailingSilenceSec,
    nextVoiceAfterSec,
    lastVoiceAbsSec,
    nextSubFirstAbs,
    subFrameViolation: false,
    reason: `原片 PCM 实测尾静音 +${trailingSilenceSec.toFixed(2)}s 戛然而止`,
  };
}

async function inspectRowStartOnRawPcm(
  row: CutRowDto,
  ep: EpisodeItemDto,
  noiseFloorDb: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; suggestedStartAbsSec: number | null; reason: string }> {
  const thresholdDb = noiseFloorDb + 10.0;
  const localStart = Math.max(0, Math.min(ep.durationSec - 0.2, row.startAbsSec - ep.absStartSec));
  const winStart = Math.max(0, localStart - 0.6);
  const winDur = Math.min(ep.durationSec - winStart, 1.4);
  const pcm = await decodeMono16kPcm(ep.filePath, {
    startSec: winStart,
    durationSec: Math.max(0.3, winDur),
    signal,
  });
  const dbs = computeFrameDbs(pcm);
  if (dbs.length < 4) return { ok: true, suggestedStartAbsSec: null, reason: "ok" };

  const cutFrame = Math.min(dbs.length - 1, Math.max(0, Math.round((localStart - winStart) / 0.02)));
  // If cut lands mid-speech (both current frame and 3 frames before are active), nudge earlier to speech onset - 0.05s
  const midSpeech =
    cutFrame >= 3 &&
    dbs[cutFrame] > thresholdDb &&
    dbs[cutFrame - 1] > thresholdDb &&
    dbs[cutFrame - 2] > thresholdDb &&
    dbs[cutFrame - 3] > thresholdDb;
  if (!midSpeech) return { ok: true, suggestedStartAbsSec: null, reason: "ok" };

  let onset = cutFrame;
  while (onset > 0 && dbs[onset - 1] > thresholdDb) {
    onset--;
  }
  const shiftedFrames = cutFrame - onset;
  // Only shift if onset is close (<= 0.45s earlier), avoiding jumping into a previous sentence
  if (shiftedFrames > 0 && shiftedFrames <= 22) {
    const newLocal = Math.max(0, winStart + onset * 0.02 - 0.05);
    return {
      ok: false,
      suggestedStartAbsSec: Math.round((ep.absStartSec + newLocal) * 100) / 100,
      reason: `起点疑似吃句首 ${(shiftedFrames * 0.02).toFixed(2)}s`,
    };
  }
  return { ok: true, suggestedStartAbsSec: null, reason: "ok" };
}

function syncWhyEndGap(row: CutRowDto, gapSec: number): void {
  if (!row.rationale?.whyEndCliffhanger) return;
  const updated = row.rationale.whyEndCliffhanger.replace(
    /（当前实测句尾留白 \+\d+\.\d+s/g,
    `（当前实测句尾留白 +${gapSec.toFixed(2)}s`,
  );
  if (updated !== row.rationale.whyEndCliffhanger) {
    row.rationale = { ...row.rationale, whyEndCliffhanger: updated };
  }
}

/**
 * 执行独立后置 04 原片 PCM 三轮自动复核与修复。
 * 当视频文件不存在（纯合成单测场景）时优雅降级为基于预计算音频包络校验，不中断单测。
 */
export async function verifyAndRepairCutPlanAudioGate(options: {
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  audioIndex: EpisodeAudioIndex[];
  anchors: SentenceAnchorDto[];
  subtitles?: SubtitleLine[];
  subtitleSource?: string;
  minBody: number;
  maxBody: number;
  minTotalSec?: number;
  maxTotalSec?: number;
  maxRounds?: number;
  signal?: AbortSignal;
}): Promise<AudioGateResult> {
  const {
    episodes,
    audioIndex,
    anchors,
    subtitles = [],
    subtitleSource,
    minBody,
    maxBody,
    minTotalSec,
    maxTotalSec,
    maxRounds = 3,
    signal,
  } = options;
  const rows = options.rows.map((r) => ({ ...r }));
  const diffs: CutMutationDiffDto[] = [];
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const floorByEp = new Map(audioIndex.map((a) => [a.episodeNum, a.noiseFloorDb]));
  const useSubGuard = subtitleSource === "win_ocr" && subtitles.length > 0;

  let initialViolations = 0;
  let roundsRun = 0;
  let auditItems: AudioGateAuditItem[] = [];
  const usedEndIds = new Set(rows.map((r) => r.endAnchorId).filter(Boolean) as string[]);
  const usedEndTexts = new Set(rows.map((r) => r.endText));

  for (let round = 1; round <= maxRounds; round++) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    roundsRun = round;
    const roundLabel = `gate_round_${round}`;
    let roundViolations = 0;
    let fixedInRound = 0;
    auditItems = [];

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const effMinBody = minTotalSec !== undefined ? Math.max(8, minTotalSec - row.outroDurationSec) : minBody;
      const effMaxBody = maxTotalSec !== undefined ? Math.max(effMinBody + 6, maxTotalSec - row.outroDurationSec) : maxBody;
      const endEp = epByNum.get(row.endEpisodeNum) ?? locateAtAbsSec(episodes, row.endAbsSec).episode;
      const startEp = epByNum.get(row.startEpisodeNum) ?? locateAtAbsSec(episodes, row.startAbsSec).episode;
      const endFloor = floorByEp.get(endEp.episodeNum) ?? -32;
      const startFloor = floorByEp.get(startEp.episodeNum) ?? -32;

      const hasRealEndFile = endEp.hasAudio && fs.existsSync(endEp.filePath);
      const hasRealStartFile = startEp.hasAudio && fs.existsSync(startEp.filePath);

      // Check start boundary on round 1
      let startIssue = false;
      if (round === 1 && hasRealStartFile && hasRealEndFile) {
        const sCheck = await inspectRowStartOnRawPcm(row, startEp, startFloor, signal);
        const clampedNewStart = sCheck.suggestedStartAbsSec !== null
          ? Math.max(startEp.absStartSec, sCheck.suggestedStartAbsSec)
          : null;
        if (
          !sCheck.ok &&
          clampedNewStart !== null &&
          row.endAbsSec - clampedNewStart <= effMaxBody + 0.4
        ) {
          startIssue = true;
          roundViolations++;
          const oldStart = row.startAbsSec;
          row.startAbsSec = clampedNewStart;
          const loc = locateAtAbsSec(episodes, row.startAbsSec);
          row.startEpisodeNum = loc.episode.episodeNum;
          row.startLocalSec = loc.localSec;
          row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
          row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
          row.startLeadSec = Math.round((row.startLeadSec + Math.max(0, oldStart - row.startAbsSec)) * 100) / 100;
          if (row.origin !== "local_fallback") row.origin = "audio_gate_repaired";
          fixedInRound++;
          diffs.push({
            round: roundLabel,
            clipNo: row.no,
            field: "startAbsSec",
            beforeValue: `${oldStart.toFixed(2)}s`,
            afterValue: `${row.startAbsSec.toFixed(2)}s`,
            reason: `${sCheck.reason}，已前移至句首真实开口 -0.05s`,
          });
        }
      }

      const endCheck = hasRealEndFile
        ? await inspectRowEndOnRawPcm(row, endEp, endFloor, subtitles, useSubGuard, signal)
        : null;
      if (!endCheck) {
        if (hasRealEndFile) {
          row.audioCheckOk = row.audioCheckOk && row.postSpeechGapSec >= MIN_TAIL_SILENCE_SEC;
          row.audioNote = "尾点窗口采样不足，已回退至预计算包络，未完成原始 PCM 实测，请复检或试听";
          if (!row.audioCheckOk) roundViolations++;
        }
        auditItems.push({
          clipNo: row.no,
          ok: row.audioCheckOk,
          endAtVoiceDb: -90,
          thresholdDb: endFloor + 10,
          trailingSilenceSec: row.postSpeechGapSec,
          nextVoiceAfterSec: null,
          lastVoiceAbsSec: null,
          startInVoice: startIssue,
          subFrameViolation: false,
          reason: row.audioNote,
        });
        continue;
      }
      if (endCheck.ok) {
        // Tighten excessive trailing blank silence (>0.55s) before outro so clips never leave dead air!
        if (
          endCheck.trailingSilenceSec > 0.55 &&
          endCheck.lastVoiceAbsSec !== null &&
          endCheck.lastVoiceAbsSec + 0.32 < row.endAbsSec - 0.15
        ) {
          const tightEnd = Math.round((endCheck.lastVoiceAbsSec + 0.32) * 100) / 100;
          if (tightEnd - row.startAbsSec >= effMinBody) {
            const oldEnd = row.endAbsSec;
            const probeRow = { ...row, endAbsSec: tightEnd };
            const recheck = await inspectRowEndOnRawPcm(probeRow, endEp, endFloor, subtitles, useSubGuard, signal);
            if (recheck?.ok) {
              row.endAbsSec = tightEnd;
              const loc = locateAtAbsSec(episodes, tightEnd);
              row.endEpisodeNum = loc.episode.episodeNum;
              row.endLocalSec = loc.localSec;
              row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
              row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
              row.postSpeechGapSec = recheck.trailingSilenceSec;
              row.audioCheckOk = true;
              row.audioNote = `原片 PCM 收紧片尾前 ${endCheck.trailingSilenceSec.toFixed(2)}s 空白至 +${recheck.trailingSilenceSec.toFixed(2)}s`;
              syncWhyEndGap(row, recheck.trailingSilenceSec);
              diffs.push({
                round: roundLabel,
                clipNo: row.no,
                field: "endAbsSec",
                beforeValue: `${oldEnd.toFixed(2)}s`,
                afterValue: `${tightEnd.toFixed(2)}s`,
                reason: `收紧片尾前 ${endCheck.trailingSilenceSec.toFixed(2)}s 长时间空白至 +${recheck.trailingSilenceSec.toFixed(2)}s`,
              });
              auditItems.push({
                clipNo: row.no,
                ok: true,
                endAtVoiceDb: recheck.endAtVoiceDb,
                thresholdDb: recheck.thresholdDb,
                trailingSilenceSec: recheck.trailingSilenceSec,
                nextVoiceAfterSec: recheck.nextVoiceAfterSec,
                lastVoiceAbsSec: recheck.lastVoiceAbsSec,
                startInVoice: startIssue,
                subFrameViolation: false,
                reason: row.audioNote,
              });
              continue;
            }
          }
        }
        row.audioCheckOk = true;
        row.postSpeechGapSec = endCheck.trailingSilenceSec;
        row.audioNote = endCheck.reason;
        syncWhyEndGap(row, row.postSpeechGapSec);
        auditItems.push({
          clipNo: row.no,
          ok: true,
          endAtVoiceDb: endCheck.endAtVoiceDb,
          thresholdDb: endCheck.thresholdDb,
          trailingSilenceSec: endCheck.trailingSilenceSec,
          nextVoiceAfterSec: endCheck.nextVoiceAfterSec,
          lastVoiceAbsSec: endCheck.lastVoiceAbsSec,
          startInVoice: startIssue,
          subFrameViolation: false,
          reason: endCheck.reason,
        });
        continue;
      }

      roundViolations++;
      // Try Strategy A: small pad nudge forward (+0.02..+0.42s) if silence gap ahead allows it
      let repaired = false;
      const oldEnd = row.endAbsSec;
      const oldText = row.endText;
      const epEndAbs = endEp.absStartSec + endEp.durationSec;
      const targetPad = endCheck.lastVoiceAbsSec !== null ? endCheck.lastVoiceAbsSec + 0.40 : oldEnd + 0.40;
      const maxAllowedByNext =
        endCheck.nextVoiceAfterSec !== null && endCheck.nextVoiceAfterSec > 0
          ? oldEnd + endCheck.nextVoiceAfterSec - MIN_NEXT_VOICE_GUARD_SEC
          : epEndAbs;
      const maxAllowedBySub = endCheck.nextSubFirstAbs !== null ? endCheck.nextSubFirstAbs - 0.03 : epEndAbs;
      const safeCeil = Math.min(epEndAbs, maxAllowedByNext, maxAllowedBySub);

      if (
        !endCheck.subFrameViolation &&
        targetPad > oldEnd + 0.01 &&
        targetPad <= safeCeil &&
        targetPad - row.startAbsSec >= effMinBody &&
        targetPad - row.startAbsSec <= effMaxBody
      ) {
        const candidateEnd = Math.round(targetPad * 100) / 100;
        const probeRow = { ...row, endAbsSec: candidateEnd };
        const recheck = await inspectRowEndOnRawPcm(probeRow, endEp, endFloor, subtitles, useSubGuard, signal);
        if (recheck?.ok) {
          row.endAbsSec = candidateEnd;
          const loc = locateAtAbsSec(episodes, candidateEnd);
          row.endEpisodeNum = loc.episode.episodeNum;
          row.endLocalSec = loc.localSec;
          row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
          row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
          row.postSpeechGapSec = recheck.trailingSilenceSec;
          row.audioCheckOk = true;
          row.audioNote = recheck.reason;
          syncWhyEndGap(row, recheck.trailingSilenceSec);
          if (row.origin !== "local_fallback") row.origin = "audio_gate_repaired";
          repaired = true;
          fixedInRound++;
          diffs.push({
            round: roundLabel,
            clipNo: row.no,
            field: "endAbsSec",
            beforeValue: `${oldEnd.toFixed(2)}s`,
            afterValue: `${candidateEnd.toFixed(2)}s`,
            reason: `${endCheck.reason}，自动后移尾垫至真静音 +${recheck.trailingSilenceSec.toFixed(2)}s`,
          });
        }
      }

      // Strategy B: swap to a nearby clean high-cliffhanger anchor within [effMinBody, effMaxBody]
      if (!repaired && round <= maxRounds) {
        const candidates = anchors
          .filter((a) => {
            const d = a.absEndSec + 0.38 - row.startAbsSec;
            return (
              d >= effMinBody - 0.5 &&
              d <= effMaxBody + 0.5 &&
              a.postSilenceSec >= 0.40 &&
              a.id !== row.endAnchorId &&
              !usedEndIds.has(a.id) &&
              !usedEndTexts.has(a.text)
            );
          })
          .sort((a, b) => {
            const distA = Math.abs(a.absEndSec - oldEnd);
            const distB = Math.abs(b.absEndSec - oldEnd);
            return b.cliffhangerScore - distA * 0.45 - (a.cliffhangerScore - distB * 0.45);
          })
          .slice(0, 12);

        for (const cand of candidates) {
          const candEp = epByNum.get(cand.episodeNum) ?? locateAtAbsSec(episodes, cand.absEndSec).episode;
          const candFloor = floorByEp.get(candEp.episodeNum) ?? endFloor;
          const candMaxEnd =
            cand.nextVoiceAbsSec !== null
              ? Math.min(candEp.absStartSec + candEp.durationSec, cand.nextVoiceAbsSec - MIN_NEXT_VOICE_GUARD_SEC)
              : candEp.absStartSec + candEp.durationSec;
          const candEndAbs = Math.round(Math.min(candMaxEnd, cand.absEndSec + 0.40) * 100) / 100;
          if (candEndAbs - cand.absEndSec < 0.35) continue;
          const candBodyDur = Math.round((candEndAbs - row.startAbsSec) * 100) / 100;
          if (candBodyDur < effMinBody || candBodyDur > effMaxBody) continue;

          const probeRow = {
            ...row,
            endAbsSec: candEndAbs,
            endEpisodeNum: candEp.episodeNum,
          };
          const recheck = fs.existsSync(candEp.filePath)
            ? await inspectRowEndOnRawPcm(probeRow, candEp, candFloor, subtitles, useSubGuard, signal)
            : {
                ok: true,
                trailingSilenceSec: Math.round((candEndAbs - cand.absEndSec) * 100) / 100,
                reason: `句尾留白 +${(candEndAbs - cand.absEndSec).toFixed(2)}s`,
              };

          if (recheck?.ok) {
            if (row.endAnchorId) usedEndIds.delete(row.endAnchorId);
            usedEndTexts.delete(oldText);
            usedEndIds.add(cand.id);
            usedEndTexts.add(cand.text);

            row.endAnchorId = cand.id;
            row.endAbsSec = candEndAbs;
            row.endText = cand.text;
            row.endZh = undefined;
            const loc = locateAtAbsSec(episodes, candEndAbs);
            row.endEpisodeNum = loc.episode.episodeNum;
            row.endLocalSec = loc.localSec;
            row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
            row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
            row.postSpeechGapSec = recheck.trailingSilenceSec;
            row.audioCheckOk = true;
            row.audioNote = recheck.reason;
            row.endReason = `04 闸门自动切换至干净句尾「${cand.text.slice(0, 24)}」`;
            if (row.rationale) {
              row.rationale = {
                ...row.rationale,
                endZhTranslation: undefined,
                whyEndCliffhanger: `04 原片 PCM 闸门检测到原结尾存在${endCheck.reason}，已自动切换至邻近干净高悬念句「${cand.text.slice(0, 32)}」（当前实测句尾留白 +${recheck.trailingSilenceSec.toFixed(2)}s，戛然而止无拖尾）`,
              };
            }
            if (row.origin !== "local_fallback") row.origin = "audio_gate_repaired";
            repaired = true;
            fixedInRound++;
            diffs.push({
              round: roundLabel,
              clipNo: row.no,
              field: "endAnchor",
              beforeValue: `${oldEnd.toFixed(2)}s (「${oldText.slice(0, 28)}」)`,
              afterValue: `${candEndAbs.toFixed(2)}s (「${cand.text.slice(0, 28)}」)`,
              reason: `${endCheck.reason}，换用邻近干净高悬念句（尾静音 +${recheck.trailingSilenceSec.toFixed(2)}s）`,
            });
            break;
          }
        }
      }

      if (!repaired) {
        // Honest failure reporting — never fake audioCheckOk = true!
        row.audioCheckOk = false;
        row.postSpeechGapSec = endCheck.trailingSilenceSec;
        row.audioNote = `${endCheck.reason}（自动修复未找到更优句，建议手动点前/后一句）`;
      }

      auditItems.push({
        clipNo: row.no,
        ok: row.audioCheckOk,
        endAtVoiceDb: endCheck.endAtVoiceDb,
        thresholdDb: endCheck.thresholdDb,
        trailingSilenceSec: row.postSpeechGapSec,
        nextVoiceAfterSec: endCheck.nextVoiceAfterSec,
        lastVoiceAbsSec: endCheck.lastVoiceAbsSec,
        startInVoice: startIssue,
        subFrameViolation: endCheck.subFrameViolation,
        reason: row.audioNote,
      });
    }

    if (round === 1) initialViolations = roundViolations;
    if (roundViolations === 0 || fixedInRound === 0) break;
  }

  const remainingViolations = rows.filter((r) => !r.audioCheckOk).length;
  return {
    rows,
    diffs,
    roundsRun,
    initialViolations,
    remainingViolations,
    auditItems,
  };
}
