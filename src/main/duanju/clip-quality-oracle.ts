import { spawn } from "node:child_process";
import fs from "node:fs";
import type {
  BatchHealthSummaryDto,
  ClipHealthCheckItemDto,
  ClipHealthReportDto,
  ClipHealthStatus,
  CutMutationDiffDto,
  CutRowDto,
  EpisodeItemDto,
  MashupClipDto,
  MashupMidSplicePointDto,
  MashupSourceItemDto,
} from "../../shared/duanju-ipc";
import { resolveFfmpegPath } from "../media/bundled-paths";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { compute10HzEnergyVector, evaluateSpliceContinuity, verifyAndAlignSpliceAudio } from "./mashup-splice-aligner";
import { scoreHookExcerptSalience, snapEndingToLastSpeechRun } from "./mashup-candidate-pools";
import {
  areMashupEndingsColliding,
  evaluateHookToBodyLink,
  isFlashForwardHookSeg,
  isRejectedHookToBodyBridge,
} from "./mashup-chain-solver";
import { computeWallClockDurationSec, rebalanceClipSegmentGains } from "./mashup-policy";
import { findRealEndTextForSegment, hookBodyLinesRepeat, isPlayedSpliceLine, isSameSourceAtomicHookBodySeam, linesRepeatEachOther, repairSameSourceAtomicSeam, textOverlapRatio, invalidateMashupClipAudioEvidence } from "./mashup-seam-gate";
import type { SubtitleLine } from "./subtitle-extractor";
import { locateAtAbsSec } from "./timeline-probe";

/**
 * 独立成片体检官（Independent Clip Quality Oracle）：
 * 不信任排片器自报的 ok: true，直接基于原始音频波形、转写台词、响度 LUFS 与尾部黑屏/定格实测，
 * 逐条体检并执行「能自动修就修并标黄提醒（repaired_warn），修不了才红牌拦截导出（blocked）」。
 */

const STATUS_RANK: Record<ClipHealthStatus, number> = {
  pass: 0,
  repaired_warn: 1,
  blocked: 2,
};

function worstStatus(checks: ClipHealthCheckItemDto[]): ClipHealthStatus {
  let worst: ClipHealthStatus = "pass";
  for (const c of checks) {
    if (STATUS_RANK[c.status] > STATUS_RANK[worst]) {
      worst = c.status;
    }
  }
  return worst;
}

export function buildHealthReport(checks: ClipHealthCheckItemDto[]): ClipHealthReportDto {
  let score = 100;
  let repairedCount = 0;
  const blockedReasons: string[] = [];
  const warnings: string[] = [];

  for (const c of checks) {
    if (c.autoRepaired) repairedCount++;
    if (c.status === "repaired_warn") {
      score -= 8;
      warnings.push(`${c.label}：${c.message}`);
    } else if (c.status === "blocked") {
      score -= 35;
      blockedReasons.push(`${c.label}：${c.message}`);
    }
  }

  return {
    status: worstStatus(checks),
    score: Math.max(0, Math.min(100, Math.round(score))),
    checks,
    repairedCount,
    blockedReasons,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

export function summarizeBatchHealth(
  items: Array<{ health?: ClipHealthReportDto }>,
): BatchHealthSummaryDto {
  let readyCount = 0;
  let repairedWarnCount = 0;
  let blockedCount = 0;
  let uncheckedCount = 0;
  let scoreSum = 0;
  let checkedCount = 0;
  const gatePassRates: Record<string, { passed: number; repaired: number; blocked: number }> = {};

  for (const item of items) {
    const h = item.health;
    if (!h) {
      // I11: 旧会话缺少 health 的条目计入 uncheckedCount，绝不虚构 ready/100 分
      uncheckedCount++;
      continue;
    }
    checkedCount++;
    scoreSum += h.score;
    if (h.status === "pass") readyCount++;
    else if (h.status === "repaired_warn") repairedWarnCount++;
    else blockedCount++;

    for (const c of h.checks) {
      if (!gatePassRates[c.gate]) {
        gatePassRates[c.gate] = { passed: 0, repaired: 0, blocked: 0 };
      }
      if (c.status === "pass") gatePassRates[c.gate].passed++;
      else if (c.status === "repaired_warn") gatePassRates[c.gate].repaired++;
      else gatePassRates[c.gate].blocked++;
    }
  }

  return {
    total: items.length,
    readyCount,
    repairedWarnCount,
    blockedCount,
    avgHealthScore: checkedCount > 0 ? Math.round(scoreSum / checkedCount) : 0,
    gatePassRates,
    ...(uncheckedCount > 0 ? { uncheckedCount } : {}),
  };
}

/**
 * 轻量尾部黑屏与定格实测（仅对磁盘上真实存在的视频最后 1.2s 执行快速寻址扫描，4s 超时上限）。
 */
export function detectTailBlackOrFreeze(
  filePath: string,
  trimEndSec: number,
  signal?: AbortSignal,
): Promise<{
  blackDurationSec: number;
  blackStartSec: number | null;
  freezeDurationSec: number;
  scanned: boolean;
}> {
  if (!filePath || !fs.existsSync(filePath) || trimEndSec <= 0.5) {
    return Promise.resolve({
      blackDurationSec: 0,
      blackStartSec: null,
      freezeDurationSec: 0,
      scanned: false,
    });
  }

  const seekSec = Math.max(0, Math.round((trimEndSec - 1.2) * 100) / 100);
  const windowDur = Math.max(0.4, Math.min(1.25, Math.round((trimEndSec - seekSec + 0.05) * 100) / 100));

  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ blackDurationSec: 0, blackStartSec: null, freezeDurationSec: 0, scanned: false });
      return;
    }
    let settled = false;
    let stderr = "";
    const proc = spawn(
      resolveFfmpegPath(),
      [
        "-v",
        "info",
        "-ss",
        String(seekSec),
        "-t",
        String(windowDur),
        "-i",
        filePath,
        "-vf",
        "blackdetect=d=0.35:pix_th=0.10,freezedetect=n=-50dB:d=0.6",
        "-an",
        "-f",
        "null",
        "-",
      ],
      { windowsHide: true },
    );

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (!ok) {
        resolve({ blackDurationSec: 0, blackStartSec: null, freezeDurationSec: 0, scanned: false });
        return;
      }
      let blackDurationSec = 0;
      let blackStartSec: number | null = null;
      let freezeDurationSec = 0;

      for (const m of stderr.matchAll(
        /black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g,
      )) {
        const bStart = Number(m[1]);
        const bDur = Number(m[3]);
        if (Number.isFinite(bDur) && bDur > blackDurationSec) {
          blackDurationSec = Math.round(bDur * 100) / 100;
          blackStartSec = Math.round((seekSec + bStart) * 100) / 100;
        }
      }
      for (const m of stderr.matchAll(/freeze_duration:\s*(\d+(?:\.\d+)?)/g)) {
        const fDur = Number(m[1]);
        if (Number.isFinite(fDur) && fDur > freezeDurationSec) {
          freezeDurationSec = Math.round(fDur * 100) / 100;
        }
      }
      resolve({ blackDurationSec, blackStartSec, freezeDurationSec, scanned: true });
    };

    const onAbort = () => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(false);
    }, 4_000);

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 32_768) stderr = stderr.slice(-16_384);
    });
    proc.on("error", () => finish(false));
    proc.on("close", (code) => finish(code === 0));
  });
}

function refineCutInAudioSilence(
  targetSec: number,
  audioEp: EpisodeAudioIndex | undefined,
  minSec: number,
  maxSec: number,
): number {
  let cut = Math.min(maxSec, Math.max(minSec, targetSec));
  if (audioEp && audioEp.runs.length > 0) {
    const inside = audioEp.runs.find((r) => cut > r.absStartSec + 0.04 && cut < r.absEndSec - 0.04);
    if (inside) {
      const toEnd = inside.absEndSec + 0.04 - cut;
      const toStart = cut - (inside.absStartSec - 0.04);
      if (toEnd <= 0.25 && toEnd <= toStart) cut = inside.absEndSec + 0.04;
      else if (toStart <= 0.25) cut = inside.absStartSec - 0.04;
    }
  }
  return Math.round(Math.min(maxSec, Math.max(minSec, cut)) * 100) / 100;
}

function computeMaxAdjacentLoudnessDelta(
  clip: MashupClipDto,
  lufsBySourceId: Map<string, number | null>,
): { maxDelta: number; measuredPairs: number; worstPairLabel: string } {
  const nonOutro = clip.segments.filter((s) => s.role !== "outro");
  let maxDelta = 0;
  let measuredPairs = 0;
  let worstPairLabel = "";
  for (let i = 0; i < nonOutro.length - 1; i++) {
    const a = nonOutro[i];
    const b = nonOutro[i + 1];
    const lufsA = lufsBySourceId.get(a.sourceId);
    const lufsB = lufsBySourceId.get(b.sourceId);
    if (lufsA === null || lufsA === undefined || !Number.isFinite(lufsA)) continue;
    if (lufsB === null || lufsB === undefined || !Number.isFinite(lufsB)) continue;
    measuredPairs++;
    const effA = lufsA + a.gainDb;
    const effB = lufsB + b.gainDb;
    const delta = Math.round(Math.abs(effA - effB) * 10) / 10;
    if (delta > maxDelta) {
      maxDelta = delta;
      worstPairLabel = `${a.role}(${a.sourceId})→${b.role}(${b.sourceId})`;
    }
  }
  return { maxDelta, measuredPairs, worstPairLabel };
}

/**
 * 混剪成片全量 5 大闸门独立体检 + 自动修复：
 * 1. 换源连续性（10Hz 音轨互相关，偏差 >0.35s 自动精校；r < 0.62 自动换点或剥离换源；无法修复则拦截）
 * 2. 跨接缝重句（±4s 转写比对，检出重句自动推进起音；严峻无法规避则拦截）
 * 3. 片尾空白 / 黑屏 / 定格（音频包络尾静音 + 轻量尾部黑屏扫描，自动收紧；严峻不可修则拦截）
 * 4. 跨段响度跳变（相邻有效 LUFS 差 >2.0 dB 自动拉齐；钳位后仍 >4.5 dB 则拦截）
 * 5. 时长红线 / 水平镜像 / 片段完整性（硬违规则拦截）
 */
export async function auditAndRepairMashupClips(options: {
  clips: MashupClipDto[];
  sources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  energyVecsBySourceId?: Map<string, Float32Array>;
  hardMinSec: number;
  softUpperSec: number;
  diffs: CutMutationDiffDto[];
  checkVisualTail?: boolean;
  skipAudioDecode?: boolean;
  /** v2.3：可选传入结尾池，供多棒回退时优先选择同源高分悬念断崖尾 */
  endingsBySource?: Map<string, import("./mashup-candidate-pools").EndingCandidate[]>;
  signal?: AbortSignal;
}): Promise<{
  clips: MashupClipDto[];
  summary: BatchHealthSummaryDto;
  diffs: CutMutationDiffDto[];
}> {
  const {
    clips,
    sources,
    splicePoints,
    subtitlesBySourceId,
    audioBySourceId,
    hardMinSec,
    softUpperSec,
    diffs,
    checkVisualTail = true,
    skipAudioDecode = false,
    signal,
  } = options;

  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const lufsBySourceId = new Map<string, number | null>(
    sources.map((s) => [s.id, s.loudnessLufs ?? null]),
  );
  const energyVecs = new Map<string, Float32Array>(options.energyVecsBySourceId ?? []);

  const ensureEnergyVec = async (src: MashupSourceItemDto | undefined): Promise<Float32Array | null> => {
    if (!src) return null;
    const cached = energyVecs.get(src.id);
    if (cached) return cached;
    if (skipAudioDecode) return null;
    if (!fs.existsSync(src.filePath)) return null;
    try {
      const vec = await compute10HzEnergyVector(src.filePath, Math.min(900, src.durationSec), signal);
      energyVecs.set(src.id, vec);
      return vec;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.message === "TASK_CANCELLED")) throw err;
      // A failed decode is evidence failure. Do not cache an empty vector or
      // silently substitute the planner's precomputed correlation as a pass.
      return null;
    }
  };

  for (const clip of clips) {
    if (signal?.aborted) throw new Error("TASK_CANCELLED");
    const checks: ClipHealthCheckItemDto[] = [];

    // I8: 锁定条目完全冻结 —— 只做只读健康评估，绝不修改 segments / gainDb / trim*。
    // 复制一份深拷贝供检查使用，保证任何下游修复逻辑都触碰不到原始 locked clip。
    if (clip.locked) {
      const frozenSegments = clip.segments.map((s) => ({ ...s }));
      const frozenGains = clip.segments.map((s) => s.gainDb);
      const totalDurationSec = computeWallClockDurationSec(frozenSegments, clip.dedupRecipe.speedRatio);
      const durationCompliant = totalDurationSec >= hardMinSec - 0.5 && totalDurationSec <= softUpperSec + 0.5;
      const wasDurationBlocked = clip.durationCompliant === false || clip.health?.checks.some((c) => c.gate === "duration_bounds" && c.status === "blocked");
      const durationCheck: ClipHealthCheckItemDto = {
        gate: "duration_bounds",
        label: "时长红线",
        status: durationCompliant ? "pass" : "blocked",
        metric: `${totalDurationSec.toFixed(1)}s`,
        message: !durationCompliant
          ? `已锁定条目时长 ${totalDurationSec.toFixed(1)}s 超出目标区间，内容保持冻结但硬缺陷仍禁止导出`
          : wasDurationBlocked
            ? `当前时长 ${totalDurationSec.toFixed(1)}s 已达标，但保留此前时长红线的 blocked 记录，锁定不提供导出豁免`
            : `时长 ${totalDurationSec.toFixed(1)}s 落在 [${hardMinSec}s, ${softUpperSec}s] 区间内（已锁定条目，只读复核）`,
      };
      if (wasDurationBlocked) durationCheck.status = "blocked";
      checks.push(durationCheck);
      if (!clip.audioCheckOk || clip.audioCheckStatus === "unverified") {
        checks.push({
          gate: "audio_cut_clean",
          label: "收尾音频闸门",
          status: clip.health?.checks.find((c) => c.gate === "audio_cut_clean")?.status === "blocked" ? "blocked" : "repaired_warn",
          message: clip.audioNote || "已锁定条目音频未实测，保持原状",
        });
      }
      if (clip.health) {
        // Preserve unrelated hard defects. Locking freezes media; it never grants an export waiver.
        for (const prev of clip.health.checks) {
          if (prev.gate === "duration_bounds" || prev.gate === "audio_cut_clean") continue;
          checks.push({ ...prev });
        }
      }
      clip.health = buildHealthReport(checks);
      if (clip.segments.some((s, i) => s.gainDb !== frozenGains[i])) {
        throw new Error("锁定条目健康复核意外修改了片段增益");
      }
      continue;
    }

    // ---------------- Gate 1: Splice Continuity (all relay seams: body→body_splice & body_splice→body_splice) ----------------
    // v2.3：逐棒校验所有换源接缝。第 2 棒（4 素材 C→D）失效时，优先换点；换点不可行则「单棒回退」——
    // 直接移除坏的第 2 棒、把 C 安全延伸到无碰撞高分悬念尾，保留已验证通过的第 1 棒（B→C）。
    const audioLockedSpliceKeys = new Set<string>();
    const findRelaySeams = (): number[] => {
      const idxs: number[] = [];
      for (let i = 0; i < clip.segments.length - 1; i++) {
        const prevS = clip.segments[i];
        const nextS = clip.segments[i + 1];
        if ((prevS.role === "body" || prevS.role === "body_splice") && nextS.role === "body_splice") {
          idxs.push(i);
        }
      }
      return idxs;
    };
    /** 从下标 fromIdx 开始，移除其后所有 body_splice 段，并用主源（clip.segments[fromIdx]）安全延伸补足时长。 */
    const dropSpliceTailFrom = (spliceIdx: number, opts: { isHop2: boolean }): ClipHealthCheckItemDto | null => {
      const prev = clip.segments[spliceIdx];
      const next = clip.segments[spliceIdx + 1];
      if (!prev || !next || next.role !== "body_splice") return null;
      const srcA = sourceById.get(prev.sourceId);
      if (!srcA) return null;
      // 移除该坏棒及其后的所有 body_splice（保证结构一致性：保留前面的已验证棒）
      const tailToDrop: typeof clip.segments = [];
      for (let k = spliceIdx + 1; k < clip.segments.length && clip.segments[k].role !== "outro"; k++) {
        if (clip.segments[k].role === "body_splice") tailToDrop.push(clip.segments[k]);
      }
      const droppedIds = new Set(tailToDrop);
      const nextIdxStill = () => clip.segments.indexOf(next);
      const bridgeNext = clip.segments.find(
        (s, idx) => idx > spliceIdx && s.role === "body_splice",
      );
      const firstDropped = bridgeNext ?? next;
      const speed = clip.dedupRecipe.speedRatio;
      const otherOut = clip.segments
        .filter((s) => !droppedIds.has(s) && s !== prev)
        .reduce(
          (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / speed),
          0,
        );
      const neededBodyRaw = Math.max(25, (hardMinSec - otherOut) * speed);
      const maxBodyRaw = Math.max(neededBodyRaw, (softUpperSec - otherOut) * speed);
      const availRaw = srcA.bodyEndSec - prev.trimStartSec;
      if (availRaw < neededBodyRaw) return null;
      const droppedRawDur = tailToDrop.reduce((a, s) => a + s.durationSec, 0);
      const targetEnd = Math.min(
        srcA.bodyEndSec,
        prev.trimStartSec +
          Math.min(availRaw, Math.max(neededBodyRaw + 12, Math.min(maxBodyRaw, prev.durationSec + droppedRawDur))),
      );
      const audioA = audioBySourceId.get(srcA.id);
      const cleanEnd = refineCutInAudioSilence(
        targetEnd,
        audioA,
        prev.trimStartSec + neededBodyRaw,
        srcA.bodyEndSec,
      );
      const otherEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];
      for (const other of clips) {
        if (other === clip) continue;
        const otherLast = [...other.segments].reverse().find((s) => s.role !== "outro");
        if (!otherLast) continue;
        const otherSubs = subtitlesBySourceId.get(otherLast.sourceId) ?? [];
        const otherReal = findRealEndTextForSegment(otherLast, subtitlesBySourceId);
        const otherQuote =
          otherReal !== "悬念自然收尾"
            ? otherReal
            : otherSubs.length === 0 && other.endText
              ? other.endText
              : otherReal;
        otherEndings.push({
          sourceId: otherLast.sourceId,
          endSec: otherLast.trimEndSec,
          quote: otherQuote,
        });
      }
      const collidesWithOtherClips = (sourceId: string, endSec: number, quote: string): boolean =>
        otherEndings.some((e) => areMashupEndingsColliding({ sourceId, endSec, quote }, e));
      const candStart = prev.trimStartSec;
      // Fix Pass A：被延伸段为 body_splice 时至少保留 25s（不被下游闸门压短）
      const minExtendLen = prev.role === "body_splice" ? 25 : 15;
      const minEndForDur = candStart + Math.max(minExtendLen, (hardMinSec - 0.5 - otherOut) * speed);
      const maxEndAllowed = Math.min(
        srcA.bodyEndSec,
        candStart + Math.max(0, (softUpperSec + 0.5 - otherOut) * speed),
      );
      // Fix Pass A：补齐音频包络缺失场景（C1 同类）—— 无 20ms RMS 包络时不盲扫 1.0s 网格/音频 run，
      // 仅保留真实字幕句尾与候选池，且显式标 audioCheckStatus = "unverified"。
      const hasAudioEnv = Boolean(audioA && audioA.runs.length > 0);
      const hookSegDrop = clip.segments[0]?.role === "hook" ? clip.segments[0] : undefined;
      const hookFlashDrop = isFlashForwardHookSeg(clip, hookSegDrop, sources);
      const overlapsFlashHookDrop = (endSec: number): boolean =>
        hookFlashDrop &&
        Boolean(hookSegDrop) &&
        prev.sourceId === hookSegDrop!.sourceId &&
        prev.trimStartSec < hookSegDrop!.trimEndSec - 0.5 &&
        endSec > hookSegDrop!.trimStartSec + 0.5;
      const quoteForEnd = (endSec: number, hintQuote?: string): string => {
        const real = findRealEndTextForSegment(
          {
            ...prev,
            trimEndSec: endSec,
            durationSec: Math.round((endSec - prev.trimStartSec) * 100) / 100,
          },
          subtitlesBySourceId,
        );
        if (real !== "悬念自然收尾") return real;
        if (hintQuote && hintQuote.trim() && hintQuote.trim() !== "悬念自然收尾") {
          return hintQuote.trim().slice(0, 72);
        }
        return real;
      };
      const endingCandidates: Array<{ endSec: number; quote: string; score: number; tier: number }> = [];
      const addEndCandidate = (rawEnd: number, hintQuote: string | undefined, score: number, tier: number): void => {
        if (!Number.isFinite(rawEnd)) return;
        if (!(rawEnd > candStart + minExtendLen) || rawEnd > srcA.bodyEndSec) return;
        const snapped = snapEndingToLastSpeechRun(rawEnd, candStart + minExtendLen, srcA.bodyEndSec, audioA);
        if (!(snapped > candStart + minExtendLen) || snapped > srcA.bodyEndSec) return;
        if (overlapsFlashHookDrop(snapped)) return;
        const candTotal = otherOut + (snapped - candStart) / speed;
        if (candTotal < hardMinSec - 0.5 || candTotal > softUpperSec + 0.5) return;
        const quote = quoteForEnd(snapped, hintQuote);
        if (collidesWithOtherClips(srcA.id, snapped, quote)) return;
        if (endingCandidates.some((c) => Math.abs(c.endSec - snapped) < 0.05)) return;
        endingCandidates.push({ endSec: snapped, quote, score, tier });
      };
      for (const ce of clip.candidateEndings ?? []) {
        if (ce.sourceId !== srcA.id) continue;
        addEndCandidate(ce.endSec, ce.text, Number.isFinite(ce.score) ? ce.score : 7.5, 0);
      }
      if (options.endingsBySource) {
        for (const ec of options.endingsBySource.get(srcA.id) ?? []) {
          addEndCandidate(ec.endSec, ec.quote, Number.isFinite(ec.score) ? ec.score : 7.5, 0);
        }
      }
      for (const l of subtitlesBySourceId.get(srcA.id) ?? []) {
        addEndCandidate(l.absEndSec + 0.25, l.text, 7.0, 1);
      }
      if (hasAudioEnv && audioA) {
        for (const r of audioA.runs) addEndCandidate(r.absEndSec + 0.28, undefined, 7.2, 1);
        for (let t = Math.min(maxEndAllowed, srcA.bodyEndSec); t >= minEndForDur; t -= 1.0) {
          const refined = refineCutInAudioSilence(t, audioA, minEndForDur, srcA.bodyEndSec);
          addEndCandidate(refined, undefined, 6.5, 2);
        }
      }
      // 无音频包络（C1 同类）：绝不盲扫 1.0s 网格/音频 run，只保留候选池、真实字幕句尾与按目标时长算出的单次延伸终点；
      // 选中后显式标 audioCheckStatus="unverified"（下方处理）。
      addEndCandidate(cleanEnd, undefined, 7.4, 0);
      const preferNearest = endingCandidates.every((c) => c.tier >= 1);
      endingCandidates.sort((a, b) => {
        if (!preferNearest) {
          if (a.tier !== b.tier) return a.tier - b.tier;
          if (b.score !== a.score) return b.score - a.score;
          return Math.abs(a.endSec - cleanEnd) - Math.abs(b.endSec - cleanEnd);
        }
        const distDiff = Math.abs(a.endSec - cleanEnd) - Math.abs(b.endSec - cleanEnd);
        if (Math.abs(distDiff) > 0.01) return distDiff;
        if (a.tier !== b.tier) return a.tier - b.tier;
        return b.score - a.score;
      });
      const chosenEndCandidate = endingCandidates[0];
      if (!chosenEndCandidate) return null;
      const chosenEnd = chosenEndCandidate.endSec;
      const chosenQuote = chosenEndCandidate.quote;
      if (!hasAudioEnv && (chosenEnd < candStart + minExtendLen || overlapsFlashHookDrop(chosenEnd))) return null;
      if (chosenEnd < candStart + minExtendLen) return null;
      const beforeDesc = `${prev.sourceId}+${firstDropped.sourceId}`;
      invalidateMashupClipAudioEvidence(clip, "raw PCM evidence invalidated by single-source splice-tail fallback");
      prev.trimEndSec = chosenEnd;
      prev.durationSec = Math.round((chosenEnd - prev.trimStartSec) * 100) / 100;
      // 从后往前移除该棒及其后的全部 body_splice 段
      for (let k = clip.segments.length - 1; k > spliceIdx; k--) {
        if (clip.segments[k].role === "body_splice") clip.segments.splice(k, 1);
      }
      void nextIdxStill;
      const keptBodyIds: string[] = [];
      for (const s of clip.segments) {
        if ((s.role === "body" || s.role === "body_splice") && !keptBodyIds.includes(s.sourceId)) {
          keptBodyIds.push(s.sourceId);
        }
      }
      clip.bodySourceIds = keptBodyIds;
      clip.midSpliceCount = clip.segments.filter((s) => s.role === "body_splice").length;
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      const refreshedEnd = findRealEndTextForSegment(prev, subtitlesBySourceId);
      clip.endText = refreshedEnd !== "悬念自然收尾" ? refreshedEnd : chosenQuote;
      // Fix Pass A：删除已移除源（如 4 素材的 D）在 candidateEndings 中的过期项，只保留延伸主源
      const keptSourceIds = new Set(keptBodyIds);
      clip.candidateEndings = clip.candidateEndings
        ?.filter((ce) => keptSourceIds.has(ce.sourceId))
        .map((ce) =>
          ce.sourceId === srcA.id
            ? { ...ce, resultingTotalSec: Math.round((otherOut + (ce.endSec - candStart) / speed) * 100) / 100 }
            : ce,
        );
      if (!hasAudioEnv) {
        clip.audioCheckOk = false;
        clip.audioCheckStatus = "unverified";
        clip.audioNote =
          "缺少音频包络缓存，未能按 20ms RMS 实测收尾静音（已仅按真实字幕句尾/候选池延伸，请人工试听确认）";
      }
      diffs.push({
        round: "oracle_repair",
        clipNo: clip.no,
        field: "midSplice",
        beforeValue: opts.isHop2 ? `${prev.sourceId}→${firstDropped.sourceId}（第2棒）` : beforeDesc,
        afterValue: `${prev.sourceId}(0-${chosenEnd.toFixed(1)}s ${opts.isHop2 ? "单棒回退" : "单源连续"})`,
        reason: opts.isHop2
          ? `第 2 棒接力（${prev.sourceId}→${firstDropped.sourceId}）连续性校验失败，已单棒回退：移除坏棒并保留已验证第 1 棒，${prev.sourceId} 安全延伸至无碰撞高分悬念尾`
          : `换源点连续性校验失败，已自动移除问题换源并改用主源连续延伸`,
      });
      return {
        gate: "splice_continuity",
        label: opts.isHop2 ? "换源连续性（第2棒）" : "换源连续性",
        status: "repaired_warn",
        metric: opts.isHop2 ? `${prev.sourceId}→${firstDropped.sourceId} 不连贯→已单棒回退` : "连续性失败→已移除换源",
        message: opts.isHop2
          ? `第 2 棒接力 ${prev.sourceId}→${firstDropped.sourceId} 剧情/音轨连续性不通过，已自动单棒回退为 3 源结构并保留第 1 棒，${prev.sourceId} 延伸至 ${chosenEnd.toFixed(1)}s`
          : `原换源点连续性不通过（下一句剧情不连贯），已自动移除并改为单源连续正片`,
        autoRepaired: true,
        repairDetail: opts.isHop2 ? `单棒回退：移除 ${firstDropped.sourceId}` : `移除 ${firstDropped.sourceId} 接力`,
      };
    };

    const relaySeamIdxs = findRelaySeams();
    for (let seamPos = 0; seamPos < relaySeamIdxs.length; seamPos++) {
      // 因前序修复可能改变 segments 下标，按角色重新定位
      const liveIdxs = findRelaySeams();
      if (seamPos >= liveIdxs.length) break;
      const spliceIdx = liveIdxs[seamPos];
      const prev = clip.segments[spliceIdx];
      const next = clip.segments[spliceIdx + 1];
      const isHop2Seam = seamPos >= 1 || prev.role === "body_splice";
      if (!prev || !next) continue;
      const srcA = sourceById.get(prev.sourceId);
      const srcB = sourceById.get(next.sourceId);
      const slope =
        srcA && srcB && srcA.relativeSpeedRatio && srcB.relativeSpeedRatio
          ? srcB.relativeSpeedRatio / srcA.relativeSpeedRatio
          : 1.0;

      const matchedSp = splicePoints.find(
        (sp) =>
          (sp.sourceIdA === prev.sourceId &&
            sp.sourceIdB === next.sourceId &&
            Math.abs(sp.timeA - prev.trimEndSec) <= 3.0) ||
          (sp.sourceIdB === prev.sourceId &&
            sp.sourceIdA === next.sourceId &&
            Math.abs(sp.timeB - prev.trimEndSec) <= 3.0),
      );

      // 独立剧情连贯校验：切点前后必须是同一句台词，且 B 源切点后的下一句必须接上 A 源原本的下一句，
      // 绝不能只看 10Hz 能量包络（对白节奏相似会让跳到很后面的台词也拿到高分）。
      const continuityAt = (cutA: number, cutB: number, matchedText?: string) =>
        evaluateSpliceContinuity({
          sourceAId: prev.sourceId,
          cutA,
          sourceBId: next.sourceId,
          cutB,
          matchedText: matchedText ?? matchedSp?.matchedText,
          subtitlesBySourceId,
        });
      const currentContinuity = continuityAt(prev.trimEndSec, next.trimStartSec);
      // C2: 同源倒叙前贴保护 —— 换点/重对齐后的主源/接力段不得把播放区间推进倒叙前贴区间（否则画面/台词重播）
      const hookSegOracle = clip.segments[0]?.role === "hook" ? clip.segments[0] : undefined;
      const hookFlashOracle = isFlashForwardHookSeg(clip, hookSegOracle, sources);
      const overlapsFlashHook = (sid: string, s0: number, s1: number): boolean =>
        hookFlashOracle &&
        Boolean(hookSegOracle) &&
        sid === hookSegOracle!.sourceId &&
        s0 < hookSegOracle!.trimEndSec - 0.5 &&
        s1 > hookSegOracle!.trimStartSec + 0.5;

      const vecA = await ensureEnergyVec(srcA);
      const vecB = await ensureEnergyVec(srcB);
      const hasVecs = Boolean(vecA && vecA.length >= 40 && vecB && vecB.length >= 40);

      let spliceCheck: ClipHealthCheckItemDto | null = null;
      let measuredPeakR = 0;
      let measuredErrSec = 0;
      if (hasVecs && vecA && vecB) {
        // 实测倍速倍率在换源反向上存在歧义（倍速漂移判定方向相反），先按 srcB/srcA，偏移过大时再试倒数倍率取更贴合者
        let audioMatch = verifyAndAlignSpliceAudio(
          vecA,
          vecB,
          prev.trimEndSec,
          next.trimStartSec,
          slope,
        );
        if (
          audioMatch &&
          Math.abs(audioMatch.alignedB - next.trimStartSec) > 0.35 &&
          Math.abs(slope - 1) > 1e-6
        ) {
          const altMatch = verifyAndAlignSpliceAudio(
            vecA,
            vecB,
            prev.trimEndSec,
            next.trimStartSec,
            1 / slope,
          );
          if (
            altMatch &&
            altMatch.peakR >= 0.62 &&
            altMatch.peakR >= audioMatch.peakR - 0.05 &&
            Math.abs(altMatch.alignedB - next.trimStartSec) <
              Math.abs(audioMatch.alignedB - next.trimStartSec)
          ) {
            audioMatch = altMatch;
          }
        }
        const peakR = audioMatch?.peakR ?? 0;
        const alignedB = audioMatch?.alignedB ?? next.trimStartSec;
        const errSec = Math.round(Math.abs(alignedB - next.trimStartSec) * 100) / 100;
        measuredPeakR = peakR;
        measuredErrSec = errSec;

        if (audioMatch && peakR >= 0.62 && errSec <= 0.35 &&
          (currentContinuity.status === "verified" || currentContinuity.status === "insufficient_evidence")) {
          if (peakR >= 0.70 && errSec <= 0.30) {
            audioLockedSpliceKeys.add(`${prev.sourceId}@${next.sourceId}@${prev.trimEndSec.toFixed(2)}`);
          }
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "pass",
            metric: `r=${peakR.toFixed(2)}, Δ=${errSec.toFixed(2)}s`,
            message: currentContinuity.status === "verified"
              ? `10Hz 音轨互相关 + 下一句剧情连贯双通过（r=${peakR.toFixed(2)}，误差 ${errSec.toFixed(2)}s ≤ 0.35s）`
              : `10Hz 音轨通过（无字幕索引，文本连续性未验证；r=${peakR.toFixed(2)}，误差 ${errSec.toFixed(2)}s）`,
          };
        } else if (
          audioMatch &&
          peakR >= 0.62 &&
          errSec > 0.35 &&
          errSec <= 4.5 &&
          srcB &&
          alignedB >= srcB.bodyStartSec &&
          alignedB <= srcB.bodyEndSec - 10 &&
          next.trimEndSec - alignedB >= 10
        ) {
          const oldStart = next.trimStartSec;
          const prevDur = next.durationSec;
          const refined = refineCutInAudioSilence(
            alignedB,
            audioBySourceId.get(next.sourceId),
            srcB.bodyStartSec,
            next.trimEndSec - 10,
          );
          const refinedContinuity = continuityAt(prev.trimEndSec, refined);
          if (refinedContinuity.ok && !overlapsFlashHook(prev.sourceId, prev.trimStartSec, prev.trimEndSec) && !overlapsFlashHook(next.sourceId, refined, next.trimEndSec)) {
            const candidateDur = Math.round((next.trimEndSec - refined) * 100) / 100;
            next.trimStartSec = refined;
            next.durationSec = candidateDur;
            const nextTotal = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            if (nextTotal >= hardMinSec - 0.5 && nextTotal <= softUpperSec + 0.5) {
              clip.totalDurationSec = nextTotal;
              audioLockedSpliceKeys.add(`${prev.sourceId}@${next.sourceId}@${prev.trimEndSec.toFixed(2)}`);
              diffs.push({
                round: "oracle_repair",
                clipNo: clip.no,
                field: "startAbsSec",
                beforeValue: `${next.sourceId}@${oldStart.toFixed(2)}s`,
                afterValue: `${next.sourceId}@${refined.toFixed(2)}s`,
                reason: `体检官检测到换源切点偏移 ${errSec.toFixed(2)}s（r=${peakR.toFixed(2)}），已按音轨波形自动重对齐`,
              });
              spliceCheck = {
                gate: "splice_continuity",
                label: "换源连续性",
                status: "repaired_warn",
                metric: `r=${peakR.toFixed(2)}, 原Δ=${errSec.toFixed(2)}s→已对齐`,
                message: `换源切点原偏移 ${errSec.toFixed(2)}s，已自动按音轨重对齐至 ${refined.toFixed(2)}s`,
                autoRepaired: true,
                repairDetail: `${oldStart.toFixed(2)}s → ${refined.toFixed(2)}s`,
              };
            } else {
              next.trimStartSec = oldStart;
              next.durationSec = prevDur;
            }
          }
        }

      } else if (matchedSp) {
        if (matchedSp.compatible === false || (matchedSp.audioCorr !== undefined && matchedSp.audioCorr < 0.62)) {
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "blocked",
            metric: matchedSp.audioCorr !== undefined ? `r=${matchedSp.audioCorr.toFixed(2)}` : "不兼容",
            message: matchedSp.incompatReason || "换源点未通过兼容性校验",
          };
        } else if (matchedSp.audioCorr !== undefined && currentContinuity.status === "verified") {
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "pass",
            metric: `r=${matchedSp.audioCorr.toFixed(2)}`,
            message: "预计算音轨互相关 + 下一句剧情连贯双通过",
          };
        } else if (matchedSp.audioCorr !== undefined && currentContinuity.status === "insufficient_evidence") {
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "repaired_warn",
            metric: `r=${matchedSp.audioCorr.toFixed(2)}`,
            message: "预计算音轨通过，但文本连续性未验证（缺少字幕锚点或字幕索引）",
          };
        }
      } else if (currentContinuity.ok) {
        const prevSpliceCheck = skipAudioDecode
          ? clip.health?.checks.find((c) => c.gate === "splice_continuity")
          : undefined;
        spliceCheck = prevSpliceCheck ?? {
          gate: "splice_continuity",
          label: "换源连续性",
          status: "repaired_warn",
          metric: "未匹配预计算点",
          message: "无可用 10Hz 音轨索引复核该换源点，建议先点「看换源衔接」人工确认",
        };
      }

      // 音轨不连续或字幕证明「下一句不衔接」时：先尝试换成其它剧情连续兼容点，再尝试拆掉换源由主源延伸，最后才拦截。
      // 该分支同时覆盖「无 10Hz 音轨索引但预计算点/字幕暴露跳剧情」的场景，绝不给异常跨度拼接 100 分放行。
      if (!spliceCheck) {
        const repairPeakR = measuredPeakR;
        const repairErrSec = measuredErrSec;
        const altSp = splicePoints
          .filter((sp) => {
            if (!sp.compatible) return false;
            const isAB = sp.sourceIdA === prev.sourceId && sp.sourceIdB === next.sourceId;
            const isBA = sp.sourceIdB === prev.sourceId && sp.sourceIdA === next.sourceId;
            if (!isAB && !isBA) return false;
            const tA = isAB ? sp.timeA : sp.timeB;
            const tB = isAB ? sp.timeB : sp.timeA;
            if (Math.abs(tA - prev.trimEndSec) < 2.0) return false;
            // Fix Pass A（Round 2 · Important #2）：换点后两侧接力段都必须 >= 25s，绝不把 3/4 素材接力段压到 25s 以下
            if (tA - prev.trimStartSec < 25 || next.trimEndSec - tB < 25) return false;
            if (!continuityAt(tA, tB, sp.matchedText).ok) return false;
            if (overlapsFlashHook(prev.sourceId, prev.trimStartSec, tA)) return false;
            if (overlapsFlashHook(next.sourceId, tB, next.trimEndSec)) return false;
            const newRaw =
              clip.segments.reduce((acc, s, idx) => {
                if (s.role === "outro") return acc;
                if (idx === spliceIdx) return acc + (tA - prev.trimStartSec);
                if (idx === spliceIdx + 1) return acc + (next.trimEndSec - tB);
                return acc + s.durationSec;
              }, 0) / clip.dedupRecipe.speedRatio +
              clip.segments.filter((s) => s.role === "outro").reduce((a, s) => a + s.durationSec, 0);
            return newRaw >= hardMinSec - 0.5 && newRaw <= softUpperSec + 0.5;
          })
          .sort((a, b) => (b.audioCorr ?? 0) - (a.audioCorr ?? 0))[0];

        if (altSp) {
          const isAB = altSp.sourceIdA === prev.sourceId;
          const newCutA = isAB ? altSp.timeA : altSp.timeB;
          const newCutB = isAB ? altSp.timeB : altSp.timeA;
          const beforeStr = `${prev.sourceId}@${prev.trimEndSec.toFixed(2)}s→${next.sourceId}@${next.trimStartSec.toFixed(2)}s`;
          prev.trimEndSec = newCutA;
          prev.durationSec = Math.round((newCutA - prev.trimStartSec) * 100) / 100;
          next.trimStartSec = newCutB;
          next.durationSec = Math.round((next.trimEndSec - newCutB) * 100) / 100;
          clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
          diffs.push({
            round: "oracle_repair",
            clipNo: clip.no,
            field: "midSplice",
            beforeValue: beforeStr,
            afterValue: `${prev.sourceId}@${newCutA.toFixed(2)}s→${next.sourceId}@${newCutB.toFixed(2)}s`,
            reason: currentContinuity.ok
              ? `原换源点音轨不连续（r=${repairPeakR.toFixed(2)}），体检官自动切换至兼容换源点（${altSp.audioCorr !== undefined ? `r=${altSp.audioCorr.toFixed(2)}` : "音轨未实测"}）`
              : `原换源点剧情不连贯（${currentContinuity.reason}），体检官自动切换至剧情连续且音轨兼容的换源点`,
          });
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "repaired_warn",
            metric: altSp.audioCorr !== undefined ? `已换点 r=${altSp.audioCorr.toFixed(2)}` : "已换点（音轨未实测）",
            message: currentContinuity.ok
              ? `原换源点音轨不连续（r=${repairPeakR.toFixed(2)}），已自动替换为已验证兼容换源点${altSp.audioCorr !== undefined ? `（r=${altSp.audioCorr.toFixed(2)}）` : "（新点音轨未实测，建议试听确认）"}`
              : `原换源点剧情不连贯（${currentContinuity.reason}），已自动替换为剧情连续换源点${altSp.audioCorr !== undefined ? `，音轨 r=${altSp.audioCorr.toFixed(2)}` : "（音轨未实测）"}`,
            autoRepaired: true,
            repairDetail: `切换至 ${newCutA.toFixed(1)}s→${newCutB.toFixed(1)}s`,
          };
        } else if (srcA) {
          // 通用单源/单棒回退：保留前面已验证的棒，移除坏棒及其后的 body_splice，主源安全延伸至无碰撞高分悬念尾
          spliceCheck = dropSpliceTailFrom(spliceIdx, { isHop2: isHop2Seam });
        }
        if (!spliceCheck) {
          spliceCheck = {
            gate: "splice_continuity",
            label: "换源连续性",
            status: "blocked",
            metric: currentContinuity.ok
              ? `r=${repairPeakR.toFixed(2)}, Δ=${repairErrSec.toFixed(2)}s`
              : "剧情不连贯",
            message: currentContinuity.ok
              ? `换源点音轨不连续（r=${repairPeakR.toFixed(2)} < 0.62 或偏移 ${repairErrSec.toFixed(2)}s），且主源不足以单源补足时长`
              : `换源后下一句剧情不连贯（${currentContinuity.reason}），且主源不足以单源补足时长`,
          };
        }
      }

      checks.push(spliceCheck);
    }

    // ---------------- Gate 1.5: Hook Authenticity (true pre-roll vs mid/late ordinary excerpt) ----------------
    // 记录 Gate 1.5 是否核实该片中摘取前贴具备真实爆点（供后续桥接对旧会话区间启发式做佐证）
    let hookExcerptVettedFlash = false;
    const hookSeg = clip.segments[0]?.role === "hook" ? clip.segments[0] : undefined;
    if (hookSeg) {
      const hookSrc = sourceById.get(hookSeg.sourceId);
      const hookSubs = subtitlesBySourceId.get(hookSeg.sourceId) ?? [];
      const overlapsBody = clip.segments.some(
        (s) =>
          s !== hookSeg &&
          s.role !== "outro" &&
          s.sourceId === hookSeg.sourceId &&
          s.trimStartSec < hookSeg.trimEndSec - 0.5 &&
          s.trimEndSec > hookSeg.trimStartSec + 0.5,
      );
      const isOpeningPreRoll =
        Boolean(
          hookSrc &&
            hookSrc.hasDistinctHook &&
            // M4: 兼容 AI 合法非零 hookStart，只要落在 [0, max(hookEndSec, 2) + 1.5] 且 hookOrigin 标记为 opening_pre_roll/asset_bank
            (hookSeg.trimStartSec <= 1.0 || clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank") &&
            hookSeg.trimStartSec >= 0 &&
            hookSeg.trimEndSec <= Math.max(hookSrc.hookEndSec, 2) + 1.5,
        ) || hookSeg.sourceId.startsWith("bank_");
      const isSourceOpeningFallback =
        hookSeg.trimStartSec <= 1.0 && !hookSrc?.hasDistinctHook;
      let hookStatus: ClipHealthStatus = "pass";
      let hookMetric = `${hookSeg.trimStartSec.toFixed(1)}-${hookSeg.trimEndSec.toFixed(1)}s`;
      let hookMsg = "片头独立前贴 / 原片开场前贴";
      if (overlapsBody) {
        hookStatus = "blocked";
        hookMetric = `与正片重叠 @${hookSeg.trimStartSec.toFixed(1)}s`;
        hookMsg = "前贴与正片/顺延接力使用了同一段素材区间，成片会重复播放同一画面与台词";
      } else if (!isOpeningPreRoll && !isSourceOpeningFallback) {
        // Mid-excerpt (including 10-36s range) must pass salience check
        const excerptLines = hookSubs.filter(
          (l) =>
            l.absEndSec >= hookSeg.trimStartSec - 0.25 &&
            l.absStartSec <= hookSeg.trimEndSec + 0.25 &&
            l.absEndSec - l.absStartSec <= 4.8,
        );
        if (hookSubs.length > 0) {
          if (excerptLines.length === 0) {
            hookStatus = "repaired_warn";
            hookMetric = `片中摘取 @${hookSeg.trimStartSec.toFixed(1)}s`;
            hookMsg = "前贴取自原片中后段且区间内无台词支撑，疑似误选普通画面，建议更换前贴";
          } else {
            const salience = scoreHookExcerptSalience(excerptLines.map((l) => l.text).join(" "));
            hookMetric = `片中倒叙 @${hookSeg.trimStartSec.toFixed(1)}s · 爆点 ${salience.score.toFixed(1)}`;
            if (salience.score < 1.2 || salience.strongHits === 0) {
              hookStatus = "repaired_warn";
              hookMsg = "前贴取自原片中后段普通台词，未达到爆点前贴标准，建议更换为片头独立前贴或强冲突倒叙";
            } else {
              hookExcerptVettedFlash = true;
              hookMsg = "剧内高能倒叙前贴（已通过爆点强度校验）";
            }
          }
        } else {
          // C4: 片中摘取在无字幕索引可复核爆点强度时，绝不能给 pass / 100！
          hookStatus = "repaired_warn";
          hookMsg = "片中摘取前贴（无字幕索引可复核爆点强度，证据不足，建议人工复核确认是高冲突倒叙而非普通中段画面）";
        }
      } else if (isSourceOpeningFallback && !isOpeningPreRoll) {
        hookMsg = "原片开场兜底（未识别到独立片头前贴）";
      }
      checks.push({
        gate: "source_integrity",
        label: "前贴来源",
        status: hookStatus,
        metric: hookMetric,
        message: hookMsg,
      });

      const bridge = clip.hookToBodyBridge;
      if (isRejectedHookToBodyBridge(bridge)) {
        const rejectedBridge = bridge!;
        checks.push({
          gate: "source_integrity",
          label: "前贴→正片衔接",
          status: "blocked",
          metric: rejectedBridge.label,
          message: `${rejectedBridge.detail}${rejectedBridge.riskNote ? `（${rejectedBridge.riskNote}）` : ""}，禁止保存导出`,
        });
      } else if (bridge?.relation === "unverified_fallback" || bridge?.riskNote) {
        checks.push({
          gate: "source_integrity",
          label: "前贴→正片衔接",
          status: "repaired_warn",
          metric: bridge?.label ?? "桥接未验证",
          message: `${bridge?.detail ?? "桥接证据不足"}${bridge?.riskNote ? `（${bridge.riskNote}）` : ""}`,
        });
      }

      // Hook → Body coherence check
      const bodySegForCoherence = clip.segments.find((s) => s.role === "body");
      if (bodySegForCoherence && hookSeg) {
        const bodySrc = sourceById.get(bodySegForCoherence.sourceId);
        const bodySubsForCoherence = subtitlesBySourceId.get(bodySegForCoherence.sourceId) ?? [];
        const bodyOpeningText = bodySubsForCoherence
          .filter((l) => l.absStartSec >= bodySegForCoherence.trimStartSec - 0.3 && l.absStartSec <= bodySegForCoherence.trimStartSec + 15)
          .map((l) => l.text)
          .join(" ");
        const hookTextForCoherence = hookSubs
          .filter((l) => l.absStartSec >= hookSeg.trimStartSec - 0.2 && l.absEndSec <= hookSeg.trimEndSec + 0.2)
          .map((l) => l.text)
          .join(" ");

        const isCrossSource = hookSeg.sourceId !== bodySegForCoherence.sourceId;
        const overlapRatio = textOverlapRatio(hookTextForCoherence, bodyOpeningText);
        // Staggered mid entry: either body source has its own pre-roll (bodyStartSec > 2) and we're
        // starting well after it, OR the body segment starts >20s into the source (long compilation
        // with no pre-roll being cut to mid-section). Small trims (e.g. 8s from a 0-start source) are normal.
        const isStaggeredMidEntry = Boolean(
          bodySrc && (
            (bodySrc.bodyStartSec > 2 && bodySegForCoherence.trimStartSec > bodySrc.bodyStartSec + 5) ||
            bodySegForCoherence.trimStartSec > bodySrc.bodyStartSec + 20
          ),
        );
        const isTruePreRoll = Boolean(
          hookSrc && hookSrc.hasDistinctHook &&
          (hookSeg.trimStartSec <= 1.0 || clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank") &&
          hookSeg.trimEndSec <= Math.max(hookSrc.hookEndSec, 2) + 1.5,
        ) || hookSeg.sourceId.startsWith("bank_");

        if (isCrossSource && overlapRatio >= 0.65) {
          checks.push({
            gate: "source_integrity",
            label: "前贴→正片衔接",
            status: "repaired_warn",
            metric: `跨源重叠 ${(overlapRatio * 100).toFixed(0)}%`,
            message: "跨源前贴与正片开头台词高度重叠，建议试看确认衔接是否自然",
          });
        } else if (isTruePreRoll && isStaggeredMidEntry && !clip.hookOrigin?.includes("flash_forward")) {
          checks.push({
            gate: "source_integrity",
            label: "前贴→正片衔接",
            status: "repaired_warn",
            metric: `错峰切入 @${bodySegForCoherence.trimStartSec.toFixed(1)}s`,
            message: "片头前贴直接切入正片中段起播，可能缺少前情铺垫，建议试看确认",
          });
        }
      }
    }

    // ---------------- Gate 2: Cross-Seam Repeat Sentence ----------------
    let seamRepeatFound = false;
    let seamRepaired = false;
    let seamBlocked = false;
    let seamMessage = "相邻片段接缝未发现跨切点重句";
    let seamSample = "";

    for (let i = 0; i < clip.segments.length - 1; i++) {
      const prev = clip.segments[i];
      const next = clip.segments[i + 1];
      if (next.role === "outro") continue;
      if (isSameSourceAtomicHookBodySeam(prev, next)) {
        const oldBoundary = prev.trimEndSec;
        const oldBodyStart = next.trimStartSec;
        const repair = repairSameSourceAtomicSeam({
          prev, next, audio: audioBySourceId.get(prev.sourceId),
        });
        if (repair.changed) {
          seamRepeatFound = true;
          seamRepaired = true;
          seamMessage = repair.reason;
          diffs.push({
            round: "oracle_repair", clipNo: clip.no, field: "endAbsSec",
            beforeValue: `hook ${oldBoundary.toFixed(2)}s / body ${oldBodyStart.toFixed(2)}s`,
            afterValue: `同源原子边界 ${repair.boundarySec.toFixed(2)}s`,
            reason: repair.reason,
          });
          clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
        }
        continue;
      }
      const isMidSplice =
        (prev.role === "body" || prev.role === "body_splice") && next.role === "body_splice";
      // Trust raw 10Hz audio waveform alignment as ground truth on audio-locked mid-splices:
      // never let lagging Whisper end-timestamps push a verified waveform match off its peak!
      if (isMidSplice && audioLockedSpliceKeys.has(`${prev.sourceId}@${next.sourceId}@${prev.trimEndSec.toFixed(2)}`)) continue;

      const isHookToBodySeam = prev.role === "hook" && next.role === "body" && !isMidSplice;
      const prevSubs = (subtitlesBySourceId.get(prev.sourceId) ?? [])
        .filter(
          (l) =>
            l.absEndSec >= prev.trimEndSec - 4.0 &&
            (isMidSplice
              ? isPlayedSpliceLine(l, prev.trimEndSec)
              : isHookToBodySeam
                ? l.absStartSec < prev.trimEndSec
                : l.absStartSec <= prev.trimEndSec + 0.3),
        )
        .slice(-2);

      const getNextHead = (startSec: number) =>
        (subtitlesBySourceId.get(next.sourceId) ?? [])
          .filter(
            (l) =>
              l.absEndSec >= startSec - 0.2 &&
              l.absStartSec <= startSec + 4.0 &&
              (l.absStartSec + l.absEndSec) / 2 >= startSec + 0.15 &&
              (!isMidSplice ||
                (l.absEndSec - l.absStartSec <= 4.5 &&
                  l.absStartSec >= startSec - 0.15 &&
                  (l.absStartSec + l.absEndSec) / 2 >= startSec + 0.25)),
          )
          .slice(0, 3);

      const nextHead = getNextHead(next.trimStartSec);
      let lastOverlapEnd = -1;
      let worstOverlapRatio = 0;
      let firstNonOverlapLine: import("./subtitle-extractor").SubtitleLine | undefined;
      // Only a contiguous repeat prefix may be removed; never swallow a unique line between repeats.
      const repeatFn = isHookToBodySeam ? hookBodyLinesRepeat : linesRepeatEachOther;
      for (const nl of nextHead) {
        if (isMidSplice && nl.absStartSec > next.trimStartSec + 1.0 && lastOverlapEnd < 0) break;
        const repeated = prevSubs.some((pl) => {
          if (!repeatFn(pl.text, nl.text)) return false;
          worstOverlapRatio = Math.max(worstOverlapRatio, textOverlapRatio(pl.text, nl.text));
          return true;
        });
        if (repeated) {
          lastOverlapEnd = Math.max(lastOverlapEnd, nl.absEndSec);
          seamSample = nl.text.slice(0, 22);
        } else if (lastOverlapEnd > 0) {
          firstNonOverlapLine = nl;
          break;
        }
      }

      if (lastOverlapEnd > 0) {
        seamRepeatFound = true;
        const candidateFloor = lastOverlapEnd + 0.06;
        let snapped = candidateFloor;
        const audioNext = audioBySourceId.get(next.sourceId);
        if (audioNext && audioNext.runs.length > 0) {
          const afterRun = audioNext.runs.find((r) => r.absStartSec >= candidateFloor - 0.04);
          if (afterRun && afterRun.absStartSec - candidateFloor <= (isMidSplice ? 1.5 : 4.0)) {
            snapped = Math.max(candidateFloor, afterRun.absStartSec - 0.04);
          }
        }
        const maxAdvance = isMidSplice ? 2.5 : 5.5;
        const nextDur = Math.round((next.trimEndSec - snapped) * 100) / 100;
        const shrinkOut = (snapped - next.trimStartSec) / clip.dedupRecipe.speedRatio;
        const newTotal = clip.totalDurationSec - shrinkOut;
        // Fix Pass A：接力正片段（body_splice）原段 >=25s 时，推进后安全下限保持 25s
        const minNextDur =
          next.role === "body_splice" && next.trimEndSec - next.trimStartSec >= 25 ? 25 : 10;
        if (
          snapped > next.trimStartSec + 0.05 &&
          snapped - next.trimStartSec <= maxAdvance &&
          nextDur >= minNextDur &&
          newTotal >= hardMinSec - 0.5
        ) {
          const oldStart = next.trimStartSec;
          const oldDur = next.durationSec;
          next.trimStartSec = Math.round(snapped * 100) / 100;
          next.durationSec = Math.round((next.trimEndSec - next.trimStartSec) * 100) / 100;
          const recheckedHead = getNextHead(next.trimStartSec);
          const firstLinePreserved = !firstNonOverlapLine || recheckedHead.some(
            (line) => Math.abs(line.absStartSec - firstNonOverlapLine.absStartSec) < 0.01 &&
              line.text === firstNonOverlapLine.text,
          );
          const nextAudio = audioBySourceId.get(next.sourceId);
          const startsInSpeech = nextAudio?.runs.some(
            (r) => r.absStartSec < next.trimStartSec - 0.05 && next.trimStartSec < r.absEndSec - 0.04,
          ) ?? false;
          if (!firstLinePreserved || startsInSpeech) {
            next.trimStartSec = oldStart;
            next.durationSec = oldDur;
            seamMessage = !firstLinePreserved
              ? `重句修复复读发现首个新剧情句「${firstNonOverlapLine?.text.slice(0, 20) ?? ""}」被吞，已回滚`
              : "重句修复后起点仍落在活跃人声中段，已回滚并保留人工复核";
          } else {
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            seamRepaired = true;
            seamMessage = `接缝重句「${seamSample}」已自动推进至 ${next.trimStartSec.toFixed(2)}s 起音${firstNonOverlapLine ? "，首个新剧情句已复读保留" : ""}`;
            diffs.push({
              round: "oracle_repair",
              clipNo: clip.no,
              field: "startAbsSec",
              beforeValue: `${next.sourceId}@${oldStart.toFixed(2)}s`,
              afterValue: `${next.sourceId}@${next.trimStartSec.toFixed(2)}s`,
              reason: `体检官消除连续前缀重句（「${seamSample}」），首个新剧情句复读通过`,
            });
          }
        } else if (
          !isMidSplice &&
          snapped > next.trimStartSec + 0.05 &&
          snapped - next.trimStartSec <= maxAdvance &&
          nextDur >= 10 &&
          newTotal < hardMinSec - 0.5
        ) {
          // Auto-compensate hook->body duration deficit by extending the last body segment cleanly within bodyEndSec!
          const tailBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
          const tailSrc = tailBody ? sourceById.get(tailBody.sourceId) : undefined;
          const hookForTail = clip.segments[0]?.role === "hook" ? clip.segments[0] : undefined;
          const sameSourceFlashTail = Boolean(
            tailBody && hookForTail && tailBody.sourceId === hookForTail.sourceId &&
            isFlashForwardHookSeg(clip, hookForTail, sources),
          );
          const deficitRaw = (hardMinSec - newTotal) * clip.dedupRecipe.speedRatio + 0.4;
          let targetTailEnd = tailBody && tailSrc
            ? refineCutInAudioSilence(
                Math.min(tailSrc.bodyEndSec, tailBody.trimEndSec + deficitRaw),
                audioBySourceId.get(tailSrc.id),
                tailBody.trimEndSec,
                tailSrc.bodyEndSec,
              )
            : 0;
          if (sameSourceFlashTail && hookForTail) {
            targetTailEnd = Math.min(targetTailEnd, hookForTail.trimStartSec + 0.5);
          }
          const gainOut = tailBody ? (targetTailEnd - tailBody.trimEndSec) / clip.dedupRecipe.speedRatio : 0;
          if (
            tailBody &&
            tailSrc &&
            targetTailEnd > tailBody.trimEndSec + 0.1 &&
            newTotal + gainOut >= hardMinSec - 0.5 &&
            newTotal + gainOut <= softUpperSec + 0.5
          ) {
            const oldStart = next.trimStartSec;
            const oldTailEnd = tailBody.trimEndSec;
            const oldNextStart = next.trimStartSec;
            const oldNextDur = next.durationSec;
            next.trimStartSec = Math.round(snapped * 100) / 100;
            next.durationSec = Math.round((next.trimEndSec - next.trimStartSec) * 100) / 100;
            const verifiedHead = getNextHead(next.trimStartSec);
            const preserved = !firstNonOverlapLine || verifiedHead.some(
              (line) => line.text === firstNonOverlapLine.text &&
                Math.abs(line.absStartSec - firstNonOverlapLine.absStartSec) < 0.01,
            );
            const inSpeech = audioBySourceId.get(next.sourceId)?.runs.some(
              (r) => r.absStartSec < next.trimStartSec - 0.05 && next.trimStartSec < r.absEndSec - 0.04,
            ) ?? false;
            if (!preserved || inSpeech) {
              next.trimStartSec = oldNextStart;
              next.durationSec = oldNextDur;
              seamMessage = "时长补偿修复复读未通过（首个新剧情句或音频起点不安全），已回滚";
            } else {
              invalidateMashupClipAudioEvidence(clip, "raw PCM evidence invalidated by seam-repair tail extension");
              tailBody.trimEndSec = targetTailEnd;
              tailBody.durationSec = Math.round((tailBody.trimEndSec - tailBody.trimStartSec) * 100) / 100;
              clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
              clip.endText = findRealEndTextForSegment(tailBody, subtitlesBySourceId);
              seamRepaired = true;
              seamMessage = `接缝重句「${seamSample}」已自动推进起音并顺延尾部补足时长，首个新剧情句已复读保留`;
              diffs.push(
                {
                  round: "oracle_repair",
                  clipNo: clip.no,
                  field: "startAbsSec",
                  beforeValue: `${next.sourceId}@${oldNextStart.toFixed(2)}s`,
                  afterValue: `${next.sourceId}@${next.trimStartSec.toFixed(2)}s`,
                  reason: `体检官消除连续前缀重句（「${seamSample}」），首个新剧情句复读通过`,
                },
                {
                  round: "oracle_repair",
                  clipNo: clip.no,
                  field: "endAbsSec",
                  beforeValue: `${tailBody.sourceId}@${oldTailEnd.toFixed(2)}s`,
                  afterValue: `${tailBody.sourceId}@${targetTailEnd.toFixed(2)}s`,
                  reason: `消除重句后自动顺延尾部补足 ${hardMinSec}s 时长下限`,
                },
              );
            }
          } else if (worstOverlapRatio >= 0.55) {
            seamBlocked = true;
            seamMessage = `接缝存在严重重句「${seamSample}」，且推进起音会破坏时长下限`;
          } else {
            seamMessage = `接缝疑似轻微台词重叠「${seamSample}」，建议试听确认`;
          }
        } else if (worstOverlapRatio >= 0.55) {
          seamBlocked = true;
          seamMessage = `接缝存在严重重句「${seamSample}」，且推进起音会破坏时长下限`;
        } else {
          seamMessage = `接缝疑似轻微台词重叠「${seamSample}」，建议试听确认`;
        }
      }
    }

    checks.push({
      gate: "seam_repeat",
      label: "跨接缝重句",
      status: seamBlocked ? "blocked" : seamRepeatFound ? "repaired_warn" : "pass",
      metric: seamRepeatFound ? (seamRepaired ? "已消除" : "检测到重叠") : "0 重句",
      message: seamMessage,
      ...(seamRepaired ? { autoRepaired: true, repairDetail: seamSample } : {}),
    });

    // Gate 2 may advance body.trimStartSec after the initial bridge check above.
    // Re-evaluate from the final boundaries so auto-repair can never create an uncollected flashback.
    if (hookSeg) {
      const bodySegAfterRepair = clip.segments.find((s) => s.role === "body");
      const hookSrc = sourceById.get(hookSeg.sourceId);
      const bodySrc = bodySegAfterRepair ? sourceById.get(bodySegAfterRepair.sourceId) : undefined;
      if (bodySegAfterRepair && hookSrc && bodySrc) {
        // Fix Pass A（Round 2 · DS-C4）：重算桥接前先记录原 bridge 上的 AI Critic weak 判定 ——
        // 体检官重算绝不能把 Critic 的 weak 降级洗白，后续 reconcile / 单条修复路径必须完整承接。
        const prevBridge = clip.hookToBodyBridge;
        const hasCriticWeakMark = Boolean(
          prevBridge &&
            prevBridge.coherenceLevel === "weak" &&
            (/AI\s?终审/.test(prevBridge.riskNote ?? "") ||
              /AI\s?终审/.test(prevBridge.logicEvidence ?? "") ||
              /AI\s?终审/.test(prevBridge.detail ?? "")),
        );
        // Fix Pass A（Round 2 · Minor #2）：统一 isFlashForwardHookSeg（legacy 缺 hookOrigin 时按区间启发式）
        const hookIsFlashHeuristic = isFlashForwardHookSeg(clip, hookSeg, sources);
        const buildBridgeLink = (flashForward: boolean) =>
          evaluateHookToBodyLink({
            hook: {
              id: `oracle_${hookSrc.id}_${hookSeg.trimStartSec.toFixed(1)}`,
              source: hookSrc,
              trimStart: hookSeg.trimStartSec,
              trimEnd: hookSeg.trimEndSec,
              category: "体检后前贴",
              origin: clip.hookOrigin ?? "source_opening_fallback",
              isTruePreRoll: clip.hookOrigin === "opening_pre_roll" || clip.hookOrigin === "asset_bank",
              text: clip.hookText,
              score: 7,
              reason: "体检推进正片入口后复核",
              isFlashForward: flashForward,
              ...(hookSrc.storyEntryGroup ? { bestEntryGroup: hookSrc.storyEntryGroup } : {}),
            },
            body: bodySrc,
            arcStartSec: bodySegAfterRepair.trimStartSec,
            subtitlesBySourceId,
            splicePoints,
            groupSources: sources.filter((s) => !s.isDuplicateOfId),
          });
        let link = buildBridgeLink(hookIsFlashHeuristic);
        if (
          link.reject &&
          !clip.hookOrigin &&
          hookIsFlashHeuristic &&
          !hookExcerptVettedFlash &&
          link.bridge.label === "跨源倒叙（无时间轴映射）"
        ) {
          // 兼容旧会话（缺 hookOrigin）：区间启发式仅说明前贴起点靠后，Gate 1.5 已核实它并非高能倒叙前贴（片中普通摘取），
          // 不按「倒叙无时间轴映射」硬拦截；改按普通跨源衔接评估（前贴来源的 repaired_warn 黄牌仍保留）。
          link = buildBridgeLink(false);
        }
        clip.hookToBodyBridge = link.bridge;
        if (hasCriticWeakMark && !link.reject && !isRejectedHookToBodyBridge(link.bridge)) {
          const b = clip.hookToBodyBridge;
          const ensureAiTag = (text: string | undefined, fallback: string): string => {
            const t = text?.trim();
            if (!t) return fallback;
            return t.includes("AI 终审") ? t : `AI 终审：${t}`;
          };
          const criticRiskText = ensureAiTag(
            prevBridge!.riskNote ?? prevBridge!.detail,
            "AI 终审：Critic 终审判定前贴与正片衔接 weak",
          );
          const criticEvidenceText = ensureAiTag(
            prevBridge!.logicEvidence ?? prevBridge!.detail,
            "AI 终审判定衔接 weak：Critic 终审判定前贴与正片衔接生硬",
          );
          b.coherenceLevel = "weak";
          b.coherenceScore = Math.min(b.coherenceScore ?? 45, prevBridge!.coherenceScore ?? 45, 45);
          const curRisk = b.riskNote?.trim();
          if (!curRisk?.includes(criticRiskText)) {
            b.riskNote = curRisk ? `${curRisk}；${criticRiskText}` : criticRiskText;
          }
          const curEv = b.logicEvidence?.trim();
          if (!curEv?.includes(criticEvidenceText)) {
            b.logicEvidence = curEv ? `${curEv}；${criticEvidenceText}` : criticEvidenceText;
          }
          const prevDetail = prevBridge!.detail?.trim();
          if (prevDetail && !b.detail.includes(prevDetail)) {
            b.detail = `${b.detail}；${prevDetail}`;
          }
          if (clip.directorQuality) {
            const dq = clip.directorQuality;
            if (dq.totalScore > 78) dq.totalScore = 78;
            if (dq.level === "high") dq.level = "medium";
          }
        }
        if (link.reject || isRejectedHookToBodyBridge(link.bridge)) {
          const bridgeCheck: ClipHealthCheckItemDto = {
            gate: "source_integrity",
            label: "前贴→正片衔接",
            status: "blocked",
            metric: link.bridge.label,
            message: `${link.bridge.detail}${link.bridge.riskNote ? `（${link.bridge.riskNote}）` : ""}，禁止保存导出`,
          };
          const existing = checks.findIndex((c) => c.gate === bridgeCheck.gate && c.label === bridgeCheck.label);
          if (existing >= 0) checks[existing] = bridgeCheck;
          else checks.push(bridgeCheck);
        }
      }
    }

    // ---------------- Gate 3: Tail Silence / Black Frame / Freeze ----------------
    const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
    if (lastBody) {
      let tailStatus: ClipHealthStatus = "pass";
      let tailRepaired = false;
      let tailMetric = "正常";
      let tailMsg = "结尾紧贴人声停顿，无过长空白或黑屏";

      const audioLast = audioBySourceId.get(lastBody.sourceId);
      if (audioLast && audioLast.runs.length > 0) {
        const prevRuns = audioLast.runs.filter((r) => r.absEndSec <= lastBody.trimEndSec + 0.05);
        const lastRun = prevRuns[prevRuns.length - 1];
        if (lastRun) {
          const trailingSilence = Math.round((lastBody.trimEndSec - lastRun.absEndSec) * 100) / 100;
          tailMetric = `尾静音 +${Math.max(0, trailingSilence).toFixed(2)}s`;
          if (trailingSilence > 0.60) {
            const targetEnd = Math.round((lastRun.absEndSec + 0.28) * 100) / 100;
            const shrinkSec = lastBody.trimEndSec - targetEnd;
            const shrinkOut = shrinkSec / clip.dedupRecipe.speedRatio;
            if (
              shrinkSec >= 0.12 &&
              targetEnd - lastBody.trimStartSec >= 10 &&
              clip.totalDurationSec - shrinkOut >= hardMinSec - 0.5
            ) {
              const oldEnd = lastBody.trimEndSec;
              invalidateMashupClipAudioEvidence(clip, "raw PCM evidence invalidated by oracle audio-tail repair");
              lastBody.trimEndSec = targetEnd;
              lastBody.durationSec = Math.round((targetEnd - lastBody.trimStartSec) * 100) / 100;
              clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
              tailStatus = "repaired_warn";
              tailRepaired = true;
              tailMetric = `尾静音 ${trailingSilence.toFixed(2)}s→+0.28s`;
              tailMsg = `片尾前存在 ${trailingSilence.toFixed(2)}s 空白，已自动收紧至 +0.28s`;
              diffs.push({
                round: "oracle_repair",
                clipNo: clip.no,
                field: "endAbsSec",
                beforeValue: `${lastBody.sourceId}@${oldEnd.toFixed(2)}s`,
                afterValue: `${lastBody.sourceId}@${targetEnd.toFixed(2)}s`,
                reason: `体检官收紧片尾前 ${trailingSilence.toFixed(2)}s 空白至 +0.28s`,
              });
            } else if (trailingSilence > 2.0) {
              tailStatus = "blocked";
              tailMsg = `片尾前存在 ${trailingSilence.toFixed(2)}s 过长空白，且收紧后会低于时长下限`;
            } else {
              tailStatus = "repaired_warn";
              tailMsg = `片尾前存在 ${trailingSilence.toFixed(2)}s 较长停顿，因时长红线保留原尾点`;
            }
          }
        }
      }

      if (checkVisualTail && fs.existsSync(lastBody.filePath) && tailStatus !== "blocked") {
        const visual = await detectTailBlackOrFreeze(lastBody.filePath, lastBody.trimEndSec, signal);
        if (visual.scanned && visual.blackDurationSec >= 0.45 && visual.blackStartSec !== null) {
          const targetEnd = Math.round((visual.blackStartSec - 0.05) * 100) / 100;
          const shrinkOut = (lastBody.trimEndSec - targetEnd) / clip.dedupRecipe.speedRatio;
          if (
            targetEnd > lastBody.trimStartSec + 10 &&
            targetEnd < lastBody.trimEndSec - 0.1 &&
            clip.totalDurationSec - shrinkOut >= hardMinSec - 0.5
          ) {
            const oldEnd = lastBody.trimEndSec;
            invalidateMashupClipAudioEvidence(clip, "raw PCM evidence invalidated by visual-tail repair");
            lastBody.trimEndSec = targetEnd;
            lastBody.durationSec = Math.round((targetEnd - lastBody.trimStartSec) * 100) / 100;
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            tailStatus = "repaired_warn";
            tailRepaired = true;
            tailMetric = `黑尾 ${visual.blackDurationSec.toFixed(2)}s→已裁除`;
            tailMsg = `检测到末尾 ${visual.blackDurationSec.toFixed(2)}s 黑屏，已自动前移止点裁除`;
            diffs.push({
              round: "oracle_repair",
              clipNo: clip.no,
              field: "endAbsSec",
              beforeValue: `${lastBody.sourceId}@${oldEnd.toFixed(2)}s`,
              afterValue: `${lastBody.sourceId}@${targetEnd.toFixed(2)}s`,
              reason: `体检官检测到尾部 ${visual.blackDurationSec.toFixed(2)}s 黑屏，已自动前移裁除`,
            });
          } else if (visual.blackDurationSec >= 0.8) {
            tailStatus = "blocked";
            tailMetric = `黑尾 ${visual.blackDurationSec.toFixed(2)}s`;
            tailMsg = `检测到末尾 ${visual.blackDurationSec.toFixed(2)}s 严重黑屏，且裁除后会低于时长下限`;
          } else {
            tailStatus = "repaired_warn";
            tailMetric = `黑尾 ${visual.blackDurationSec.toFixed(2)}s`;
            tailMsg = `检测到末尾 ${visual.blackDurationSec.toFixed(2)}s 黑屏，建议切换备选悬念尾`;
          }
        } else if (visual.scanned && visual.freezeDurationSec >= 0.85 && tailStatus === "pass") {
          tailStatus = "repaired_warn";
          tailMetric = `尾定格 ${visual.freezeDurationSec.toFixed(2)}s`;
          tailMsg = `检测到末尾 ${visual.freezeDurationSec.toFixed(2)}s 画面定格，建议试看确认`;
        }
      }

      checks.push({
        gate: "tail_silence_black",
        label: "片尾空白/黑屏",
        status: tailStatus,
        metric: tailMetric,
        message: tailMsg,
        ...(tailRepaired ? { autoRepaired: true } : {}),
      });
    }

    // ---------------- Gate 4: Cross-Segment Loudness Jump ----------------
    const beforeLoud = computeMaxAdjacentLoudnessDelta(clip, lufsBySourceId);
    if (beforeLoud.measuredPairs > 0) {
      if (beforeLoud.maxDelta <= 2.0) {
        checks.push({
          gate: "loudness_jump",
          label: "跨段响度一致",
          status: "pass",
          metric: `ΔLUFS=${beforeLoud.maxDelta.toFixed(1)}dB`,
          message: `相邻片段有效响度差 ${beforeLoud.maxDelta.toFixed(1)} dB ≤ 2.0 dB`,
        });
      } else {
        const beforeGains = clip.segments.map((s) => `${s.role}:${s.gainDb}dB`).join("/");
        clip.segments = rebalanceClipSegmentGains(clip.segments, lufsBySourceId);
        const afterLoud = computeMaxAdjacentLoudnessDelta(clip, lufsBySourceId);
        const afterGains = clip.segments.map((s) => `${s.role}:${s.gainDb}dB`).join("/");
        if (beforeGains !== afterGains) {
          diffs.push({
            round: "oracle_repair",
            clipNo: clip.no,
            field: "segmentGainDb",
            beforeValue: `${beforeGains} (Δ=${beforeLoud.maxDelta.toFixed(1)}dB)`,
            afterValue: `${afterGains} (Δ=${afterLoud.maxDelta.toFixed(1)}dB)`,
            reason: `体检官检测到 ${beforeLoud.worstPairLabel} 响度跳变 ${beforeLoud.maxDelta.toFixed(1)} dB，已按 -2~+4dB 护栏自动拉齐`,
          });
        }
        if (afterLoud.maxDelta <= 2.0) {
          checks.push({
            gate: "loudness_jump",
            label: "跨段响度一致",
            status: "repaired_warn",
            metric: `Δ=${beforeLoud.maxDelta.toFixed(1)}→${afterLoud.maxDelta.toFixed(1)}dB`,
            message: `相邻片段原响度差 ${beforeLoud.maxDelta.toFixed(1)} dB，已自动拉齐至 ${afterLoud.maxDelta.toFixed(1)} dB`,
            autoRepaired: true,
            repairDetail: afterGains,
          });
        } else if (afterLoud.maxDelta <= 4.5) {
          checks.push({
            gate: "loudness_jump",
            label: "跨段响度一致",
            status: "repaired_warn",
            metric: `ΔLUFS=${afterLoud.maxDelta.toFixed(1)}dB`,
            message: `受 -2~+4dB 安全护栏限制，拉齐后相邻片段仍有 ${afterLoud.maxDelta.toFixed(1)} dB 响度差，建议试听确认`,
            autoRepaired: beforeGains !== afterGains,
          });
        } else {
          checks.push({
            gate: "loudness_jump",
            label: "跨段响度一致",
            status: "blocked",
            metric: `ΔLUFS=${afterLoud.maxDelta.toFixed(1)}dB`,
            message: `跨源响度落差高达 ${afterLoud.maxDelta.toFixed(1)} dB（>4.5 dB），超出安全均衡上限，请更换前贴或主体源`,
          });
        }
      }
    }

    // ---------------- Gate 5: Duration Bounds, Audio Cleanliness & Integrity ----------------
    clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
    clip.durationCompliant =
      clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;

    if (!clip.durationCompliant) {
      checks.push({
        gate: "duration_bounds",
        label: "时长红线",
        status: "blocked",
        metric: `${clip.totalDurationSec.toFixed(1)}s`,
        message:
          clip.totalDurationSec < hardMinSec - 0.5
            ? `成片时长 ${clip.totalDurationSec.toFixed(1)}s 低于设定下限 ${hardMinSec}s`
            : `成片时长 ${clip.totalDurationSec.toFixed(1)}s 超出上限+缓冲 ${softUpperSec}s`,
      });
    } else {
      checks.push({
        gate: "duration_bounds",
        label: "时长红线",
        status: "pass",
        metric: `${clip.totalDurationSec.toFixed(1)}s`,
        message: `时长 ${clip.totalDurationSec.toFixed(1)}s 落在 [${hardMinSec}s, ${softUpperSec}s] 区间内`,
      });
    }

    const brokenSeg = clip.segments.find((s) => s.trimEndSec <= s.trimStartSec + 0.4);
    if (clip.dedupRecipe.horizontalFlip || brokenSeg) {
      checks.push({
        gate: "source_integrity",
        label: "片段完整性",
        status: "blocked",
        message: clip.dedupRecipe.horizontalFlip
          ? "误启用水平镜像（会破坏烧录中文字幕）"
          : `片段 ${brokenSeg?.sourceId} 有效时长异常（≤0.4s）`,
      });
    }

    if (!clip.audioCheckOk) {
      checks.push({
        gate: "audio_cut_clean",
        label: "收尾音频闸门",
        status: "repaired_warn",
        message: clip.audioNote || "原片收尾音频复核提醒，建议试听确认",
      });
    }

    const priorBridgeBlock = clip.health?.checks.find(
      (c) => c.gate === "source_integrity" && c.label === "前贴→正片衔接" && c.status === "blocked",
    );
    if (priorBridgeBlock && !checks.some((c) => c.gate === priorBridgeBlock.gate && c.label === priorBridgeBlock.label && c.status === "blocked")) {
      const existing = checks.findIndex((c) => c.gate === priorBridgeBlock.gate && c.label === priorBridgeBlock.label);
      if (existing >= 0) checks[existing] = { ...priorBridgeBlock };
      else checks.push({ ...priorBridgeBlock });
    }

    clip.health = buildHealthReport(checks);
  }

  return {
    clips,
    summary: summarizeBatchHealth(clips),
    diffs,
  };
}

/**
 * 轻量同步刷新单条混剪成片的时长红线与完整性健康项（供同步边界微调 `updateMashupSourceBoundary` 使用，不触发 FFmpeg 解码）。
 */
export function refreshMashupClipDurationHealthSync(
  clip: MashupClipDto,
  hardMinSec: number,
  softUpperSec: number,
): ClipHealthReportDto {
  const compliant =
    clip.totalDurationSec >= hardMinSec - 0.5 && clip.totalDurationSec <= softUpperSec + 0.5;
  clip.durationCompliant = compliant;
  const durCheck: ClipHealthCheckItemDto = compliant
    ? {
        gate: "duration_bounds",
        label: "时长红线",
        status: "pass",
        metric: `${clip.totalDurationSec.toFixed(1)}s`,
        message: `时长 ${clip.totalDurationSec.toFixed(1)}s 落在 [${hardMinSec}s, ${softUpperSec}s] 区间内`,
      }
    : {
        gate: "duration_bounds",
        label: "时长红线",
        status: "blocked",
        metric: `${clip.totalDurationSec.toFixed(1)}s`,
        message:
          clip.totalDurationSec < hardMinSec - 0.5
            ? `成片时长 ${clip.totalDurationSec.toFixed(1)}s 低于设定下限 ${hardMinSec}s`
            : `成片时长 ${clip.totalDurationSec.toFixed(1)}s 超出上限+缓冲 ${softUpperSec}s`,
      };

  const prevChecks = clip.health?.checks ?? [];
  const otherChecks = prevChecks.filter((c) => c.gate !== "duration_bounds" && c.gate !== "source_integrity");
  const preservedSourceChecks = prevChecks.filter(
    (c) => c.gate === "source_integrity" && (c.status === "blocked" || c.label === "前贴来源"),
  );
  const nextChecks: ClipHealthCheckItemDto[] = [...otherChecks, ...preservedSourceChecks, durCheck];
  const brokenSeg = clip.segments.find((s) => s.trimEndSec <= s.trimStartSec + 0.4);
  if (clip.dedupRecipe.horizontalFlip || brokenSeg) {
    nextChecks.push({
      gate: "source_integrity",
      label: "片段完整性",
      status: "blocked",
      message: clip.dedupRecipe.horizontalFlip
        ? "误启用水平镜像（会破坏烧录中文字幕）"
        : `片段 ${brokenSeg?.sourceId} 有效时长异常（≤0.4s）`,
    });
  }
  clip.health = buildHealthReport(nextChecks);
  return clip.health;
}

/**
 * 短剧切片（Series）同步体检官：
 * 纯内存快速校验句尾静音、尾空白、时长红线与结尾唯一性，供用户交互微调/删除/衍生后零延迟刷新健康态。
 */
export function evaluateSeriesRowsHealthSync(options: {
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  minTotalSec: number;
  maxTotalSec: number;
  diffs?: CutMutationDiffDto[];
  allowAutoTrim?: boolean;
}): { rows: CutRowDto[]; summary: BatchHealthSummaryDto } {
  const {
    rows,
    episodes,
    minTotalSec,
    maxTotalSec,
    diffs = [],
    allowAutoTrim = true,
  } = options;

  const endCounts = new Map<string, number>();
  for (const r of rows) {
    const key = r.endAnchorId || `${r.endEpisodeNum}@${Math.round(r.endLocalSec / 2)}`;
    endCounts.set(key, (endCounts.get(key) ?? 0) + 1);
  }

  for (const row of rows) {
    const checks: ClipHealthCheckItemDto[] = [];

    // 1. Audio cut cleanliness
    if (row.audioCheckOk && row.postSpeechGapSec >= 0.34) {
      checks.push({
        gate: "audio_cut_clean",
        label: "句尾戛然而止",
        status: "pass",
        metric: `+${row.postSpeechGapSec.toFixed(2)}s`,
        message: row.audioNote || `原片 PCM 实测尾静音 +${row.postSpeechGapSec.toFixed(2)}s`,
      });
    } else if (!row.audioCheckOk && row.postSpeechGapSec < 0.2) {
      checks.push({
        gate: "audio_cut_clean",
        label: "句尾戛然而止",
        status: "blocked",
        metric: `+${row.postSpeechGapSec.toFixed(2)}s`,
        message: row.audioNote || "句尾落在活跃人声内且未能自动避开，请点「一键修复」或微调句点",
      });
    } else {
      checks.push({
        gate: "audio_cut_clean",
        label: "句尾戛然而止",
        status: "repaired_warn",
        metric: `+${row.postSpeechGapSec.toFixed(2)}s`,
        message: row.audioNote || `句尾留白 +${row.postSpeechGapSec.toFixed(2)}s 偏紧，建议试听 5s 确认`,
      });
    }

    // 2. Tail silence check (+ optional auto-trim during automated pipeline/repair)
    let tailStatus: ClipHealthStatus = "pass";
    let tailRepaired = false;
    let tailMetric = `尾静音 +${row.postSpeechGapSec.toFixed(2)}s`;
    let tailMsg = "结尾紧凑无过长空白或黑屏";

    if (row.postSpeechGapSec > 0.7) {
      const shrink = Math.round((row.postSpeechGapSec - 0.35) * 100) / 100;
      if (allowAutoTrim && shrink >= 0.12 && row.totalDurationSec - shrink >= minTotalSec - 0.5) {
        const oldEnd = row.endAbsSec;
        row.endAbsSec = Math.round((row.endAbsSec - shrink) * 100) / 100;
        const loc = locateAtAbsSec(episodes, row.endAbsSec);
        row.endEpisodeNum = loc.episode.episodeNum;
        row.endLocalSec = loc.localSec;
        row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
        row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
        const oldGap = row.postSpeechGapSec;
        row.postSpeechGapSec = 0.35;
        tailStatus = "repaired_warn";
        tailRepaired = true;
        tailMetric = `${oldGap.toFixed(2)}s→+0.35s`;
        tailMsg = `收紧片尾前 ${oldGap.toFixed(2)}s 空白至 +0.35s`;
        diffs.push({
          round: "oracle_repair",
          clipNo: row.no,
          field: "endAbsSec",
          beforeValue: `${oldEnd.toFixed(2)}s`,
          afterValue: `${row.endAbsSec.toFixed(2)}s`,
          reason: `体检官收紧片尾前 ${oldGap.toFixed(2)}s 空白至 +0.35s`,
        });
      } else if (row.postSpeechGapSec > 2.2) {
        tailStatus = "blocked";
        tailMsg = `片尾前空白达 ${row.postSpeechGapSec.toFixed(2)}s，且无法在时长下限内收紧`;
      } else {
        tailStatus = "repaired_warn";
        tailMsg = `片尾前空白 ${row.postSpeechGapSec.toFixed(2)}s 偏长，建议微调`;
      }
    }

    checks.push({
      gate: "tail_silence_black",
      label: "片尾空白/黑屏",
      status: tailStatus,
      metric: tailMetric,
      message: tailMsg,
      ...(tailRepaired ? { autoRepaired: true } : {}),
    });

    // 3. Duration bounds
    if (row.totalDurationSec < minTotalSec - 1.5 || row.totalDurationSec > maxTotalSec + 2.5) {
      checks.push({
        gate: "duration_bounds",
        label: "时长红线",
        status: "blocked",
        metric: `${row.totalDurationSec.toFixed(1)}s`,
        message: `时长 ${row.totalDurationSec.toFixed(1)}s 超出允许范围 [${minTotalSec}s, ${maxTotalSec}s]`,
      });
    } else {
      checks.push({
        gate: "duration_bounds",
        label: "时长红线",
        status: "pass",
        metric: `${row.totalDurationSec.toFixed(1)}s`,
        message: `时长 ${row.totalDurationSec.toFixed(1)}s 达标`,
      });
    }

    // 4. Integrity & ending uniqueness
    const endKey = row.endAnchorId || `${row.endEpisodeNum}@${Math.round(row.endLocalSec / 2)}`;
    if (row.endAbsSec <= row.startAbsSec + 1.0) {
      checks.push({
        gate: "source_integrity",
        label: "区间完整性",
        status: "blocked",
        message: "成片起止时间区间异常（终值 ≤ 起值）",
      });
    } else if ((endCounts.get(endKey) ?? 0) > 1) {
      checks.push({
        gate: "source_integrity",
        label: "结尾唯一性",
        status: "repaired_warn",
        message: "与其他成片共享相同结尾落点，建议点「换个结尾」提升区分度",
      });
    } else {
      checks.push({
        gate: "source_integrity",
        label: "结尾唯一性",
        status: "pass",
        message: "全批唯一悬念结尾",
      });
    }

    row.health = buildHealthReport(checks);
  }

  return { rows, summary: summarizeBatchHealth(rows) };
}

/**
 * 短剧切片（Series）成片体检官：
 * 校验 04 原片 PCM 收尾静音、过长空白/黑尾自动收紧、时长红线与结尾唯一性。
 */
export async function auditAndRepairSeriesRows(options: {
  rows: CutRowDto[];
  episodes: EpisodeItemDto[];
  audioIndex: EpisodeAudioIndex[];
  minTotalSec: number;
  maxTotalSec: number;
  diffs: CutMutationDiffDto[];
  checkVisualTail?: boolean;
  signal?: AbortSignal;
}): Promise<{ rows: CutRowDto[]; summary: BatchHealthSummaryDto }> {
  const {
    rows,
    episodes,
    minTotalSec,
    maxTotalSec,
    diffs,
    checkVisualTail = true,
    signal,
  } = options;

  evaluateSeriesRowsHealthSync({
    rows,
    episodes,
    minTotalSec,
    maxTotalSec,
    diffs,
    allowAutoTrim: true,
  });

  if (checkVisualTail) {
    const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
    for (const row of rows) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const endEp = epByNum.get(row.endEpisodeNum);
      const checks = row.health?.checks ?? [];
      const tailCheck = checks.find((c) => c.gate === "tail_silence_black");
      if (!endEp || !fs.existsSync(endEp.filePath) || !tailCheck || tailCheck.status === "blocked") {
        continue;
      }
      const visual = await detectTailBlackOrFreeze(endEp.filePath, row.endLocalSec, signal);
      if (visual.scanned && visual.blackDurationSec >= 0.45 && visual.blackStartSec !== null) {
        const trimLocal = Math.round((visual.blackStartSec - 0.05) * 100) / 100;
        const shrink = Math.round((row.endLocalSec - trimLocal) * 100) / 100;
        if (shrink >= 0.1 && row.totalDurationSec - shrink >= minTotalSec - 0.5) {
          const oldEnd = row.endAbsSec;
          row.endAbsSec = Math.round((endEp.absStartSec + trimLocal) * 100) / 100;
          row.endLocalSec = trimLocal;
          row.bodyDurationSec = Math.round((row.endAbsSec - row.startAbsSec) * 100) / 100;
          row.totalDurationSec = Math.round((row.bodyDurationSec + row.outroDurationSec) * 100) / 100;
          tailCheck.status = "repaired_warn";
          tailCheck.autoRepaired = true;
          tailCheck.metric = `黑尾 ${visual.blackDurationSec.toFixed(2)}s→已裁除`;
          tailCheck.message = `检测到末尾 ${visual.blackDurationSec.toFixed(2)}s 黑屏，已自动前移裁除`;
          diffs.push({
            round: "oracle_repair",
            clipNo: row.no,
            field: "endAbsSec",
            beforeValue: `${oldEnd.toFixed(2)}s`,
            afterValue: `${row.endAbsSec.toFixed(2)}s`,
            reason: `体检官检测到尾部 ${visual.blackDurationSec.toFixed(2)}s 黑屏，已自动前移裁除`,
          });
        } else if (visual.blackDurationSec >= 0.8) {
          tailCheck.status = "blocked";
          tailCheck.metric = `黑尾 ${visual.blackDurationSec.toFixed(2)}s`;
          tailCheck.message = `检测到末尾 ${visual.blackDurationSec.toFixed(2)}s 严重黑屏，请更换结尾句`;
        }
        row.health = buildHealthReport(checks);
      }
    }
  }

  return { rows, summary: summarizeBatchHealth(rows) };
}

/**
 * 导出前硬拦截闸门：仅当目标成片存在「无法自动修复（blocked）」项时拒绝导出并指出具体条号与原因。
 * 未携带 health 字段的旧会话或合成单测会话默认放行，保持向后兼容。
 */
export function assertNoBlockedClipsForExport(
  items: Array<{ no: number; title: string; health?: ClipHealthReportDto }>,
  selectedNos?: number[],
): void {
  const targeted =
    selectedNos && selectedNos.length > 0
      ? items.filter((item) => selectedNos.includes(item.no))
      : items;

  const blocked = targeted.filter((item) => item.health?.status === "blocked");
  if (blocked.length === 0) return;

  const details = blocked
    .map((b) => `#${String(b.no).padStart(2, "0")}（${b.health?.blockedReasons.join("；") || "体检未通过"}）`)
    .join("；");

  throw new Error(
    `成片体检官拦截导出：共有 ${blocked.length} 条存在无法自动修复的严重缺陷，请先在审片页点击「一键修复」或删除问题条目后再导出 —— ${details}`,
  );
}
