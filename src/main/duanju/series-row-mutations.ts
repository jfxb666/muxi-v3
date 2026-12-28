import type {
  BatchHealthSummaryDto,
  ClipRowActionInputDto,
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  NudgeClipInputDto,
  SentenceAnchorDto,
  UpdateClipRowInputDto,
} from "../../shared/duanju-ipc";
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
  validateCutPlan,
  verifyAndEnrichRationales,
} from "./cut-planner";
import { clampUserVolumeOffsetDb } from "./mashup-policy";
import { appendUserMutationDiff } from "./run-ledger";
import { locateAtAbsSec } from "./timeline-probe";
import { extractFrameThumbDataUrl } from "./vision-storyboard";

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

  const nextRows = [...session.rows];
  nextRows[rowIdx] = updatedRow;
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);

  const validation = validateCutPlan(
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

export function updateSessionClipRow(input: UpdateClipRowInputDto): CutPlanSessionDto {
  const session = loadPlanSession(input.sessionId);
  if (!session) throw new Error("找不到排片会话");

  const rowIdx = session.rows.findIndex((r) => r.no === input.clipNo);
  if (rowIdx === -1) throw new Error(`找不到第 ${input.clipNo} 条成片`);
  const prev = session.rows[rowIdx];

  if (input.startAnchorId || input.endAnchorId) {
    const startAnc =
      (input.startAnchorId
        ? session.anchors.find((a) => a.id === input.startAnchorId)
        : undefined) ??
      (prev.startAnchorId
        ? session.anchors.find((a) => a.id === prev.startAnchorId)
        : undefined) ??
      session.anchors[0];
    const endAnc =
      (input.endAnchorId
        ? session.anchors.find((a) => a.id === input.endAnchorId)
        : undefined) ??
      (prev.endAnchorId
        ? session.anchors.find((a) => a.id === prev.endAnchorId)
        : undefined) ??
      session.anchors[session.anchors.length - 1];
    if (startAnc && endAnc && endAnc.absEndSec > startAnc.absStartSec + 3) {
      const outroId = input.outroId !== undefined ? input.outroId : prev.outroId;
      const outro = outroId
        ? session.inspection.outros.find((o) => o.id === outroId) ?? null
        : null;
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
      const healthSummary = refreshSeriesRowsHealthForSession(session, enriched.rows, false);
      const validation = validateCutPlan(
        enriched.rows,
        {
          clipCount: session.clipCountTarget,
          minDurationSec: session.minDurationSec,
          maxDurationSec: session.maxDurationSec,
        },
        session.inspection.totalDurationSec,
      );
      const updatedSession: CutPlanSessionDto = {
        ...session,
        rows: enriched.rows,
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

  const outroId = input.outroId !== undefined ? input.outroId : prev.outroId;
  const outro = outroId
    ? session.inspection.outros.find((o) => o.id === outroId) ?? null
    : null;

  const startLoc = locateAtAbsSec(session.inspection.episodes, startAbsSec);
  const endLoc = locateAtAbsSec(session.inspection.episodes, endAbsSec);
  const bodyDurationSec = Math.round((endAbsSec - startAbsSec) * 100) / 100;
  const outroDurationSec = outro ? Math.round(outro.durationSec * 100) / 100 : 0;

  const nextRow = {
    ...prev,
    title: input.title !== undefined ? input.title : prev.title,
    startAbsSec: Math.round(startAbsSec * 100) / 100,
    endAbsSec: Math.round(endAbsSec * 100) / 100,
    bodyDurationSec,
    outroId: outro?.id ?? null,
    outroFileName: outro?.fileName ?? null,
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
  if (Math.abs(nextRow.startAbsSec - prev.startAbsSec) > 0.001) {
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

  if (Math.abs(nextRow.endAbsSec - prev.endAbsSec) > 0.001) {
    const matchedEnd = findNearestEndAnchor(
      session.anchors,
      session.inspection.episodes,
      nextRow.endAbsSec,
    );
    if (matchedEnd && matchedEnd.distance <= 0.45) {
      nextRow.endAnchorId = matchedEnd.anchor.id;
      nextRow.postSpeechGapSec = Math.min(0.45, matchedEnd.anchor.postSilenceSec);
      nextRow.audioCheckOk = matchedEnd.anchor.postSilenceSec >= 0.25;
      if (input.endText === undefined) {
        nextRow.endText = matchedEnd.anchor.text;
      }
    } else {
      nextRow.endAnchorId = null;
    }
  }

  const nextRows = [...session.rows];
  nextRows[rowIdx] = nextRow;
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);

  const validation = validateCutPlan(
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

  const nextRows = [...session.rows, variantRow]
    .sort((a, b) => a.startAbsSec - b.startAbsSec || a.endAbsSec - b.endAbsSec)
    .map((r, idx) => ({ ...r, no: idx + 1 }));
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);

  const validation = validateCutPlan(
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
  appendUserMutationDiff(updatedSession, {
    round: "user_spawn_variant",
    clipNo: variantRow.no,
    field: "spawn",
    beforeValue: `复用 #${sourceRow.no} 开头`,
    afterValue: `${variantRow.startAbsSec.toFixed(2)}–${variantRow.endAbsSec.toFixed(2)}s`,
    reason: "用户点击衍生同开头不同悬念结尾变体",
  });
  return updatedSession;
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
  const nextRows = filtered.map((r, idx) => ({ ...r, no: idx + 1 }));
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);
  const validation = validateCutPlan(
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

  const nextRows = [...session.rows];
  nextRows[rowIdx] = updatedRow;
  const healthSummary = refreshSeriesRowsHealthForSession(session, nextRows, false);

  const validation = validateCutPlan(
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
    rows: nextRows,
    healthSummary,
    validation,
  };
  savePlanSession(updatedSession);
  appendUserMutationDiff(updatedSession, {
    round: "user_swap_ending",
    clipNo: row.no,
    field: "endAnchor",
    beforeValue: `${row.endAbsSec.toFixed(2)}s (「${row.endText.slice(0, 24)}」)`,
    afterValue: `${updatedRow.endAbsSec.toFixed(2)}s (「${updatedRow.endText.slice(0, 24)}」)`,
    reason: "用户点击「换个结尾」切换为更高分安全静音结尾",
  });
  return updatedSession;
}

export async function repairSeriesRowHealth(
  sessionId: string,
  clipNo: number,
): Promise<CutPlanSessionDto> {
  const session = loadPlanSession(sessionId);
  if (!session) throw new Error("找不到排片会话");
  const idx = session.rows.findIndex((r) => r.no === clipNo);
  if (idx < 0) throw new Error(`找不到第 ${clipNo} 条成片`);

  const row = session.rows[idx];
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
  session.rows[idx] = repairedRow;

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
  const hasDuplicateEnding = session.rows.some(
    (r) =>
      r.no !== clipNo &&
      ((repairedRow.endAnchorId && r.endAnchorId === repairedRow.endAnchorId) ||
        (repairedRow.endText && r.endText === repairedRow.endText)),
  );
  if (repairedRow.health?.status === "blocked" || hasDuplicateEnding) {
    const usedEndIds = new Set(
      session.rows.filter((r) => r.no !== clipNo).map((r) => r.endAnchorId).filter(Boolean),
    );
    const cleanCand = session.anchors
      .filter((a) => {
        const endAbs = a.absEndSec + 0.38;
        const tot = endAbs - repairedRow.startAbsSec + repairedRow.outroDurationSec;
        return (
          tot >= minTotal &&
          tot <= maxTotal &&
          a.postSilenceSec >= 0.4 &&
          !usedEndIds.has(a.id)
        );
      })
      .sort((a, b) => b.cliffhangerScore - a.cliffhangerScore)[0];
    if (cleanCand) {
      repairedRow.endAnchorId = cleanCand.id;
      repairedRow.endAbsSec = Math.round((cleanCand.absEndSec + 0.38) * 100) / 100;
      const endLoc = locateAtAbsSec(session.inspection.episodes, repairedRow.endAbsSec);
      repairedRow.endEpisodeNum = endLoc.episode.episodeNum;
      repairedRow.endLocalSec = endLoc.localSec;
      repairedRow.endText = cleanCand.text;
      repairedRow.postSpeechGapSec = Math.min(0.45, cleanCand.postSilenceSec);
      repairedRow.audioCheckOk = true;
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
    }
  }

  // Re-evaluate batch-wide uniqueness across all rows while preserving visual black-tail findings on repairedRow
  const visualTailCheck = repairedRow.health?.checks.find(
    (c) => c.gate === "tail_silence_black" && c.metric?.includes("黑尾"),
  );
  evaluateSeriesRowsHealthSync({
    rows: session.rows,
    episodes: session.inspection.episodes,
    minTotalSec: minTotal,
    maxTotalSec: maxTotal,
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

  for (const d of [...gateRes.diffs, ...oracleDiffs]) {
    appendUserMutationDiff(session, d);
  }
  session.healthSummary = summarizeBatchHealth(session.rows);
  session.validation = validateCutPlan(
    session.rows,
    {
      clipCount: session.clipCountTarget,
      minDurationSec: session.minDurationSec,
      maxDurationSec: session.maxDurationSec,
      pacingStrategy: session.pacingStrategyUsed ?? "balanced",
    },
    session.inspection.totalDurationSec,
  );
  savePlanSession(session);
  return session;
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
