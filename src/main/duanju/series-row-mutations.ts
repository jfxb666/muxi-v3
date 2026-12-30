import type {
  BatchHealthSummaryDto,
  ClipRowActionInputDto,
  ClipTranscriptWindowDto,
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  GetClipTranscriptWindowInputDto,
  JumpClipToAnchorInputDto,
  NudgeClipInputDto,
  SentenceAnchorDto,
  UpdateAnchorTextInputDto,
  UpdateClipRowInputDto,
  UpdateSeriesPackagingInputDto,
} from "../../shared/duanju-ipc";
import { normalizeSeriesPackagingConfig, parseIpcRequest } from "../../shared/duanju-ipc";
import { normalizeSharedOpeningTexts } from "../../shared/series-validation";
import { loadPlanSession, savePlanSession } from "../storage/app-store";
import { computeDramaFingerprint, loadCachedAudioIndex, loadCachedSubtitles } from "./analysis-cache";
import { snapEndSec, snapStartSec } from "./audio-envelope";
import { verifyAndRepairCutPlanAudioGate } from "./audio-gate-verifier";
import {
  auditAndRepairSeriesRows,
  evaluateSeriesRowsHealthSync,
  summarizeBatchHealth,
} from "./clip-quality-oracle";
import {
  buildRowFromAnchors,
  verifyAndEnrichRationales,
} from "./cut-planner";
import { clampUserVolumeOffsetDb } from "./mashup-policy";
import { appendUserMutationDiff } from "./run-ledger";
import { computeSeriesValidation } from "./series-validation";
import { locateAtAbsSec } from "./timeline-probe";
import { extractFrameThumbDataUrl } from "./vision-storyboard";

/**
 * Async row mutations do their media work outside this queue.  Only the short
 * read/merge/write section is serialized, so a slow frame extraction never
 * blocks an unrelated UI mutation for the same session.
 */
const seriesSessionWriteTails = new Map<string, Promise<void>>();

function withSeriesSessionWriteLock<T>(
  sessionId: string,
  fn: () => T | PromiseLike<T>,
): Promise<T> {
  const previous = seriesSessionWriteTails.get(sessionId) ?? Promise.resolve();
  let release!: () => void;
  const turn = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => turn);
  seriesSessionWriteTails.set(sessionId, tail);

  return previous.then(fn).finally(() => {
    release();
    if (seriesSessionWriteTails.get(sessionId) === tail) {
      seriesSessionWriteTails.delete(sessionId);
    }
  });
}

function requireSeriesSession(sessionId: string): CutPlanSessionDto {
  const session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话，请重新加载");
  return session;
}

function requireSeriesRow(session: CutPlanSessionDto, clipNo: number): CutRowDto {
  const row = session.rows.find((r) => r.no === clipNo);
  if (!row) throw new Error(`找不到第 ${clipNo} 条成片，请重新加载`);
  return row;
}

function orderedAnchors(session: CutPlanSessionDto): SentenceAnchorDto[] {
  return [...session.anchors].sort((a, b) => a.absStartSec - b.absStartSec || a.id.localeCompare(b.id));
}

export function getClipTranscriptWindow(input: GetClipTranscriptWindowInputDto): ClipTranscriptWindowDto {
  const { sessionId, clipNo, contextLines = 3 } = parseIpcRequest("getClipTranscriptWindow", input);
  const session = requireSeriesSession(sessionId);
  const { startAbsSec, endAbsSec, startAnchorId, endAnchorId } = requireSeriesRow(session, clipNo);
  const episodes = new Map(session.inspection.episodes.map((ep) => [ep.episodeNum, ep]));
  const anchors = orderedAnchors(session).filter((a) => a.absEndSec > a.absStartSec);
  // Overlapping sentences need not end in start order. Count outside lines independently.
  const before = anchors.filter((a) => a.absEndSec <= startAbsSec);
  const after = anchors.filter((a) => a.absStartSec >= endAbsSec);
  const context = new Set([...before.slice(Math.max(0, before.length - contextLines)), ...after.slice(0, contextLines)]);
  return {
    sessionId, clipNo, startAbsSec, endAbsSec, startAnchorId, endAnchorId,
    anchors: anchors.flatMap((a) => {
      const inClip = a.absEndSec > startAbsSec && a.absStartSec < endAbsSec;
      if (!inClip && !context.has(a)) return [];
      const ep = episodes.get(a.episodeNum);
      if (!ep) throw new Error(`第 ${clipNo} 条台词所属分集不存在，请重新加载`);
      return [{
        ...a, inClip, isStart: a.id === startAnchorId, isEnd: a.id === endAnchorId,
        localStartSec: a.absStartSec - ep.absStartSec, localEndSec: a.absEndSec - ep.absStartSec,
      }];
    }),
  };
}

function requireAnchor(session: CutPlanSessionDto, anchorId: string): SentenceAnchorDto {
  const anchor = session.anchors.find((a) => a.id === anchorId);
  if (!anchor) throw new Error("台词锚点不存在，请重新加载");
  return anchor;
}

function normalizeSeriesRowOpenings(rows: CutRowDto[]): CutRowDto[] {
  const normalized = normalizeSharedOpeningTexts(rows);
  return normalized.changes.length > 0 ? normalized.rows : rows;
}

function revalidateSession(session: CutPlanSessionDto): void {
  session.rows = normalizeSeriesRowOpenings(session.rows);
  session.validation = computeSeriesValidation(session.rows, {
    clipCount: session.clipCountTarget,
    minDurationSec: session.minDurationSec,
    maxDurationSec: session.maxDurationSec,
    pacingStrategy: session.pacingStrategyUsed,
  }, session.inspection.totalDurationSec);
}

export async function updateSessionAnchorText(input: UpdateAnchorTextInputDto): Promise<CutPlanSessionDto> {
  const { sessionId, anchorId, text } = parseIpcRequest("updateAnchorText", input);
  return withSeriesSessionWriteLock(sessionId, () => {
    const session = requireSeriesSession(sessionId);
    const anchor = requireAnchor(session, anchorId);
    for (const row of session.rows) {
      if (row.locked && (row.startAnchorId === anchorId || row.endAnchorId === anchorId ||
        (anchor.absEndSec > row.startAbsSec && anchor.absStartSec < row.endAbsSec))) {
        throw new Error(`台词涉及已锁定的第 ${row.no} 条，请先解锁再改字`);
      }
    }
    const openings = session.rows.filter((r) => r.startAnchorId === anchorId || r.openText.trim() === text);
    if (openings.length > 2 && openings.some((r) => r.startAnchorId === anchorId && r.openText.trim() !== text)) {
      throw new Error(`第 ${openings.map((r) => r.no).join("、")} 条改字后开头复用超过两次，请调整文案`);
    }
    const endings = session.rows.filter((r) => r.endAnchorId === anchorId || r.endText.trim() === text);
    if (endings.some((r) => r.endAnchorId !== anchorId) &&
        endings.some((r) => r.endAnchorId === anchorId && r.endText.trim() !== text)) {
      throw new Error(`第 ${endings.map((r) => r.no).join("、")} 条改字后结尾重复，请调整文案`);
    }
    anchor.text = text;
    for (const row of session.rows) {
      if (row.startAnchorId === anchorId) row.openText = text;
      if (row.endAnchorId === anchorId) row.endText = text;
    }
    revalidateSession(session);
    savePlanSession(session);
    return session;
  });
}

export async function updateSessionPackaging(input: UpdateSeriesPackagingInputDto): Promise<CutPlanSessionDto> {
  const { sessionId, packaging, scenarioPresetId } = parseIpcRequest("updateSeriesPackaging", input);
  return withSeriesSessionWriteLock(sessionId, () => {
    const session = requireSeriesSession(sessionId);
    session.packaging = normalizeSeriesPackagingConfig(packaging);
    if (scenarioPresetId !== undefined) session.scenarioPresetId = scenarioPresetId;
    savePlanSession(session);
    return session;
  });
}

function ensureJumpAllowed(session: CutPlanSessionDto, row: CutRowDto): void {
  const { minTotalSec, maxTotalSec } = computeSeriesGateBounds(session);
  if (row.startEpisodeNum > row.endEpisodeNum || row.startAbsSec >= row.endAbsSec ||
      row.startAbsSec < 0 || row.endAbsSec > session.inspection.totalDurationSec) {
    throw new Error(`第 ${row.no} 条集序或起点、终点顺序错误，请重新选句`);
  }
  if (row.totalDurationSec < minTotalSec || row.totalDurationSec > maxTotalSec) {
    throw new Error(`第 ${row.no} 条总时长须在 ${minTotalSec}–${maxTotalSec} 秒内，请重新选句`);
  }
  const others = session.rows.filter((r) => r.no !== row.no);
  if (others.some((r) => r.no < row.no ? r.startAbsSec > row.startAbsSec + 0.02 : r.startAbsSec < row.startAbsSec - 0.02)) {
    throw new Error(`第 ${row.no} 条起点与其他成片集序冲突，请重新选句`);
  }
  const duplicate = others.find((r) => (row.endAnchorId && row.endAnchorId === r.endAnchorId) ||
    r.endAbsSec === row.endAbsSec || r.endText.trim() === row.endText.trim());
  if (duplicate) throw new Error(`第 ${row.no} 条与第 ${duplicate.no} 条结尾重复，请更换结尾`);
  const shared = others.filter((r) => (row.startAnchorId && row.startAnchorId === r.startAnchorId) ||
    r.startAbsSec === row.startAbsSec || r.openText.trim() === row.openText.trim());
  if (shared.length >= 2) throw new Error(`第 ${row.no} 条开头复用超过两次，请更换开头`);
}

function jumpCandidate(session: CutPlanSessionDto, input: JumpClipToAnchorInputDto): CutRowDto {
  const row = requireSeriesRow(session, input.clipNo);
  if (row.locked) throw new Error(`第 ${row.no} 条已锁定，请先解锁再跳切`);
  const anchor = requireAnchor(session, input.anchorId);
  const ep = session.inspection.episodes.find((item) => item.episodeNum === anchor.episodeNum);
  if (!ep || anchor.absStartSec < ep.absStartSec || anchor.absEndSec > ep.absStartSec + ep.durationSec + 0.001 ||
      anchor.absEndSec <= anchor.absStartSec) {
    throw new Error(`第 ${row.no} 条锚点与分集不匹配，请重新加载`);
  }
  const next: CutRowDto = {
    ...row, origin: "user_edited", audioCheckOk: false, postSpeechGapSec: 0,
    audioNote: "切点已变更，待音频复核", health: undefined, rationale: undefined,
    openThumbDataUrl: null, endThumbDataUrl: null,
  };
  if (input.target === "start") {
    const ordered = orderedAnchors(session);
    const prev = ordered[ordered.indexOf(anchor) - 1];
    const snap = snapStartSec(anchor, prev, ep);
    next.startAnchorId = anchor.id;
    next.startAbsSec = snap.startAbsSec;
    next.startLeadSec = snap.startLeadSec;
    next.startEpisodeNum = ep.episodeNum;
    next.startLocalSec = locateAtAbsSec(session.inspection.episodes, next.startAbsSec).localSec;
    next.openText = anchor.text;
    next.openScore = anchor.hookScore;
    next.openZh = next.openReason = undefined;
  } else {
    const snap = snapEndSec(anchor, ep);
    if (!snap.ok || snap.postSpeechGapSec < 0.35) {
      throw new Error(`第 ${row.no} 条所选句尾静音不足 0.35 秒，请重新选句`);
    }
    next.endAnchorId = anchor.id;
    next.endAbsSec = snap.endAbsSec;
    next.endEpisodeNum = ep.episodeNum;
    next.endLocalSec = Math.round((snap.endAbsSec - ep.absStartSec) * 1000) / 1000;
    next.endText = anchor.text;
    next.endScore = anchor.cliffhangerScore;
    next.endZh = next.endReason = undefined;
  }
  next.bodyDurationSec = Math.round((next.endAbsSec - next.startAbsSec) * 100) / 100;
  next.totalDurationSec = Math.round((next.bodyDurationSec + next.outroDurationSec) * 100) / 100;
  ensureJumpAllowed(session, next);
  return next;
}

function sameBoundaries(a: CutRowDto, b: CutRowDto): boolean {
  return a.startAnchorId === b.startAnchorId && a.endAnchorId === b.endAnchorId &&
    a.startAbsSec === b.startAbsSec && a.endAbsSec === b.endAbsSec &&
    a.startEpisodeNum === b.startEpisodeNum && a.endEpisodeNum === b.endEpisodeNum;
}

export async function jumpClipBoundaryToAnchor(request: JumpClipToAnchorInputDto): Promise<CutPlanSessionDto> {
  const input = parseIpcRequest("jumpClipToAnchor", request);
  const { sessionId, clipNo, target } = input;
  const snapshot = requireSeriesSession(sessionId);
  const original = requireSeriesRow(snapshot, clipNo);
  const candidate = jumpCandidate(snapshot, input);
  const episodes = snapshot.inspection.episodes;
  const fp = computeDramaFingerprint(episodes);
  const audioIndex = loadCachedAudioIndex(fp) ?? [];
  const bounds = computeSeriesGateBounds(snapshot);
  // Only the chosen sentence is eligible. Never let the batch gate substitute a nearby ending.
  const gate = await verifyAndRepairCutPlanAudioGate({
    rows: [candidate], episodes, audioIndex, anchors: [], ...bounds,
    subtitles: loadCachedSubtitles(fp)?.lines ?? [], subtitleSource: snapshot.subtitleSource,
    minBody: bounds.minTotalSec - candidate.outroDurationSec,
    maxBody: bounds.maxTotalSec - candidate.outroDurationSec,
  });
  const checked = gate.rows[0];
  const nextVoice = gate.auditItems[0]?.nextVoiceAfterSec;
  if (!checked?.audioCheckOk || checked.postSpeechGapSec < 0.35 || (nextVoice != null && nextVoice < 0.05) ||
      (target === "start" && checked.endAbsSec !== candidate.endAbsSec) ||
      (target === "end" && checked.startAbsSec !== candidate.startAbsSec)) {
    throw new Error(`第 ${clipNo} 条音频复核未通过，请检查素材和句尾静音，或重新选句`);
  }
  const end = checked.endAnchorId ? requireAnchor(snapshot, checked.endAnchorId) : null;
  if (end && (checked.endAbsSec < end.absEndSec + 0.35 - 0.001 ||
      (end.nextVoiceAbsSec !== null && checked.endAbsSec > end.nextVoiceAbsSec - 0.05 + 0.001))) {
    throw new Error(`第 ${clipNo} 条句尾与下一句间隔不足，请重新选句`);
  }
  const audited = { ...checked };
  await auditAndRepairSeriesRows({ rows: [audited], episodes, audioIndex, ...bounds, diffs: [], checkVisualTail: true });
  // Oracle auto-trims invalidate the exact cut that was measured above.
  if (!sameBoundaries(audited, checked) || audited.health?.status === "blocked") {
    throw new Error(`第 ${clipNo} 条体检未通过，请检查黑尾、静音或重新选句`);
  }
  const [openThumbDataUrl, endThumbDataUrl] = await Promise.all([
    extractFrameThumbDataUrl(episodes, Math.min(checked.endAbsSec, checked.startAbsSec + 0.55)),
    extractFrameThumbDataUrl(episodes, Math.max(checked.startAbsSec + 0.25, checked.endAbsSec - 0.85)),
  ]);

  return withSeriesSessionWriteLock(sessionId, () => {
    const latest = requireSeriesSession(sessionId);
    const current = requireSeriesRow(latest, clipNo);
    const anchor = requireAnchor(latest, input.anchorId);
    const oldAnchor = requireAnchor(snapshot, input.anchorId);
    if (!sameBoundaries(original, current) || anchor.episodeNum !== oldAnchor.episodeNum ||
        anchor.absStartSec !== oldAnchor.absStartSec || anchor.absEndSec !== oldAnchor.absEndSec ||
        anchor.nextVoiceAbsSec !== oldAnchor.nextVoiceAbsSec || latest.createdAt !== snapshot.createdAt ||
        JSON.stringify(latest.inspection.episodes) !== JSON.stringify(episodes)) {
      throw new Error(`第 ${clipNo} 条或锚点已变化，请刷新后重新选句`);
    }
    // Rebuild from current fields so concurrent text, title, gain, outro and packaging edits survive.
    const merged = jumpCandidate(latest, input);
    if (!sameBoundaries(merged, candidate)) throw new Error(`第 ${clipNo} 条切点已变化，请刷新后重试`);
    const bodyDurationSec = checked.bodyDurationSec;
    const committed: CutRowDto = {
      ...merged,
      startAbsSec: checked.startAbsSec, startLocalSec: checked.startLocalSec, startLeadSec: checked.startLeadSec,
      endAbsSec: checked.endAbsSec, endLocalSec: checked.endLocalSec, bodyDurationSec,
      totalDurationSec: Math.round((bodyDurationSec + current.outroDurationSec) * 100) / 100,
      postSpeechGapSec: checked.postSpeechGapSec, audioCheckOk: checked.audioCheckOk, audioNote: checked.audioNote,
      health: audited.health, openThumbDataUrl, endThumbDataUrl,
    };
    ensureJumpAllowed(latest, committed);
    latest.rows[latest.rows.indexOf(current)] = committed;
    revalidateSession(latest);
    if (!latest.validation.passed) throw new Error(`第 ${clipNo} 条跳切后排片冲突，请检查集序、时长和首尾复用`);
    latest.healthSummary = summarizeBatchHealth(latest.rows);
    savePlanSession(latest);
    return latest;
  });
}

function sameSeriesRowStart(a: CutRowDto, b: CutRowDto): boolean {
  if (a.startAnchorId && b.startAnchorId) return a.startAnchorId === b.startAnchorId;
  return a.openText === b.openText && Math.abs(a.startAbsSec - b.startAbsSec) <= 0.01;
}

/**
 * Locate the row from the snapshot used before an await.  `no` is preferred
 * when it still points at the same opening, then anchor/time identity is used
 * so deletion and renumbering cannot accidentally target a different row.
 */
function findLatestSeriesRowIndex(
  rows: CutRowDto[],
  original: CutRowDto,
  requireOriginalEnding: boolean,
): number {
  const matches = (row: CutRowDto) =>
    sameSeriesRowStart(row, original) &&
    (!requireOriginalEnding ||
      (original.endAnchorId
        ? row.endAnchorId === original.endAnchorId
        : row.endText === original.endText && Math.abs(row.endAbsSec - original.endAbsSec) <= 0.01));
  const sameNo = rows.findIndex((row) => row.no === original.no && matches(row));
  if (sameNo >= 0) return sameNo;
  const exact = rows.findIndex(
    (row) =>
      matches(row),
  );
  if (exact >= 0) return exact;

  if (!requireOriginalEnding) {
    return rows.findIndex((row) => sameSeriesRowStart(row, original));
  }
  return -1;
}

/**
 * 短剧切片 Step 2 交互微调与体检自愈深模块（前/后句微调、波形精修、衍生变体、换结尾、删除与单条/批量一键修复）。
 */

/**
 * I6: 按当前 row.startAbsSec / row.endAbsSec 定位最近锚点（同时核对锚点原始边界与 snap 对齐点），
 * 供精确修剪后 anchorId 置空时微调/换尾/衍生变体稳定恢复，绝不跳回旧锚点。
 */
function findNearestStartAnchor(
  anchors: SentenceAnchorDto[],
  episodes: EpisodeItemDto[],
  targetAbsSec: number,
): { anchor: SentenceAnchorDto; distance: number } | null {
  if (anchors.length === 0) return null;
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  let best: { anchor: SentenceAnchorDto; distance: number } | null = null;
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    const ep = epByNum.get(anchor.episodeNum) ?? episodes[0];
    let snappedStart = anchor.absStartSec;
    if (ep) {
      const prev = i > 0 ? anchors[i - 1] : undefined;
      snappedStart = snapStartSec(anchor, prev, ep).startAbsSec;
    }
    const distance = Math.min(
      Math.abs(anchor.absStartSec - targetAbsSec),
      Math.abs(snappedStart - targetAbsSec),
    );
    if (!best || distance < best.distance) {
      best = { anchor, distance };
    }
  }
  return best;
}

function findNearestEndAnchor(
  anchors: SentenceAnchorDto[],
  episodes: EpisodeItemDto[],
  targetAbsSec: number,
): { anchor: SentenceAnchorDto; distance: number } | null {
  if (anchors.length === 0) return null;
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  let best: { anchor: SentenceAnchorDto; distance: number } | null = null;
  for (const anchor of anchors) {
    const ep = epByNum.get(anchor.episodeNum) ?? episodes[0];
    const paddedEnd = anchor.absEndSec + 0.38;
    let snappedEnd = paddedEnd;
    if (ep) {
      snappedEnd = snapEndSec(anchor, ep).endAbsSec;
    }
    const distance = Math.min(
      Math.abs(paddedEnd - targetAbsSec),
      Math.abs(snappedEnd - targetAbsSec),
    );
    if (!best || distance < best.distance) {
      best = { anchor, distance };
    }
  }
  return best;
}

export function computeSeriesGateBounds(session: CutPlanSessionDto): {
  minTotalSec: number;
  maxTotalSec: number;
} {
  const avgOutro =
    session.inspection.outros.length > 0
      ? session.inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) /
        session.inspection.outros.length
      : 0;
  const footageShort = session.inspection.totalDurationSec + avgOutro < session.minDurationSec;
  const minTotalSec = footageShort
    ? Math.max(8, Math.floor(session.inspection.totalDurationSec * 0.25))
    : session.minDurationSec;
  const maxTotalSec = footageShort
    ? Math.ceil(session.inspection.totalDurationSec + avgOutro + 5)
    : session.maxDurationSec;
  return { minTotalSec, maxTotalSec };
}

export function refreshSeriesRowsHealthForSession(
  session: CutPlanSessionDto,
  rows: CutRowDto[],
  allowAutoTrim = false,
): BatchHealthSummaryDto {
  const { minTotalSec, maxTotalSec } = computeSeriesGateBounds(session);
  return evaluateSeriesRowsHealthSync({
    rows,
    episodes: session.inspection.episodes,
    minTotalSec,
    maxTotalSec,
    allowAutoTrim,
  }).summary;
}

/**
 * 一键将某条成片的「开头句」或「结尾钩子句」切换为前一句 / 下一句，并自动重新吸附人声包络 + 重算全表校验。
 */
export function nudgeSessionClipSentence(input: NudgeClipInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请重新生成排片");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const row = session.rows[rowIdx];

  const anchors = session.anchors;
  const anchorById = new Map(anchors.map((a, idx) => [a.id, { anchor: a, idx }]));

  let startAnc =
    (row.startAnchorId ? anchorById.get(row.startAnchorId)?.anchor : undefined) ??
    findNearestStartAnchor(anchors, session.inspection.episodes, row.startAbsSec)?.anchor ??
    anchors[0];
  let endAnc =
    (row.endAnchorId ? anchorById.get(row.endAnchorId)?.anchor : undefined) ??
    findNearestEndAnchor(anchors, session.inspection.episodes, row.endAbsSec)?.anchor ??
    anchors[anchors.length - 1];

  if (input.target === "start") {
    const curIdx = anchors.findIndex((a) => a.id === startAnc.id);
    const nextIdx = Math.max(0, Math.min(anchors.length - 2, curIdx + input.direction));
    if (anchors[nextIdx].absStartSec < endAnc.absEndSec - 3) {
      startAnc = anchors[nextIdx];
    }
  } else {
    const curIdx = anchors.findIndex((a) => a.id === endAnc.id);
    let chosenIdx = Math.max(1, Math.min(anchors.length - 1, curIdx + input.direction));
    for (let step = 1; step <= 3; step++) {
      const candIdx = curIdx + input.direction * step;
      if (candIdx >= 1 && candIdx < anchors.length) {
        if (
          anchors[candIdx].absEndSec > startAnc.absStartSec + 5 &&
          anchors[candIdx].postSilenceSec >= 0.35
        ) {
          chosenIdx = candIdx;
          break;
        }
      }
    }
    if (anchors[chosenIdx].absEndSec > startAnc.absStartSec + 3) {
      endAnc = anchors[chosenIdx];
    }
  }

  const outro = row.outroId
    ? session.inspection.outros.find((o) => o.id === row.outroId) ?? null
    : null;

  const updatedRow = buildRowFromAnchors({
    no: row.no,
    title: row.title,
    origin: "user_edited",
    startAnchor: startAnc,
    endAnchor: endAnc,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });
  updatedRow.openThumbDataUrl = row.openThumbDataUrl ?? null;
  updatedRow.endThumbDataUrl = row.endThumbDataUrl ?? null;
  updatedRow.audioGainDb = row.audioGainDb;
  updatedRow.locked = row.locked;

  const nextRows = normalizeSeriesRowOpenings([...session.rows].map((item, index) => index === rowIdx ? updatedRow : item));
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);

  const validation = computeSeriesValidation(
    nextRows,
    {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
    },
    session.inspection.totalDurationSec,
  );

  const updatedSession: CutPlanSessionDto = {
    ...session,
    rows: nextRows,
    healthSummary,
    validation,
  };
  savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_nudge",
    clipNo: row.no,
    field: input.target === "start" ? "startAnchor" : "endAnchor",
    beforeValue:
      input.target === "start"
        ? `${row.startAbsSec.toFixed(2)}s (「${row.openText.slice(0, 24)}」)`
        : `${row.endAbsSec.toFixed(2)}s (「${row.endText.slice(0, 24)}」)`,
    afterValue:
      input.target === "start"
        ? `${updatedRow.startAbsSec.toFixed(2)}s (「${updatedRow.openText.slice(0, 24)}」)`
        : `${updatedRow.endAbsSec.toFixed(2)}s (「${updatedRow.endText.slice(0, 24)}」)`,
    reason: `用户点击${input.target === "start" ? "开头" : "结尾"}${input.direction === -1 ? "前一句" : "后一句"}微调`,
  });
  return updatedSession;
}

function retainedAnchorGap(anchor: SentenceAnchorDto, endAbsSec: number): number {
  const retained = Math.round((endAbsSec - anchor.absEndSec) * 1000) / 1000;
  return Math.max(0, Math.min(anchor.postSilenceSec, retained));
}

function recheckTrimmedEnd(session: CutPlanSessionDto, row: CutRowDto, updateText: boolean): void {
  row.endAnchorId = null;
  row.audioCheckOk = false;
  row.postSpeechGapSec = 0;
  row.audioNote = "切点已手动调整，尚未完成音频实测，请复检或试听";

  // 最近的句子只用于定位。通过条件是实际吸附点及剪入成片的留白，不能沿用旧 PCM 结论。
  const episodes = session.inspection.episodes;
  const anchor = findNearestEndAnchor(session.anchors, episodes, row.endAbsSec)?.anchor;
  if (!anchor || row.endAbsSec <= anchor.absEndSec) return;
  if (anchor.nextVoiceAbsSec !== null && row.endAbsSec >= anchor.nextVoiceAbsSec) return;
  const episode = episodes.find((ep) => ep.episodeNum === anchor.episodeNum);
  if (!episode || row.endAbsSec > episode.absStartSec + episode.durationSec) return;

  const snapped = snapEndSec(anchor, episode);
  const exactHit = row.endAbsSec === snapped.endAbsSec;
  const withinPause = row.endAbsSec <= anchor.absEndSec + anchor.postSilenceSec;
  if (!exactHit && !withinPause) return;
  const gap = retainedAnchorGap(anchor, row.endAbsSec);
  row.postSpeechGapSec = gap;
  if (gap < 0.35) {
    row.audioNote = `尾点停顿不足（${gap.toFixed(2)}s），请复检`;
    return;
  }
  if (!exactHit || !withinPause || !snapped.ok) return;
  row.endAnchorId = anchor.id;
  row.audioCheckOk = true;
  row.audioNote = `锚点包络确认句尾留白 +${gap.toFixed(2)}s`;
  if (updateText) row.endText = anchor.text;
}

export function updateSessionClipRow(input: UpdateClipRowInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const prev = session.rows[rowIdx];
  // 记录缺失不代表用户关闭了片尾，保留原选择供会话导出预检。
  const outroId = input.outroId !== undefined ? input.outroId : prev.outroId;
  const outro = outroId ? session.inspection.outros.find((o) => o.id === outroId) ?? null : null;
  const sameOutro = outroId && outroId === prev.outroId;
  const outroFileName = outro?.fileName ?? (sameOutro ? prev.outroFileName : null);
  const outroDurationSec = outro
    ? Math.round(outro.durationSec * 100) / 100
    : sameOutro ? prev.outroDurationSec : 0;

  if (input.startAnchorId || input.endAnchorId) {
    const startAnc =
      (input.startAnchorId
        ? session.anchors.find((a) => a.id === input.startAnchorId)
        : undefined) ??
      (prev.startAnchorId
        ? session.anchors.find((a) => a.id === prev.startAnchorId)
        : undefined) ??
      findNearestStartAnchor(session.anchors, session.inspection.episodes, prev.startAbsSec)?.anchor;
    const endAnc =
      (input.endAnchorId
        ? session.anchors.find((a) => a.id === input.endAnchorId)
        : undefined) ??
      (prev.endAnchorId
        ? session.anchors.find((a) => a.id === prev.endAnchorId)
        : undefined) ??
      findNearestEndAnchor(session.anchors, session.inspection.episodes, prev.endAbsSec)?.anchor;
    if (startAnc && endAnc && endAnc.absEndSec > startAnc.absStartSec + 3) {
      const rebuilt = buildRowFromAnchors({
        no: prev.no,
        title: input.title ?? prev.title,
        origin: "user_edited",
        startAnchor: startAnc,
        endAnchor: endAnc,
        allAnchors: session.anchors,
        episodes: session.inspection.episodes,
        outro,
      });
      if (outroId && !outro) {
        rebuilt.outroId = outroId;
        rebuilt.outroFileName = outroFileName;
        rebuilt.outroDurationSec = outroDurationSec;
        rebuilt.totalDurationSec = Math.round((rebuilt.bodyDurationSec + outroDurationSec) * 100) / 100;
      }
      rebuilt.openThumbDataUrl = prev.openThumbDataUrl ?? null;
      rebuilt.endThumbDataUrl = prev.endThumbDataUrl ?? null;
      rebuilt.audioGainDb = prev.audioGainDb;
      rebuilt.locked = prev.locked;
      const nextRows = [...session.rows];
      nextRows[rowIdx] = rebuilt;
      const enriched = verifyAndEnrichRationales({
        rows: nextRows,
        anchors: session.anchors,
        episodes: session.inspection.episodes,
      });
      const normalizedRows = normalizeSeriesRowOpenings(enriched.rows);
      const healthSummary = refreshSeriesRowsHealthForSession(session, normalizedRows, false);
      const validation = computeSeriesValidation(
        normalizedRows,
        {
          clipCount: session.clipCountTarget,
          minDurationSec: session.minDurationSec,
          maxDurationSec: session.maxDurationSec,
        },
        session.inspection.totalDurationSec,
      );
      const updatedSession: CutPlanSessionDto = {
        ...session,
        rows: normalizedRows,
        healthSummary,
        validation,
      };
      savePlanSession(updatedSession);
      appendUserMutationDiff(updatedSession, {
        round: "user_edit",
        clipNo: prev.no,
        field: input.startAnchorId ? "startAnchor" : "endAnchor",
        beforeValue: `${prev.startAbsSec.toFixed(2)}s (「${prev.openText.slice(0, 24)}」)`,
        afterValue: `${rebuilt.startAbsSec.toFixed(2)}s (「${rebuilt.openText.slice(0, 24)}」)`,
        reason: "用户从落选对比池一键切换锚点",
      });
      return updatedSession;
    }
  }

  const startAbsSec = input.startAbsSec !== undefined ? input.startAbsSec : prev.startAbsSec;
  const endAbsSec =
    input.endAbsSec !== undefined
      ? Math.max(startAbsSec + 1, input.endAbsSec)
      : Math.max(startAbsSec + 1, prev.endAbsSec);

  const startLoc = locateAtAbsSec(session.inspection.episodes, startAbsSec);
  const endLoc = locateAtAbsSec(session.inspection.episodes, endAbsSec);
  const bodyDurationSec = Math.round((endAbsSec - startAbsSec) * 100) / 100;

  const nextRow = {
    ...prev,
    title: input.title !== undefined ? input.title : prev.title,
    startAbsSec: Math.round(startAbsSec * 100) / 100,
    endAbsSec: Math.round(endAbsSec * 100) / 100,
    bodyDurationSec,
    outroId,
    outroFileName,
    outroDurationSec,
    totalDurationSec: Math.round((bodyDurationSec + outroDurationSec) * 100) / 100,
    startEpisodeNum: startLoc.episode.episodeNum,
    startLocalSec: startLoc.localSec,
    endEpisodeNum: endLoc.episode.episodeNum,
    endLocalSec: endLoc.localSec,
    openText: input.openText !== undefined ? input.openText : prev.openText,
    endText: input.endText !== undefined ? input.endText : prev.endText,
    audioGainDb:
      input.audioGainDb !== undefined
        ? clampUserVolumeOffsetDb(input.audioGainDb)
        : prev.audioGainDb,
    locked: input.locked !== undefined ? input.locked : prev.locked,
  };

  // I6/I-4: 精确修剪后按「实际变化」同步锚点 ID；非锚点落点必须显式置 null，
  // 避免后续微调读取旧锚点跳回旧位置。仅改 startAbsSec 把 endAbsSec 顶高时同样要重算 endAnchorId。
  const startChanged = nextRow.startAbsSec !== prev.startAbsSec;
  const endChanged = nextRow.endAbsSec !== prev.endAbsSec;
  if (startChanged) {
    const matchedStart = findNearestStartAnchor(
      session.anchors,
      session.inspection.episodes,
      nextRow.startAbsSec,
    );
    // I-4: 落点晚于命中锚点开口超过 0.05s 属于「非锚点落点」（已剪进句内），必须置 null。
    const validStartHit =
      matchedStart !== null &&
      matchedStart.distance <= 0.45 &&
      nextRow.startAbsSec <= matchedStart.anchor.absStartSec + 0.05;
    if (validStartHit) {
      nextRow.startAnchorId = matchedStart.anchor.id;
      nextRow.startLeadSec =
        Math.round(Math.max(0, matchedStart.anchor.absStartSec - nextRow.startAbsSec) * 100) / 100;
      if (input.openText === undefined) {
        nextRow.openText = matchedStart.anchor.text;
      }
    } else {
      nextRow.startAnchorId = null;
    }
  }

  if (startChanged || endChanged) {
    recheckTrimmedEnd(session, nextRow, endChanged && input.endText === undefined);
  }

  const nextRows = [...session.rows];
  nextRows[rowIdx] = nextRow;
  if (input.openText !== undefined && nextRow.startAnchorId) {
    const nextText = nextRow.openText;
    for (let index = 0; index < nextRows.length; index++) {
      if (index !== rowIdx && nextRows[index].startAnchorId === nextRow.startAnchorId) {
        nextRows[index] = { ...nextRows[index], openText: nextText };
      }
    }
  }
  const normalizedRows = normalizeSeriesRowOpenings(nextRows);
  const healthSummary = refreshSeriesRowsHealthForSession(session, normalizedRows, false);

  const validation = computeSeriesValidation(
    normalizedRows,
    {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
    },
    session.inspection.totalDurationSec,
  );

  const updatedSession: CutPlanSessionDto = {
    ...session,
    rows: normalizedRows,
    healthSummary,
    validation,
  };
  savePlanSession(updatedSession);
  return updatedSession;
}

/**
 * 异步刷新单条成片的开头/结尾缩略图（供 IPC 在微调切点后自动调用，保持 nudge/update 同步兼容）。
 */
export async function refreshSessionClipThumbnails(
  sessionId: string,
  clipNo: number,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话");
  const idx = session.rows.findIndex((r) => r.no === clipNo);
  if (idx === -1) return session;
  const row = session.rows[idx];
  const openSec = Math.min(row.endAbsSec, row.startAbsSec + 0.55);
  const endSec = Math.max(row.startAbsSec + 0.25, row.endAbsSec - 0.85);
  const [openThumb, endThumb] = await Promise.all([
    extractFrameThumbDataUrl(session.inspection.episodes, openSec),
    extractFrameThumbDataUrl(session.inspection.episodes, endSec),
  ]);
  const latest = loadPlanSession(sessionId);
  if (!latest) return session;
  const latestIdx = latest.rows.findIndex((r) => r.no === clipNo);
  if (latestIdx === -1) return latest;
  const latestRow = latest.rows[latestIdx];
  if (
    Math.abs(latestRow.startAbsSec - row.startAbsSec) > 0.001 ||
    Math.abs(latestRow.endAbsSec - row.endAbsSec) > 0.001
  ) {
    return latest;
  }
  const nextRows = [...latest.rows];
  nextRows[latestIdx] = {
    ...latestRow,
    openThumbDataUrl: openThumb ?? latestRow.openThumbDataUrl ?? null,
    endThumbDataUrl: endThumb ?? latestRow.endThumbDataUrl ?? null,
  };
  const updated: CutPlanSessionDto = { ...latest, rows: nextRows };
  savePlanSession(updated);
  return updated;
}

/**
 * 一键「以同款爆款开头衍生不同悬念结尾」（严格守住同开头复用 ≤ 2 次 & 结尾全局唯一红线）。
 */
export async function spawnSessionClipVariant(
  input: ClipRowActionInputDto,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话，请先生成排片");

  const sourceRow = session.rows.find((r) => r.no === input.clipNo);
  if (!sourceRow) throw new Error(`找不到第 ${input.clipNo} 条成片`);

  const sameOpenCount = session.rows.filter(
    (r) =>
      r.openText === sourceRow.openText ||
      (sourceRow.startAnchorId && r.startAnchorId === sourceRow.startAnchorId),
  ).length;
  if (sameOpenCount >= 2) {
    throw new Error("该高光开头已复用达上限（最多 2 条），请选择其他爆款开头衍生");
  }

  const anchors = session.anchors;
  const startAnchor =
    (sourceRow.startAnchorId
      ? anchors.find((a) => a.id === sourceRow.startAnchorId)
      : undefined) ??
    findNearestStartAnchor(anchors, session.inspection.episodes, sourceRow.startAbsSec)?.anchor ??
    anchors[0];
  if (!startAnchor) throw new Error("当前会话缺少人声锚点，无法衍生变体");

  const usedEndIds = new Set(session.rows.map((r) => r.endAnchorId).filter(Boolean));
  const usedEndTexts = new Set(session.rows.map((r) => r.endText));
  const avgOutro =
    session.inspection.outros.length > 0
      ? session.inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) /
        session.inspection.outros.length
      : 0;
  const totalSec = session.inspection.totalDurationSec;
  const footageShort = totalSec + avgOutro < session.minDurationSec;
  const minBody = footageShort
    ? Math.max(8, totalSec * 0.25 - avgOutro)
    : Math.max(15, session.minDurationSec - avgOutro);
  const maxBody = footageShort
    ? Math.max(minBody + 8, totalSec * 0.85 - avgOutro)
    : Math.max(minBody + 15, session.maxDurationSec - avgOutro);

  const pickBestEnd = (lo: number, hi: number) => {
    let best: { anchor: (typeof anchors)[number]; score: number } | null = null;
    for (const cand of anchors) {
      if (cand.absEndSec <= startAnchor.absStartSec + 5) continue;
      if (usedEndIds.has(cand.id) || usedEndTexts.has(cand.text)) continue;
      const bodyDur = cand.absEndSec + 0.38 - startAnchor.absStartSec;
      if (bodyDur < lo || bodyDur > hi) continue;
      const diffFromSource = Math.abs(bodyDur - sourceRow.bodyDurationSec);
      const silenceBonus = cand.postSilenceSec >= 0.35 ? 45 : -25;
      const staggerBonus = diffFromSource >= 18 ? 22 : diffFromSource >= 8 ? 10 : -15;
      const score = cand.cliffhangerScore + silenceBonus + staggerBonus;
      if (!best || score > best.score) {
        best = { anchor: cand, score };
      }
    }
    return best?.anchor ?? null;
  };

  const chosenEnd =
    pickBestEnd(minBody, maxBody) ??
    pickBestEnd(Math.max(8, minBody - 25), maxBody + 35);
  if (!chosenEnd) {
    throw new Error("该开头之后暂无可用的全新悬念结尾（剩余时长不足或候选结尾已用完）");
  }

  const outro =
    session.inspection.outros.length > 0
      ? session.inspection.outros[session.rows.length % session.inspection.outros.length]
      : null;

  const variantRow = buildRowFromAnchors({
    no: session.rows.length + 1,
    title: `${sourceRow.title.slice(0, 12)}·变体`,
    origin: "user_edited",
    openTextOverride: sourceRow.openText,
    openScore: sourceRow.openScore,
    openReason: sourceRow.openReason ? `${sourceRow.openReason}（同开头变体）` : "同款爆款开头复用变体",
    startAnchor,
    endAnchor: chosenEnd,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });

  const openSec = Math.min(variantRow.endAbsSec, variantRow.startAbsSec + 0.55);
  const endSec = Math.max(variantRow.startAbsSec + 0.25, variantRow.endAbsSec - 0.85);
  const [openThumb, endThumb] = await Promise.all([
    extractFrameThumbDataUrl(session.inspection.episodes, openSec),
    extractFrameThumbDataUrl(session.inspection.episodes, endSec),
  ]);
  variantRow.openThumbDataUrl = openThumb ?? sourceRow.openThumbDataUrl ?? null;
  variantRow.endThumbDataUrl = endThumb;
  variantRow.audioGainDb = sourceRow.audioGainDb;

  return withSeriesSessionWriteLock(input.sessionId, () => {
    const latest = loadPlanSession(input.sessionId);
    if (!latest) throw new Error("找不到排片会话");
    const sourceIdx = findLatestSeriesRowIndex(latest.rows, sourceRow, true);
    if (sourceIdx < 0) throw new Error("异步衍生冲突：目标行在等待期间已被删除，未写入");
    const latestSource = latest.rows[sourceIdx];
    const latestSameOpenCount = latest.rows.filter(
      (candidate) =>
        candidate.openText === latestSource.openText ||
        (latestSource.startAnchorId && candidate.startAnchorId === latestSource.startAnchorId),
    ).length;
    if (latestSameOpenCount >= 2) {
      throw new Error("同一开头的衍生变体已达到上限，未写入");
    }
    // A spelling correction can land while the thumbnail is decoding.
    if (variantRow.endAnchorId) variantRow.endText = requireAnchor(latest, variantRow.endAnchorId).text;
    let variantForCommit = variantRow;
    if (latest.rows.some((row, idx) => idx !== sourceIdx &&
      (row.endAnchorId === variantRow.endAnchorId || row.endText === variantRow.endText))) {
      const latestStartAnchor =
        (latestSource.startAnchorId
          ? latest.anchors.find((anchor) => anchor.id === latestSource.startAnchorId)
          : undefined) ??
        findNearestStartAnchor(latest.anchors, latest.inspection.episodes, latestSource.startAbsSec)?.anchor;
      const usedEndIds = new Set(latest.rows.map((row) => row.endAnchorId).filter(Boolean));
      const usedEndTexts = new Set(latest.rows.map((row) => row.endText));
      const fallbackEnd = latestStartAnchor
        ? latest.anchors
            .filter((candidate) => {
              if (candidate.absEndSec <= latestStartAnchor.absStartSec + 5) return false;
              if (usedEndIds.has(candidate.id) || usedEndTexts.has(candidate.text)) return false;
              const duration = candidate.absEndSec + 0.38 - latestStartAnchor.absStartSec;
              return duration >= minBody && duration <= maxBody;
            })
            .sort((a, b) => b.cliffhangerScore - a.cliffhangerScore)[0]
        : undefined;
      if (!latestStartAnchor || !fallbackEnd) {
        throw new Error("异步衍生冲突：候选结尾已被其他行占用，未写入");
      }
      variantForCommit = buildRowFromAnchors({
        no: latest.rows.length + 1,
        title: `${latestSource.title.slice(0, 12)}变体`,
        origin: "user_edited",
        openTextOverride: latestSource.openText,
        openScore: latestSource.openScore,
        openReason: latestSource.openReason
          ? `${latestSource.openReason}（同开头变体）`
          : "同款爆款开头复用变体",
        startAnchor: latestStartAnchor,
        endAnchor: fallbackEnd,
        allAnchors: latest.anchors,
        episodes: latest.inspection.episodes,
        outro: latest.inspection.outros.length > 0
          ? latest.inspection.outros[latest.rows.length % latest.inspection.outros.length]
          : null,
      });
      variantForCommit.openThumbDataUrl = latestSource.openThumbDataUrl ?? null;
      variantForCommit.endThumbDataUrl = null;
      variantForCommit.audioGainDb = latestSource.audioGainDb;
    }
    const mergedVariant: CutRowDto = {
      ...variantForCommit,
      title: `${latestSource.title.slice(0, 12)}变体`,
      openText: latestSource.openText,
      openScore: latestSource.openScore,
      openReason: latestSource.openReason
        ? `${latestSource.openReason}（同开头变体）`
        : "同款爆款开头复用变体",
      openThumbDataUrl: variantForCommit === variantRow
        ? openThumb ?? latestSource.openThumbDataUrl ?? null
        : variantForCommit.openThumbDataUrl ?? latestSource.openThumbDataUrl ?? null,
      audioGainDb: latestSource.audioGainDb,
    };
    const nextRows = normalizeSeriesRowOpenings([...latest.rows, mergedVariant]
      .sort((a, b) => a.startAbsSec - b.startAbsSec || a.endAbsSec - b.endAbsSec)
      .map((row, idx) => ({ ...row, no: idx + 1 })));
    const healthSummary = refreshSeriesRowsHealthForSession(latest, nextRows, false);
    const validation = computeSeriesValidation(nextRows, {
      clipCount: nextRows.length,
      minDurationSec: latest.minDurationSec,
      maxDurationSec: latest.maxDurationSec,
      pacingStrategy: latest.pacingStrategyUsed,
    }, latest.inspection.totalDurationSec);
    const updatedSession: CutPlanSessionDto = {
      ...latest,
      clipCountTarget: nextRows.length,
      rows: nextRows,
      healthSummary,
      validation,
    };
    savePlanSession(updatedSession);
    const committedVariant = nextRows.find(
      (row) => row.endAnchorId === mergedVariant.endAnchorId && row.startAnchorId === mergedVariant.startAnchorId,
    ) ?? mergedVariant;
    appendUserMutationDiff(updatedSession, {
    round: "user_spawn_variant",
    clipNo: committedVariant.no,
    field: "spawn",
    beforeValue: `复用 #${latestSource.no} 开头`,
    afterValue: `${committedVariant.startAbsSec.toFixed(2)}–${committedVariant.endAbsSec.toFixed(2)}s`,
    reason: "用户点击衍生同开头不同悬念结尾变体",
  });
    return updatedSession;
  });
}

/**
 * 删除单条不满意的成片方案并自动重新编号与校验。
 */
export function deleteSessionClipRow(input: ClipRowActionInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");
  if (session.rows.length <= 1) {
    throw new Error("至少需要保留 1 条成片，无法全部删除");
  }
  const filtered = session.rows.filter((r) => r.no !== input.clipNo);
  if (filtered.length === session.rows.length) {
    throw new Error(`找不到第 ${input.clipNo} 条成片`);
  }
  const nextRows = normalizeSeriesRowOpenings(filtered.map((r, idx) => ({ ...r, no: idx + 1 })));
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);
  const validation = computeSeriesValidation(
    nextRows,
    {
      clipCount: nextRows.length,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed,
    },
    session.inspection.totalDurationSec,
  );
  const updatedSession: CutPlanSessionDto = {
    ...session,
    clipCountTarget: nextRows.length,
    rows: nextRows,
    healthSummary,
    validation,
  };
  savePlanSession(updatedSession);
  return updatedSession;
}

/**
 * 一键「换个悬念结尾」：保持当前开头不变，直接挑选下一个最高分、全局未用且静音 ≥0.35s 的全新结尾并刷新缩略图。
 */
export async function swapSessionClipEnding(
  input: ClipRowActionInputDto,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const row = session.rows[rowIdx];

  const anchors = session.anchors;
  const startAnchor =
    (row.startAnchorId ? anchors.find((a) => a.id === row.startAnchorId) : undefined) ??
    findNearestStartAnchor(anchors, session.inspection.episodes, row.startAbsSec)?.anchor ??
    anchors[0];
  if (!startAnchor) throw new Error("缺少起始锚点，无法切换结尾");

  const usedEndIds = new Set(session.rows.map((r) => r.endAnchorId).filter(Boolean));
  const usedEndTexts = new Set(session.rows.map((r) => r.endText));
  const avgOutro =
    session.inspection.outros.length > 0
      ? session.inspection.outros.reduce((acc, o) => acc + o.durationSec, 0) /
        session.inspection.outros.length
      : 0;
  const totalSec = session.inspection.totalDurationSec;
  const footageShort = totalSec + avgOutro < session.minDurationSec;
  const minBody = footageShort
    ? Math.max(8, totalSec * 0.25 - avgOutro)
    : Math.max(15, session.minDurationSec - avgOutro);
  const maxBody = footageShort
    ? Math.max(minBody + 8, totalSec * 0.85 - avgOutro)
    : Math.max(minBody + 15, session.maxDurationSec - avgOutro);

  const pickNextEnd = (lo: number, hi: number) => {
    const candidates = anchors
      .filter((cand) => {
        if (cand.absEndSec <= startAnchor.absStartSec + 5) return false;
        if (cand.id === row.endAnchorId || cand.text === row.endText) return false;
        if (usedEndIds.has(cand.id) || usedEndTexts.has(cand.text)) return false;
        const dur = cand.absEndSec + 0.38 - startAnchor.absStartSec;
        return dur >= lo && dur <= hi;
      })
      .sort((a, b) => {
        const cleanA = a.postSilenceSec >= 0.35 ? 40 : -20;
        const cleanB = b.postSilenceSec >= 0.35 ? 40 : -20;
        const distBonusA = Math.abs(a.absEndSec - row.endAbsSec) >= 6 ? 12 : 0;
        const distBonusB = Math.abs(b.absEndSec - row.endAbsSec) >= 6 ? 12 : 0;
        return b.cliffhangerScore + cleanB + distBonusB - (a.cliffhangerScore + cleanA + distBonusA);
      });
    return candidates[0] ?? null;
  };

  const nextEnd =
    pickNextEnd(minBody, maxBody) ??
    pickNextEnd(Math.max(8, minBody - 25), maxBody + 35);
  if (!nextEnd) {
    throw new Error("当前时长范围内暂无其他未使用的悬念结尾，可使用「前一句 / 后一句」微调");
  }

  const outro = row.outroId
    ? session.inspection.outros.find((o) => o.id === row.outroId) ?? null
    : null;
  const updatedRow = buildRowFromAnchors({
    no: row.no,
    title: row.title,
    origin: "user_edited",
    openTextOverride: row.openText,
    openScore: row.openScore,
    openReason: row.openReason,
    startAnchor,
    endAnchor: nextEnd,
    allAnchors: anchors,
    episodes: session.inspection.episodes,
    outro,
  });

  const endSec = Math.max(updatedRow.startAbsSec + 0.25, updatedRow.endAbsSec - 0.85);
  updatedRow.openThumbDataUrl = row.openThumbDataUrl ?? null;
  updatedRow.endThumbDataUrl = await extractFrameThumbDataUrl(session.inspection.episodes, endSec);
  updatedRow.audioGainDb = row.audioGainDb;
  updatedRow.locked = row.locked;

  // Media extraction above used the initial snapshot. Re-read while holding
  // the short write lock and patch only the ending fields on the latest row.
  return withSeriesSessionWriteLock(input.sessionId, () => {
    const latest = loadPlanSession(input.sessionId);
    if (!latest) throw new Error("找不到排片会话");
    const latestIdx = findLatestSeriesRowIndex(latest.rows, row, true);
    if (latestIdx < 0) {
      throw new Error("异步换尾冲突：目标行在等待期间已被删除，未写入");
    }
    const latestRow = latest.rows[latestIdx];
    if (updatedRow.endAnchorId) updatedRow.endText = requireAnchor(latest, updatedRow.endAnchorId).text;
    let endingRow = updatedRow;
    if (latest.rows.some((candidate, idx) => idx !== latestIdx &&
      (candidate.endAnchorId === endingRow.endAnchorId || candidate.endText === endingRow.endText))) {
      // Another queued operation may have claimed the preselected ending.
      // Pick the best currently-unused one so both row-level mutations commit.
      const latestStartAnchor =
        (latestRow.startAnchorId
          ? latest.anchors.find((anchor) => anchor.id === latestRow.startAnchorId)
          : undefined) ??
        findNearestStartAnchor(latest.anchors, latest.inspection.episodes, latestRow.startAbsSec)?.anchor;
      const usedEndIds = new Set(latest.rows.map((candidate) => candidate.endAnchorId).filter(Boolean));
      const usedEndTexts = new Set(latest.rows.map((candidate) => candidate.endText));
      const fallbackEnd = latestStartAnchor
        ? latest.anchors
            .filter((candidate) => {
              if (candidate.absEndSec <= latestStartAnchor.absStartSec + 5) return false;
              if (usedEndIds.has(candidate.id) || usedEndTexts.has(candidate.text)) return false;
              const duration = candidate.absEndSec + 0.38 - latestStartAnchor.absStartSec;
              return duration >= minBody && duration <= maxBody;
            })
            .sort((a, b) => b.cliffhangerScore - a.cliffhangerScore)[0]
        : undefined;
      if (!latestStartAnchor || !fallbackEnd) {
        throw new Error("异步换尾冲突：候选结尾已被其他行占用，未写入");
      }
      endingRow = buildRowFromAnchors({
        no: latestRow.no,
        title: latestRow.title,
        origin: "user_edited",
        openTextOverride: latestRow.openText,
        openScore: latestRow.openScore,
        openReason: latestRow.openReason,
        startAnchor: latestStartAnchor,
        endAnchor: fallbackEnd,
        allAnchors: latest.anchors,
        episodes: latest.inspection.episodes,
        outro: latestRow.outroId
          ? latest.inspection.outros.find((outroItem) => outroItem.id === latestRow.outroId) ?? null
          : null,
      });
      endingRow.openThumbDataUrl = latestRow.openThumbDataUrl ?? null;
      endingRow.endThumbDataUrl = latestRow.endThumbDataUrl ?? null;
      endingRow.audioGainDb = latestRow.audioGainDb;
      endingRow.locked = latestRow.locked;
    }
    const preserveLatestStart =
      latestRow.startAbsSec !== row.startAbsSec || latestRow.startAnchorId !== row.startAnchorId;
    const mergedStart = preserveLatestStart
      ? {
          startAnchorId: latestRow.startAnchorId,
          startAbsSec: latestRow.startAbsSec,
          startEpisodeNum: latestRow.startEpisodeNum,
          startLocalSec: latestRow.startLocalSec,
          startLeadSec: latestRow.startLeadSec,
        }
      : {
          startAnchorId: endingRow.startAnchorId,
          startAbsSec: endingRow.startAbsSec,
          startEpisodeNum: endingRow.startEpisodeNum,
          startLocalSec: endingRow.startLocalSec,
          startLeadSec: endingRow.startLeadSec,
        };
    const bodyDurationSec = Math.round((endingRow.endAbsSec - mergedStart.startAbsSec) * 100) / 100;
    const mergedRow: CutRowDto = {
      ...latestRow,
      ...mergedStart,
      endAnchorId: endingRow.endAnchorId,
      endAbsSec: endingRow.endAbsSec,
      endEpisodeNum: endingRow.endEpisodeNum,
      endLocalSec: endingRow.endLocalSec,
      endText: endingRow.endText,
      endZh: endingRow.endZh,
      endScore: endingRow.endScore,
      endReason: endingRow.endReason,
      postSpeechGapSec: endingRow.postSpeechGapSec,
      audioCheckOk: endingRow.audioCheckOk,
      audioNote: endingRow.audioNote,
      bodyDurationSec,
      totalDurationSec: Math.round((bodyDurationSec + latestRow.outroDurationSec) * 100) / 100,
      endThumbDataUrl: endingRow.endThumbDataUrl,
      origin: "user_edited",
    };
    const nextRows = [...latest.rows];
    nextRows[latestIdx] = mergedRow;
    const normalizedRows = normalizeSeriesRowOpenings(nextRows);
    const healthSummary = refreshSeriesRowsHealthForSession(latest, normalizedRows, false);
    const validation = computeSeriesValidation(normalizedRows, {
      clipCount: nextRows.length,
      minDurationSec: latest.minDurationSec,
      maxDurationSec: latest.maxDurationSec,
      pacingStrategy: latest.pacingStrategyUsed,
    }, latest.inspection.totalDurationSec);
    const updatedSession: CutPlanSessionDto = {
      ...latest,
      rows: normalizedRows,
      healthSummary,
      validation,
    };
    savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_swap_ending",
    clipNo: mergedRow.no,
    field: "endAnchor",
    beforeValue: `${row.endAbsSec.toFixed(2)}s (「${row.endText.slice(0, 24)}」)`,
    afterValue: `${mergedRow.endAbsSec.toFixed(2)}s (「${mergedRow.endText.slice(0, 24)}」)`,
    reason: "用户点击「换个结尾」切换为更高分安全静音结尾",
  });
    return updatedSession;
  });
}

export async function repairSeriesRowHealth(
  sessionId: string,
  clipNo: number,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话");
  const idx = session.rows.findIndex((r) => r.no === clipNo);
  if (idx < 0) throw new Error(`找不到第 ${clipNo} 条成片`);

  const original = session.rows[idx];
  const row = { ...original };
  const { minTotalSec: minTotal, maxTotalSec: maxTotal } = computeSeriesGateBounds(session);

  const fp = computeDramaFingerprint(session.inspection.episodes);
  const audioIndex = loadCachedAudioIndex(fp) ?? [];
  const cachedSubs = loadCachedSubtitles(fp);

  const gateRes = await verifyAndRepairCutPlanAudioGate({
    rows: [row],
    episodes: session.inspection.episodes,
    audioIndex,
    anchors: session.anchors,
    subtitles: cachedSubs?.lines ?? [],
    subtitleSource: session.subtitleSource,
    minBody: Math.max(8, minTotal - row.outroDurationSec),
    maxBody: Math.max(15, maxTotal - row.outroDurationSec),
    minTotalSec: minTotal,
    maxTotalSec: maxTotal,
    maxRounds: 3,
  });

  const repairedRow = gateRes.rows[0] ?? row;

  const oracleDiffs: import("../../shared/duanju-ipc").CutMutationDiffDto[] = [];
  await auditAndRepairSeriesRows({
    rows: [repairedRow],
    episodes: session.inspection.episodes,
    audioIndex,
    minTotalSec: minTotal,
    maxTotalSec: maxTotal,
    diffs: oracleDiffs,
    checkVisualTail: true,
  });

  // If still blocked due to ending/audio/duration OR shares a duplicate ending, swap to a clean unused anchor inside bounds
  let latest = loadPlanSession(sessionId);
  if (!latest) throw new Error("找不到排片会话");
  const others = latest.rows.filter((r) => r.no !== clipNo);
  const usedEndIds = new Set(others.map((r) => r.endAnchorId).filter(Boolean));
  const usedEndTexts = new Set(others.map((r) => r.endText.trim()).filter(Boolean));
  const total = session.inspection.totalDurationSec;
  const paddedEnd = (anchor: SentenceAnchorDto) => Math.min(total, Math.round((anchor.absEndSec + 0.38) * 100) / 100);
  if (repairedRow.health?.status === "blocked" || usedEndIds.has(repairedRow.endAnchorId) ||
      usedEndTexts.has(repairedRow.endText.trim())) {
    const cleanCand = session.anchors
      .filter((a) => {
        const endAbs = paddedEnd(a);
        const tot = endAbs - repairedRow.startAbsSec + repairedRow.outroDurationSec;
        return (
          tot >= minTotal &&
          tot <= maxTotal &&
          a.postSilenceSec >= 0.4 &&
          !usedEndIds.has(a.id) &&
          !usedEndTexts.has(a.text.trim())
        );
      })
      .sort((a, b) => b.cliffhangerScore - a.cliffhangerScore)[0];
    if (cleanCand) {
      repairedRow.endAnchorId = cleanCand.id;
      repairedRow.endAbsSec = paddedEnd(cleanCand);
      const endLoc = locateAtAbsSec(session.inspection.episodes, repairedRow.endAbsSec);
      repairedRow.endEpisodeNum = endLoc.episode.episodeNum;
      repairedRow.endLocalSec = endLoc.localSec;
      repairedRow.endText = cleanCand.text;
      repairedRow.postSpeechGapSec = retainedAnchorGap(cleanCand, repairedRow.endAbsSec);
      repairedRow.audioCheckOk = repairedRow.postSpeechGapSec >= 0.35;
      repairedRow.audioNote = `体检官一键换至干净句尾（+${repairedRow.postSpeechGapSec.toFixed(2)}s）`;
      repairedRow.bodyDurationSec = Math.round((repairedRow.endAbsSec - repairedRow.startAbsSec) * 100) / 100;
      repairedRow.totalDurationSec = Math.round((repairedRow.bodyDurationSec + repairedRow.outroDurationSec) * 100) / 100;
      await auditAndRepairSeriesRows({
        rows: [repairedRow],
        episodes: session.inspection.episodes,
        audioIndex,
        minTotalSec: minTotal,
        maxTotalSec: maxTotal,
        diffs: [],
        checkVisualTail: true,
      });
      // Another repair may have claimed this ending while the second visual check ran.
      latest = loadPlanSession(sessionId);
      if (!latest) throw new Error("找不到排片会话");
      if (latest.rows.some((r) => r.no !== clipNo &&
          (r.endAnchorId === cleanCand.id || r.endText.trim() === cleanCand.text.trim()))) return latest;
    }
  }

  // Async probes can overlap edits, deletion or renumbering. Only commit to the same unchanged row.
  const latestIdx = latest.rows.findIndex((r) => r.no === clipNo);
  const rowKey = (r: CutRowDto) => JSON.stringify({ ...r, health: undefined });
  if (latestIdx < 0 || rowKey(latest.rows[latestIdx]) !== rowKey(original)) return latest;
  if (repairedRow.endAbsSec > total) {
    repairedRow.endAbsSec = total;
    const endLoc = locateAtAbsSec(session.inspection.episodes, total);
    repairedRow.endEpisodeNum = endLoc.episode.episodeNum;
    repairedRow.endLocalSec = endLoc.localSec;
    repairedRow.bodyDurationSec = Math.round((total - repairedRow.startAbsSec) * 100) / 100;
    repairedRow.totalDurationSec = Math.round((repairedRow.bodyDurationSec + repairedRow.outroDurationSec) * 100) / 100;
  }
  latest.rows[latestIdx] = repairedRow;
  // The evaluator mutates health in place. Preserve other rows' full visual checks.
  const visualTailCheck = repairedRow.health?.checks.find(
    (c) => c.gate === "tail_silence_black" && c.metric?.includes("黑尾"),
  );
  evaluateSeriesRowsHealthSync({
    rows: latest.rows.map((r) => r === repairedRow ? r : { ...r }),
    episodes: latest.inspection.episodes,
    ...computeSeriesGateBounds(latest),
    allowAutoTrim: false,
  });
  if (visualTailCheck && repairedRow.health) {
    const mergedChecks = repairedRow.health.checks.map((c) =>
      c.gate === "tail_silence_black" ? visualTailCheck : c,
    );
    const hasBlocked = mergedChecks.some((c) => c.status === "blocked");
    const hasWarn = mergedChecks.some((c) => c.status === "repaired_warn");
    repairedRow.health = {
      ...repairedRow.health,
      status: hasBlocked ? "blocked" : hasWarn ? "repaired_warn" : "pass",
      checks: mergedChecks,
      blockedReasons: mergedChecks.filter((c) => c.status === "blocked").map((c) => `${c.label}：${c.message}`),
      warnings: mergedChecks.filter((c) => c.status === "repaired_warn").map((c) => `${c.label}：${c.message}`),
    };
  }

  latest.rows = normalizeSeriesRowOpenings(latest.rows);
  latest.healthSummary = summarizeBatchHealth(latest.rows);
  latest.validation = computeSeriesValidation(
    latest.rows,
    {
      clipCount: latest.clipCountTarget,
      minDurationSec: latest.minDurationSec,
      maxDurationSec: latest.maxDurationSec,
      pacingStrategy: latest.pacingStrategyUsed ?? "balanced",
    },
    latest.inspection.totalDurationSec,
  );
  savePlanSession(latest);
  for (const d of [...gateRes.diffs, ...oracleDiffs]) {
    appendUserMutationDiff(latest, d);
  }
  return latest;
}

export async function repairAllSeriesRowsHealth(sessionId: string): Promise<CutPlanSessionDto> {
  let session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话");
  const targetNos = session.rows
    .filter((r) => r.health?.status !== "pass")
    .map((r) => r.no);
  for (const clipNo of targetNos) {
    session = await repairSeriesRowHealth(sessionId, clipNo);
  }
  return session;
}
