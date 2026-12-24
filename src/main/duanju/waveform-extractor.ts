import fs from "node:fs";
import type {
  ClipWaveformInputDto,
  ClipWaveformResultDto,
} from "../../shared/duanju-ipc";
import { decodeMono16kPcm } from "../media/ffmpeg";
import { loadMashupSession, loadPlanSession } from "../storage/app-store";
import { locateAtAbsSec } from "./timeline-probe";

const SAMPLE_RATE = 16000;
const BIN_COUNT = 120;
const HALF_WINDOW_SEC = 4.0;

/**
 * 切点可视化真实 PCM 音频波形提取器（WaveformExtractor）：
 * 以切点为中心抽取 ±4.0s 16kHz 单声道 PCM，聚合成 120 柱归一化 RMS 能量数组与自适应人声阈值，
 * 供 Step 2 波形精修条实现 0.02s 级可视拖拽对齐静音谷底。
 */
export async function extractClipWaveformWindow(
  input: ClipWaveformInputDto,
): Promise<ClipWaveformResultDto> {
  let filePath = "";
  let fileDurationSec = 0;
  let localCutSec = 0;
  let absOffsetSec = 0;
  let minAllowedSec = 0;
  let maxAllowedSec = 0;

  if (input.workflowKind === "series") {
    const session = loadPlanSession(input.sessionId);
    if (!session) throw new Error("找不到短剧切片会话");
    const row = session.rows.find((r) => r.no === input.clipNo);
    if (!row) throw new Error(`找不到第 ${input.clipNo} 条成片`);

    const targetAbs = input.target === "open" ? row.startAbsSec : row.endAbsSec;
    const loc = locateAtAbsSec(session.inspection.episodes, targetAbs);
    filePath = loc.episode.filePath;
    fileDurationSec = loc.episode.durationSec;
    localCutSec = loc.localSec;
    absOffsetSec = loc.episode.absStartSec;

    if (input.target === "open") {
      minAllowedSec = Math.max(0, loc.episode.absStartSec);
      maxAllowedSec = Math.max(minAllowedSec + 1, row.endAbsSec - 5);
    } else {
      minAllowedSec = row.startAbsSec + 5;
      maxAllowedSec = Math.min(
        session.inspection.totalDurationSec,
        loc.episode.absStartSec + loc.episode.durationSec,
      );
    }
  } else {
    const session = loadMashupSession(input.sessionId);
    if (!session) throw new Error("找不到混剪会话");
    const clip = session.clips.find((c) => c.no === input.clipNo);
    if (!clip) throw new Error(`找不到第 ${input.clipNo} 条混剪`);

    const seg =
      input.target === "hook_end"
        ? clip.segments.find((s) => s.role === "hook") ?? clip.segments[0]
        : [...clip.segments].reverse().find((s) => s.role !== "outro") ?? clip.segments[0];
    if (!seg) throw new Error("该混剪条目缺少可用片段");

    const src = session.sources.find((s) => s.id === seg.sourceId);
    filePath = seg.filePath;
    fileDurationSec = src?.durationSec ?? seg.trimEndSec + 10;
    localCutSec = seg.trimEndSec;
    absOffsetSec = 0;
    minAllowedSec = Math.round((seg.trimStartSec + (seg.role === "hook" ? 2.0 : 10.0)) * 100) / 100;
    maxAllowedSec = Math.round(Math.max(minAllowedSec + 1, fileDurationSec - 0.5) * 100) / 100;
  }

  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error("找不到对应的原片媒体文件，无法提取波形");
  }

  const localWinStart = Math.max(0, localCutSec - HALF_WINDOW_SEC);
  const localWinEnd = Math.min(fileDurationSec, localCutSec + HALF_WINDOW_SEC);
  const winDur = Math.max(0.5, localWinEnd - localWinStart);

  const pcm = await decodeMono16kPcm(filePath, {
    startSec: localWinStart,
    durationSec: winDur,
  });

  const sampleCount = pcm.length;
  const rmsBins = new Array<number>(BIN_COUNT).fill(0);
  const dbBins = new Array<number>(BIN_COUNT).fill(-90);

  if (sampleCount > 0) {
    const samplesPerBin = Math.max(1, Math.floor(sampleCount / BIN_COUNT));
    for (let b = 0; b < BIN_COUNT; b++) {
      const s0 = b * samplesPerBin;
      const s1 = b === BIN_COUNT - 1 ? sampleCount : Math.min(sampleCount, s0 + samplesPerBin);
      let sumSq = 0;
      const n = Math.max(1, s1 - s0);
      for (let i = s0; i < s1; i++) {
        const v = pcm[i] / 32768;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / n);
      rmsBins[b] = rms;
      dbBins[b] = rms > 1e-6 ? 20 * Math.log10(rms) : -90;
    }
  }

  const sortedDbs = [...dbBins].sort((a, b) => a - b);
  const floorDb = sortedDbs[Math.floor(sortedDbs.length * 0.1)] ?? -60;
  const ceilingDb = Math.max(floorDb + 12, sortedDbs[Math.floor(sortedDbs.length * 0.96)] ?? -10);
  const speechThreshDb = Math.min(ceilingDb - 3, floorDb + 9.5);

  const toNorm = (db: number): number =>
    Math.round(Math.max(0.03, Math.min(1, (db - floorDb) / Math.max(1, ceilingDb - floorDb))) * 1000) /
    1000;

  const peaks = dbBins.map(toNorm);
  const speechThresholdNorm = toNorm(speechThreshDb);

  const windowStartSec = Math.round((absOffsetSec + localWinStart) * 100) / 100;
  const windowEndSec = Math.round((absOffsetSec + localWinEnd) * 100) / 100;
  const currentCutSec = Math.round((absOffsetSec + localCutSec) * 100) / 100;
  const sampleStepSec = Math.round(((windowEndSec - windowStartSec) / BIN_COUNT) * 1000) / 1000;

  return {
    windowStartSec,
    windowEndSec,
    currentCutSec,
    sampleStepSec,
    speechThresholdNorm,
    peaks,
    minAllowedSec: Math.round(minAllowedSec * 100) / 100,
    maxAllowedSec: Math.round(maxAllowedSec * 100) / 100,
  };
}
