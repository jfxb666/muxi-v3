import type {
  MashupCandidateEndingDto,
  MashupClipDto,
  MashupClipOrigin,
  MashupDedupRecipeDto,
  MashupDepthMode,
  MashupDirectorQualityScoreDto,
  MashupDurationMode,
  MashupHookToBodyBridgeDto,
  MashupMidSplicePointDto,
  MashupOrientationMode,
  MashupOriginalityScoreDto,
  MashupOutroSelectionMode,
  MashupSegmentDto,
  MashupSourceItemDto,
  MashupSplicePolicy,
  OutroItemDto,
  PublishedFingerprintRecordDto,
} from "../../shared/duanju-ipc";
import {
  type BodyArcAnchor,
  CONJUNCTION_CONTINUATION_PREFIX_RE,
  type EndingCandidate,
  formatHookOriginLabel,
  type HookCandidate,
  targetCanvasFor,
} from "./mashup-candidate-pools";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  pickBestOutroForOrientation,
  rebalanceClipSegmentGains,
} from "./mashup-policy";
import {
  findRealEndTextForSegment,
  linesRepeatEachOther,
  textOverlapRatio,
} from "./mashup-seam-gate";
import { evaluateSpliceContinuity } from "./mashup-splice-aligner";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 混剪正片链与全局矩阵求解器深模块（MashupChainSolver）：
 * 负责单对 (Hook, BodyArc) 的直连与兼容顺延接力链搜索、响度落差护栏、
 * 多轮唯一结尾/跨源组合矩阵求解，以及原创度/导演双轴评分。
 */

export interface BuiltChainCandidate {
  hook: HookCandidate;
  bodySegs: MashupSegmentDto[];
  bodySourceIds: string[];
  ending: EndingCandidate;
  allCandidateEndings: MashupCandidateEndingDto[];
  midSpliceCount: number;
  speedDeltaMax: number;
  primaryBody: MashupSourceItemDto;
  entryMatched: boolean;
  totalDurationSec: number;
  durationCompliant: boolean;
  score: number;
  chainKey: string;
  hookToBodyBridge?: MashupHookToBodyBridgeDto;
}

export function matchPublishedMashupSig(sourceId: string, quote: string, sig: string): boolean {
  const s = (sig || "").trim();
  if (!s) return false;
  const colon = s.indexOf(":");
  const sigSrc = colon >= 0 ? s.slice(0, colon).trim() : "";
  const sigQuote = colon >= 0 ? s.slice(colon + 1).trim() : s;
  if (sigSrc && sigSrc === sourceId) {
    if (!sigQuote || sigQuote.length < 4) return true;
    if (quote && textOverlapRatio(quote, sigQuote) >= 0.45) return true;
  }
  return Boolean(sigQuote.length >= 6 && quote.length >= 6 && textOverlapRatio(quote, sigQuote) >= 0.65);
}

/** Normalize entry group label: strip whitespace, punctuation, trailing "组" */
export function normalizeEntryGroupLabel(label: string): string {
  return label.replace(/[\s，。、；：！？""''《》]/g, "").replace(/组$/, "").toLowerCase();
}

function entryGroupMatches(a: string, b: string): boolean {
  const na = normalizeEntryGroupLabel(a);
  const nb = normalizeEntryGroupLabel(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

/** Single hard-reject predicate shared by planner, Oracle and persisted legacy sessions. */
export function isRejectedHookToBodyBridge(bridge: MashupHookToBodyBridgeDto | undefined): boolean {
  if (!bridge) return false;
  return bridge.label === "跨源倒叙重播" ||
    bridge.label === "倒叙越点" ||
    bridge.label === "跨源倒叙（无时间轴映射）" ||
    (bridge.relation === "unverified_fallback" && Boolean(bridge.riskNote?.includes("无法验证倒叙")));
}

/**
 * Evaluate the logical coherence of a hook → body connection.
 * Returns bridge DTO + score adjustment + optional hard reject.
 */
export function evaluateHookToBodyLink(options: {
  hook: HookCandidate;
  body: MashupSourceItemDto;
  arcStartSec: number;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  splicePoints: MashupMidSplicePointDto[];
  groupSources: MashupSourceItemDto[];
}): { bridge: MashupHookToBodyBridgeDto; scoreDelta: number; reject: boolean } {
  const { hook, body, arcStartSec, subtitlesBySourceId, splicePoints, groupSources } = options;

  // Extract real hookTailText (last 1-2 lines of hook) and bodyLeadText (first 1-2 lines of body)
  const hookSubs = subtitlesBySourceId.get(hook.source.id) ?? [];
  const hookTailLines = hookSubs
    .filter((l) => l.absEndSec >= hook.trimEnd - 5.0 && l.absStartSec <= hook.trimEnd + 0.3)
    .slice(-2);
  const hookTailText = hookTailLines.map((l) => l.text.trim()).join(" ").slice(0, 80);

  const bodySubs = subtitlesBySourceId.get(body.id) ?? [];
  const bodyLeadLines = bodySubs
    .filter((l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 10)
    .slice(0, 2);
  const bodyLeadText = bodyLeadLines.map((l) => l.text.trim()).join(" ").slice(0, 80);

  let relation: MashupHookToBodyBridgeDto["relation"] = "unverified_fallback";
  let label = "未验证兜底";
  let scoreDelta = 0;
  let riskNote = "";
  const details: string[] = [];

  // Check entry group match
  const entryMatched = Boolean(
    hook.bestEntryGroup && body.storyEntryGroup && entryGroupMatches(hook.bestEntryGroup, body.storyEntryGroup),
  );
  if (entryMatched) {
    relation = "entry_group_matched";
    label = "入口组匹配";
    details.push(`入口组「${hook.bestEntryGroup}」≈「${body.storyEntryGroup}」`);
  }

  // Cross-source flash forward: replay prevention
  if (hook.isFlashForward && hook.source.id !== body.id) {
    relation = relation === "entry_group_matched" ? relation : "flash_forward_payoff";
    label = relation === "entry_group_matched" ? label : "跨源倒叙回收";

    // Check if flash forward dialogue replays within body opening 25s
    const bodyOpeningLines = bodySubs
      .filter((l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 25)
      .slice(0, 6);
    const bodyOpeningText = bodyOpeningLines.map((l) => l.text).join(" ");
    // Exclude >4.8s collapsed Whisper spans; fall back to hook.text when no valid subs
    const validHookSubs = hookSubs.filter(
      (l) => l.absStartSec >= hook.trimStart - 0.2 && l.absEndSec <= hook.trimEnd + 0.2 && l.absEndSec - l.absStartSec <= 4.8,
    );
    const hookText = validHookSubs.length > 0
      ? validHookSubs.map((l) => l.text).join(" ")
      : hook.text;

    const replayOverlap = textOverlapRatio(hookText, bodyOpeningText);
    const directReplay = hookTailLines.some((hl) =>
      bodyOpeningLines.some((bl) => linesRepeatEachOther(hl.text, bl.text)),
    );

    if (replayOverlap >= 0.48 || directReplay) {
      return {
        bridge: {
          relation: "flash_forward_payoff",
          label: "跨源倒叙重播",
          hookTailText,
          bodyLeadText,
          detail: `倒叙台词在正片开头 25s 内直接重演（重叠度 ${(replayOverlap * 100).toFixed(0)}%），观众会看到两遍`,
          riskNote: "倒叙前贴与正片开头重播",
        },
        scoreDelta: -99,
        reject: true,
      };
    }

    // Map flash forward position to body timeline via compatible splice points only
    const relevantSplices = splicePoints.filter(
      (sp) =>
        sp.compatible !== false &&
        ((sp.sourceIdA === hook.source.id && sp.sourceIdB === body.id) ||
          (sp.sourceIdB === hook.source.id && sp.sourceIdA === body.id)),
    );
    if (relevantSplices.length === 0) {
      // I5: 跨源倒叙且两源之间没有任何兼容对齐点时，绝不能命名为"跨源倒叙回收"放行无风险高分！
      return {
        bridge: {
          relation: "unverified_fallback",
          label: "跨源倒叙（无时间轴映射）",
          hookTailText,
          bodyLeadText,
          detail: "两源之间缺少兼容对齐点，无法将倒叙片段映射到正片时间轴，倒叙是否越点/能否回收均未验证",
          riskNote: "两源之间缺少兼容对齐点，无法验证倒叙在正片中的位置与回收，请人工试看确认",
        },
        scoreDelta: -99,
        reject: true,
      };
    }
    if (relevantSplices.length > 0) {
      const nearest = relevantSplices.reduce((best, sp) => {
        const hookTime = sp.sourceIdA === hook.source.id ? sp.timeA : sp.timeB;
        const bodyTime = sp.sourceIdA === hook.source.id ? sp.timeB : sp.timeA;
        const dist = Math.abs(hookTime - (hook.trimStart + hook.trimEnd) / 2);
        return dist < best.dist ? { sp, hookTime, bodyTime, dist } : best;
      }, { sp: relevantSplices[0], hookTime: 0, bodyTime: 0, dist: Infinity });

      const hookSpeed = hook.source.relativeSpeedRatio ?? 1.0;
      const bodySpeed = body.relativeSpeedRatio ?? 1.0;
      const mappedBodyTime = nearest.bodyTime + ((hook.trimStart + hook.trimEnd) / 2 - nearest.hookTime) * (hookSpeed / Math.max(0.5, bodySpeed));

      if (arcStartSec > mappedBodyTime - 1.0) {
        return {
          bridge: {
            relation: "flash_forward_payoff",
            label: "倒叙越点",
            hookTailText,
            bodyLeadText,
            detail: `倒叙片段映射到正片 ${mappedBodyTime.toFixed(1)}s，但正片从 ${arcStartSec.toFixed(1)}s 起播，观众看不到倒叙回收`,
            riskNote: "正片起播点在倒叙映射点之后，倒叙无法回收",
          },
          scoreDelta: -99,
          reject: true,
        };
      }

      if (mappedBodyTime >= arcStartSec && mappedBodyTime <= arcStartSec + 35) {
        scoreDelta -= 8;
        riskNote = `倒叙映射点 ${mappedBodyTime.toFixed(1)}s 距正片起播过近（${(mappedBodyTime - arcStartSec).toFixed(0)}s），可能过近重演`;
        details.push(riskNote);
      } else {
        details.push(`倒叙映射到正片 ${mappedBodyTime.toFixed(1)}s，正片从 ${arcStartSec.toFixed(1)}s 起播`);
      }
    }
  }

  // Forbid opening pre-roll → staggered mid-body splice
  if (!hook.isFlashForward && arcStartSec > body.bodyStartSec + 2.0) {
    if (relation === "unverified_fallback") {
      relation = "staggered_mid_entry";
      label = "片头前贴接错峰中段";
    }
    scoreDelta -= 10;
    riskNote = "片头前贴直接切入正片中段起播，可能缺少前情铺垫";
    details.push(riskNote);
  }

  // Check body lead text for conjunction continuation prefix
  if (bodyLeadText && CONJUNCTION_CONTINUATION_PREFIX_RE.test(bodyLeadText)) {
    scoreDelta -= 3;
    riskNote = riskNote ? `${riskNote}；正片首句以承接词开头，可能缺少定场` : "正片首句以承接词开头，可能缺少定场";
    details.push(`正片首句「${bodyLeadText.slice(0, 20)}」以承接词开头`);
  }

  // Pre-roll type scoring
  if (hook.origin === "opening_pre_roll" || hook.origin === "asset_bank") {
    scoreDelta += 2.0;
    if (relation === "unverified_fallback") {
      relation = hook.source.id === body.id ? "continuous_same_source" : "cross_source_opening";
      label = hook.source.id === body.id ? "同源连续" : "跨源片头";
    }
  } else if (hook.origin === "source_opening_fallback") {
    scoreDelta -= 3.5;
    if (relation === "unverified_fallback") {
      relation = hook.source.id === body.id ? "continuous_same_source" : "cross_source_opening";
      label = "原片开场兜底";
    }
    details.push("原片开场兜底（非独立前贴）");
  }

  // Low quality hook penalty
  if (hook.source.qualityTier === "low") {
    scoreDelta -= 2.5;
    details.push("前贴源画质偏低");
  }

  if (hook.source.id === body.id && relation === "unverified_fallback") {
    relation = "continuous_same_source";
    label = "同源连续";
  }

  return {
    bridge: {
      relation,
      label,
      hookTailText,
      bodyLeadText,
      detail: details.join("；") || "前贴与正片衔接未检测到异常",
      ...(riskNote ? { riskNote } : {}),
    },
    scoreDelta,
    reject: false,
  };
}

export function computeOriginalityScore(options: {
  /** Count by source as well as exact interval: locked clips may lack candidate-pool hook IDs. */
  hookSourceId: string;
  bodySourceIds: string[];
  midSpliceCount: number;
  ctaStrippedOnBody: boolean;
  hasOwnOutro: boolean;
  recipe: MashupDedupRecipeDto;
  bodyQualityTier: "high" | "medium" | "low";
  blackBarFixed: boolean;
  isLongMinedFlashHook: boolean;
  isEndingUnique?: boolean;
  isAiDriven?: boolean;
}): MashupOriginalityScoreDto {
  const breakdown: MashupOriginalityScoreDto["breakdown"] = [];
  const warnings: string[] = [];

  const crossHook = options.isLongMinedFlashHook || !options.bodySourceIds.includes(options.hookSourceId);
  const hookPts = crossHook ? 25 : 9;
  breakdown.push({
    label: "前贴跨源换头 / 高光前置",
    score: hookPts,
    maxScore: 25,
    detail: options.isLongMinedFlashHook
      ? options.isAiDriven
        ? "AI 精挑剧内高冲突倒叙前置"
        : "本地规则筛选剧内高冲突倒叙前置"
      : crossHook
      ? "前贴与正片来自不同源，前 3 秒指纹独立"
      : "单源裁剪开头，建议搭配不同正片源",
  });
  if (!crossHook) warnings.push("开头与正片同源，前段视觉指纹重合度偏高");

  const uniqueEnd = options.isEndingUnique !== false;
  const structPts = (options.midSpliceCount >= 1 ? 12 : 6) + (uniqueEnd ? 10 : 2);
  breakdown.push({
    label: "主体结构错峰 / 顺延接力 & 唯一尾点",
    score: structPts,
    maxScore: 22,
    detail: `${
      options.midSpliceCount > 0 ? `兼容接力换源 ${options.midSpliceCount} 次` : "高清纯净单主源无拼凑感"
    } · ${uniqueEnd ? "悬念结尾全批唯一" : "存在重复结尾"}`,
  });
  if (!uniqueEnd) warnings.push("与其他条共享同一结尾时间点，建议换用独立悬念尾");

  const speedOk = Math.abs(options.recipe.speedRatio - 1.0) >= 0.005;
  const zoomOk = options.recipe.zoomRatio >= 1.01;
  const colorOk =
    Math.abs(options.recipe.eqBrightness) > 0 ||
    options.recipe.eqContrast !== 1.0 ||
    options.recipe.filmGrainStrength > 0;
  const dedupPts = (speedOk ? 7 : 0) + (zoomOk ? 6 : 0) + (colorOk ? 5 : 0);
  breakdown.push({
    label: "字幕安全微去重（保调变速+缩放+色域）",
    score: dedupPts,
    maxScore: 18,
    detail:
      dedupPts > 0
        ? `${options.recipe.speedRatio.toFixed(3)}x 保调 · ${Math.round(options.recipe.zoomRatio * 100)}% 安全缩放 · 轻微色域/颗粒微扰（严禁镜像）`
        : "纯原速 1.00x / 100% 原画未做像素扰动",
  });

  const ctaPts = (options.ctaStrippedOnBody ? 7 : 4) + (options.hasOwnOutro ? 6 : 2);
  breakdown.push({
    label: "去同行片尾 & 换自有尾卡",
    score: ctaPts,
    maxScore: 13,
    detail: `${options.ctaStrippedOnBody ? "已剥离同行尾卡" : "原片无同行尾卡"} · ${
      options.hasOwnOutro ? "已接自有片尾池" : "未启用自有片尾"
    }`,
  });

  const loudPts = 12;
  breakdown.push({
    label: "全片 EBU R128 响度归一化",
    score: loudPts,
    maxScore: 12,
    detail: "统一规范至 -13.0 LUFS / -1.0 dBTP 限幅，消除拼接跳音与削波",
  });

  const qualPts =
    (options.bodyQualityTier === "high" ? 7 : options.bodyQualityTier === "medium" ? 5 : 2) + 3;
  breakdown.push({
    label: "画质优选与零双黑边保障",
    score: qualPts,
    maxScore: 10,
    detail:
      options.bodyQualityTier === "low"
        ? "主体为低清源，画质偏低"
        : options.blackBarFixed
        ? "已自动裁切假黑边并还原目标画幅"
        : "原生高清画幅无黑边",
  });

  const totalScore = breakdown.reduce((acc, b) => acc + b.score, 0);
  const level: "high" | "medium" | "low" =
    totalScore >= 80 ? "high" : totalScore >= 60 ? "medium" : "low";
  return { totalScore, level, breakdown, warnings };
}

/** The one shared ending-collision ruler used by planning, mutations and export validation. */
export function areMashupEndingsColliding(
  a: { sourceId: string; endSec: number; quote: string },
  b: { sourceId: string; endSec: number; quote: string },
): boolean {
  const placeholder = new Set(["悬念自然收尾", "正片自然收尾", "人工修改后结尾（无字幕索引可提取真实末句）"]);
  if (a.sourceId === b.sourceId && Math.abs(a.endSec - b.endSec) < 7.0) return true;
  return a.quote.length >= 6 && b.quote.length >= 6 &&
    !placeholder.has(a.quote) && !placeholder.has(b.quote) &&
    textOverlapRatio(a.quote, b.quote) >= 0.72;
}

export function computeDirectorQualityScore(options: {
  hookScore: number;
  hookDurationSec: number;
  endingScore: number;
  hasDistinctHook: boolean;
  entryMatched: boolean;
  speedDeltaMax: number;
  bodyQualityTier: "high" | "medium" | "low";
  durationCompliant: boolean;
  aiDriven: boolean;
  hasBridgeRisk?: boolean;
  isTruePreRoll?: boolean;
}): MashupDirectorQualityScoreDto {
  const notes: string[] = [];
  const hookIntegrity = Math.round(
    Math.min(25, Math.max(8, (options.hookScore / 10) * 20 + (options.hookDurationSec >= 3.5 ? 5 : 2))),
  );
  const bridgePenalty = options.hasBridgeRisk ? -4 : 0;
  const truePreRollBonus = options.isTruePreRoll ? 2 : 0;
  const narrativeCoherence = Math.round(
    Math.min(25, Math.max(4, (options.aiDriven ? 17 : 11) + (options.entryMatched ? 6 : 2) + (options.hasDistinctHook ? 2 : 0) + bridgePenalty + truePreRollBonus)),
  );
  const cliffhangerTension = Math.round(Math.min(20, Math.max(6, (options.endingScore / 10) * 20)));
  const avSmoothness = Math.round(
    Math.min(
      15,
      (options.bodyQualityTier === "high" ? 8 : options.bodyQualityTier === "medium" ? 6 : 3) +
        (options.speedDeltaMax <= 0.1 ? 7 : options.speedDeltaMax <= 0.14 ? 5 : 2),
    ),
  );
  const durationCompliance = options.durationCompliant ? 15 : 4;
  if (!options.durationCompliant) notes.push("时长未命中目标区间");
  if (!options.aiDriven) notes.push("当前为本地离线降级规划（未启用云端 AI 导演）");
  if (options.speedDeltaMax > 0.14) notes.push(`跨源倍速差偏大 (${Math.round(options.speedDeltaMax * 100)}%)`);
  if (options.entryMatched) notes.push("前贴与正片入口因果高度呼应");
  if (options.hasBridgeRisk) notes.push("前贴→正片衔接存在风险，已限制导演分不得进入高分档");

  const rawTotalScore =
    hookIntegrity + narrativeCoherence + cliffhangerTension + avSmoothness + durationCompliance;
  const totalScore = options.hasBridgeRisk ? Math.min(78, rawTotalScore) : rawTotalScore;
  const level: "high" | "medium" | "low" =
    totalScore >= 82 ? "high" : totalScore >= 64 ? "medium" : "low";
  return {
    totalScore,
    level,
    hookIntegrity,
    narrativeCoherence,
    cliffhangerTension,
    avSmoothness,
    durationCompliance,
    notes,
  };
}

export function solveBestChainForPair(options: {
  hook: HookCandidate;
  body: MashupSourceItemDto;
  arcStartSec: number;
  outroDur: number;
  recipe: MashupDedupRecipeDto;
  desiredDur: number;
  requireUniqueEnding: boolean;
  groupSources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  splicePolicy: MashupSplicePolicy;
  endingsBySource: Map<string, EndingCandidate[]>;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  hardMinSec: number;
  rawMaxSec: number;
  softUpperSec: number;
  usedComboKeys: Set<string>;
  isEndingAlreadyUsed: (sourceId: string, endSec: number, quote: string) => boolean;
  hookUseCount: Map<string, number>;
  bodyArcUseCount: Map<string, number>;
  avoidFps: PublishedFingerprintRecordDto[];
}): BuiltChainCandidate | null {
  const {
    hook,
    body,
    arcStartSec,
    outroDur,
    recipe,
    desiredDur,
    requireUniqueEnding,
    groupSources,
    splicePoints,
    splicePolicy,
    endingsBySource,
    subtitlesBySourceId,
    hardMinSec,
    rawMaxSec,
    softUpperSec,
    usedComboKeys,
    isEndingAlreadyUsed,
    hookUseCount,
    bodyArcUseCount,
    avoidFps,
  } = options;

  const hookDur = Math.round((hook.trimEnd - hook.trimStart) * 100) / 100;
  const hookOut = hookDur / recipe.speedRatio;
  const minBodyOutNeeded = Math.max(15, hardMinSec - hookOut - outroDur);
  const maxBodyOutAllowed = Math.max(minBodyOutNeeded + 5, softUpperSec - hookOut - outroDur);
  const desiredBodyOut = Math.max(
    minBodyOutNeeded,
    Math.min(maxBodyOutAllowed, desiredDur - hookOut - outroDur),
  );

  // Evaluate hook → body logical coherence
  const bridgeResult = evaluateHookToBodyLink({
    hook,
    body,
    arcStartSec,
    subtitlesBySourceId,
    splicePoints,
    groupSources,
  });
  if (bridgeResult.reject) return null;

  const bodyStartArr = (subtitlesBySourceId.get(body.id) ?? []).filter(
    (l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 15,
  );
  const bodyStartLines = bodyStartArr.map((l) => l.text).join(" ");
  const hookSubs = (subtitlesBySourceId.get(hook.source.id) ?? [])
    .filter(
      (l) =>
        l.absEndSec >= hook.trimStart - 0.2 &&
        l.absStartSec <= hook.trimEnd + 0.2 &&
        l.absEndSec - l.absStartSec <= 5.0,
    )
    .slice()
    .sort((x, y) => x.absStartSec - y.absStartSec);
  const hookFullText = hookSubs.length > 0 ? hookSubs.map((l) => l.text).join(" ") : hook.text;
  const spoilerOverlap = textOverlapRatio(hookFullText, bodyStartLines);
  if (spoilerOverlap >= 0.65 && groupSources.length > 1) {
    return null;
  }

  // 同源倒叙前贴不得与正片/接力播放区间重叠（否则同一段画面/台词演两遍），
  // 且同源正片必须从倒叙点之前回放（倒叙 → 回顾），绝不允许从倒叙点之后向前跳剧情。
  const overlapsHookRange = (sourceId: string, segStart: number, segEnd: number): boolean =>
    hook.isFlashForward &&
    sourceId === hook.source.id &&
    segStart < hook.trimEnd - 0.5 &&
    segEnd > hook.trimStart + 0.5;
  const startsAheadOfFlashHook = (sourceId: string, segStart: number): boolean =>
    hook.isFlashForward && sourceId === hook.source.id && segStart > hook.trimStart - 1.0;

  const hookTailSubs = (subtitlesBySourceId.get(hook.source.id) ?? [])
    .filter((l) => l.absEndSec >= hook.trimEnd - 4.0 && l.absStartSec <= hook.trimEnd + 0.3)
    .slice(-2);
  const bodyHeadSubs = bodyStartArr.slice(0, 2);
  const directTailRepeat = hookTailSubs.some((hl) =>
    bodyHeadSubs.some((bl) => linesRepeatEachOther(hl.text, bl.text)),
  );
  const rawHookBodyLufsGap =
    hook.source.loudnessLufs !== null &&
    hook.source.loudnessLufs !== undefined &&
    body.loudnessLufs !== null &&
    body.loudnessLufs !== undefined
      ? Math.abs(hook.source.loudnessLufs - body.loudnessLufs)
      : 0;
  if (rawHookBodyLufsGap > 10.0 && groupSources.length > 1 && requireUniqueEnding) {
    return null;
  }

  const isHookPublished = (sourceId: string, quote: string) =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.hookSig));
  const isEndingPublished = (sourceId: string, quote: string) =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.endSig));

  const bodyEndings = endingsBySource.get(body.id) ?? [];
  const candidates: Array<{
    segs: MashupSegmentDto[];
    bodyIds: string[];
    ending: EndingCandidate;
    midSpliceCount: number;
    speedDeltaMax: number;
    candList: MashupCandidateEndingDto[];
  }> = [];

  // Option 1: Direct body
  const directEndingsInWindow = bodyEndings.filter((e) => {
    if (e.endSec <= arcStartSec + 15) return false;
    const bodyOut = (e.endSec - arcStartSec) / recipe.speedRatio;
    return bodyOut >= minBodyOutNeeded - 0.3 && bodyOut <= maxBodyOutAllowed + 0.3;
  });
  const directCandDtos: MashupCandidateEndingDto[] = directEndingsInWindow.slice(0, 6).map((e) => ({
    sourceId: body.id,
    endSec: e.endSec,
    text: e.quote,
    score: e.score,
    reason: e.reason,
    resultingTotalSec:
      Math.round((hookOut + (e.endSec - arcStartSec) / recipe.speedRatio + outroDur) * 100) / 100,
  }));

  for (const e of directEndingsInWindow) {
    if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
    if (overlapsHookRange(body.id, arcStartSec, e.endSec)) continue;
    if (startsAheadOfFlashHook(body.id, arcStartSec)) continue;
    candidates.push({
      segs: [
        {
          role: "body",
          sourceId: body.id,
          filePath: body.filePath,
          fileName: body.fileName,
          trimStartSec: arcStartSec,
          trimEndSec: e.endSec,
          durationSec: Math.round((e.endSec - arcStartSec) * 100) / 100,
          crop: body.activeCrop,
          sourceWidth: body.width,
          sourceHeight: body.height,
          gainDb: computeGainDbForSource(body.loudnessLufs),
        },
      ],
      bodyIds: [body.id],
      ending: e,
      midSpliceCount: 0,
      speedDeltaMax: 0,
      candList: directCandDtos,
    });
  }

  // Option 2: Verified Compatible Mid-Splice / Relay Extension
  if (splicePolicy !== "no_mid_splice" && arcStartSec === body.bodyStartSec) {
    const usableSplices = splicePoints.filter((sp) => {
      const isA = sp.sourceIdA === body.id;
      const isB = sp.sourceIdB === body.id;
      if (!isA && !isB) return false;
      const cutPrimary = isA ? sp.timeA : sp.timeB;
      const partnerId = isA ? sp.sourceIdB : sp.sourceIdA;
      const partnerStart = isA ? sp.timeB : sp.timeA;
      const partner = groupSources.find((s) => s.id === partnerId);
      if (!partner || partner.id === body.id) return false;
      if (cutPrimary < arcStartSec + 25 || cutPrimary > body.bodyEndSec - 6) return false;
      if (partner.bodyEndSec - partnerStart < 25) return false;
      if (body.qualityTier === "high" && partner.qualityTier === "low") return false;
      if (!sp.compatible) return false;
      // 缓存/外部注入的换源点也必须在当前字幕索引下重新通过「下一句连贯性」校验，绝不允许切成很后面的台词
      if (
        !evaluateSpliceContinuity({
          sourceAId: body.id,
          cutA: cutPrimary,
          sourceBId: partner.id,
          cutB: partnerStart,
          matchedText: sp.matchedText,
          subtitlesBySourceId,
        }).ok
      ) {
        return false;
      }
      const extendsStory = partner.bodyEndSec - partnerStart > body.bodyEndSec - cutPrimary + 18;
      if (splicePolicy === "relay_extend_only" && !extendsStory) return false;
      return true;
    });

    usableSplices.sort((x, y) => {
      const scoreSp = (sp: MashupMidSplicePointDto) => {
        const pId = sp.sourceIdA === body.id ? sp.sourceIdB : sp.sourceIdA;
        const p = groupSources.find((s) => s.id === pId);
        return (
          (sp.compatible ? 20 : 0) +
          (sp.audioCorr ?? 0.7) * 18 +
          (sp.nearSceneCut ? 8 : 0) +
          (p ? Math.min(15, p.usableBodySec / 35) : 0) -
          (sp.speedRatioDelta ?? 0) * 35
        );
      };
      return scoreSp(y) - scoreSp(x);
    });

    for (const sp of usableSplices.slice(0, 6)) {
      const isA = sp.sourceIdA === body.id;
      const cutPrimary = isA ? sp.timeA : sp.timeB;
      const partnerId = isA ? sp.sourceIdB : sp.sourceIdA;
      const partnerStart = isA ? sp.timeB : sp.timeA;
      const partner = groupSources.find((s) => s.id === partnerId)!;
      const firstDur = Math.round((cutPrimary - arcStartSec) * 100) / 100;
      const partnerEndings = (endingsBySource.get(partner.id) ?? []).filter((e) => {
        if (e.endSec <= partnerStart + 20) return false;
        const totalBodyOut = (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio;
        return totalBodyOut >= minBodyOutNeeded - 0.3 && totalBodyOut <= maxBodyOutAllowed + 0.3;
      });
      const relayCandDtos: MashupCandidateEndingDto[] = partnerEndings.slice(0, 6).map((e) => ({
        sourceId: partner.id,
        endSec: e.endSec,
        text: e.quote,
        score: e.score,
        reason: e.reason,
        resultingTotalSec:
          Math.round((hookOut + (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio + outroDur) * 100) /
          100,
      }));

      for (const e of partnerEndings) {
        if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
        if (overlapsHookRange(body.id, arcStartSec, cutPrimary)) continue;
        if (overlapsHookRange(partner.id, partnerStart, e.endSec)) continue;
        if (startsAheadOfFlashHook(body.id, arcStartSec)) continue;
        candidates.push({
          segs: [
            {
              role: "body",
              sourceId: body.id,
              filePath: body.filePath,
              fileName: body.fileName,
              trimStartSec: arcStartSec,
              trimEndSec: cutPrimary,
              durationSec: firstDur,
              crop: body.activeCrop,
              sourceWidth: body.width,
              sourceHeight: body.height,
              gainDb: computeGainDbForSource(body.loudnessLufs),
            },
            {
              role: "body_splice",
              sourceId: partner.id,
              filePath: partner.filePath,
              fileName: partner.fileName,
              trimStartSec: partnerStart,
              trimEndSec: e.endSec,
              durationSec: Math.round((e.endSec - partnerStart) * 100) / 100,
              crop: partner.activeCrop,
              sourceWidth: partner.width,
              sourceHeight: partner.height,
              gainDb: computeGainDbForSource(partner.loudnessLufs),
            },
          ],
          bodyIds: [body.id, partner.id],
          ending: e,
          midSpliceCount: 1,
          speedDeltaMax: sp.speedRatioDelta ?? 0,
          candList: relayCandDtos,
        });
      }
    }
  }

  if (candidates.length === 0) return null;

  let best: BuiltChainCandidate | null = null;
  const entryMatched = Boolean(
    hook.bestEntryGroup && body.storyEntryGroup && entryGroupMatches(hook.bestEntryGroup, body.storyEntryGroup),
  );

  for (const c of candidates) {
    const bodyRaw = c.segs.reduce((a, s) => a + s.durationSec, 0);
    const totalDur = Math.round((hookOut + bodyRaw / recipe.speedRatio + outroDur) * 100) / 100;
    const durationCompliant = totalDur >= hardMinSec - 0.5 && totalDur <= softUpperSec + 0.5;
    if (directTailRepeat && totalDur < hardMinSec + 4.0 && groupSources.length > 1) {
      continue;
    }
    const durDistPen = Math.abs(bodyRaw / recipe.speedRatio - desiredBodyOut) / 45;
    const overrunPen = totalDur > rawMaxSec ? (totalDur - rawMaxSec) * 0.12 : 0;
    const qualBonus = body.qualityTier === "high" ? 3.0 : body.qualityTier === "medium" ? 1.2 : -3.5;
    const spliceBonus = c.midSpliceCount > 0 ? (c.speedDeltaMax <= 0.12 ? 1.4 : -0.6) : 0.6;
    const partnerSeg = c.segs.find((s) => s.role === "body_splice");
    const partnerSrc = partnerSeg ? groupSources.find((s) => s.id === partnerSeg.sourceId) : undefined;
    const rawSpliceLufsGap =
      partnerSrc &&
      partnerSrc.loudnessLufs !== null &&
      partnerSrc.loudnessLufs !== undefined &&
      body.loudnessLufs !== null &&
      body.loudnessLufs !== undefined
        ? Math.abs(body.loudnessLufs - partnerSrc.loudnessLufs)
        : 0;
    const lufsPen =
      (rawHookBodyLufsGap > 10.0 ? 35 : rawHookBodyLufsGap > 8.0 ? 12 : 0) +
      (rawSpliceLufsGap > 10.0 ? 30 : rawSpliceLufsGap > 8.0 ? 10 : 0);
    const aiEndBonus = c.ending.aiPicked ? 1.5 : 0;
    const entryBonus = entryMatched ? 2.2 : 0;
    const sameSourcePen =
      !hook.isFlashForward && groupSources.length > 1 && hook.source.id === body.id ? 7.5 : 0;
    const spoilerPen = spoilerOverlap * 6.0 + (directTailRepeat ? 3.5 : 0);
    const hookReusePen = (hookUseCount.get(hook.id) ?? 0) * 2.4;
    const arcKey = `${body.id}@${Math.round(arcStartSec / 30)}`;
    const bodyReusePen = (bodyArcUseCount.get(arcKey) ?? 0) * 2.0;
    const pubHookPen = isHookPublished(hook.source.id, hook.text) ? 4.0 : 0;
    const pubEndPen = isEndingPublished(c.ending.sourceId, c.ending.quote) ? 5.0 : 0;

    const score =
      hook.score * 1.1 +
      c.ending.score * 1.25 +
      aiEndBonus +
      qualBonus +
      spliceBonus +
      entryBonus +
      bridgeResult.scoreDelta -
      sameSourcePen -
      durDistPen -
      overrunPen -
      spoilerPen -
      lufsPen -
      hookReusePen -
      bodyReusePen -
      pubHookPen -
      pubEndPen;

    const endKey = `${c.ending.sourceId}@${Math.round(c.ending.endSec / 3)}`;
    const chainKey = `${hook.id}|${c.bodyIds.join("+")}@${Math.round(arcStartSec)}|${endKey}`;
    if (usedComboKeys.has(chainKey)) continue;

    if (!best || score > best.score) {
      best = {
        hook,
        bodySegs: c.segs,
        bodySourceIds: c.bodyIds,
        ending: c.ending,
        allCandidateEndings: c.candList,
        midSpliceCount: c.midSpliceCount,
        speedDeltaMax: c.speedDeltaMax,
        primaryBody: body,
        entryMatched,
        totalDurationSec: totalDur,
        durationCompliant,
        score,
        chainKey,
        hookToBodyBridge: bridgeResult.bridge,
      };
    }
  }
  return best;
}

export function solveMashupMatrixForGroup(options: {
  dramaTitle: string;
  groupOrientation: "portrait" | "landscape";
  groupSources: MashupSourceItemDto[];
  orientationMode: MashupOrientationMode;
  grpTargetCount: number;
  startClipNo: number;
  hookPool: HookCandidate[];
  bodyArcs: BodyArcAnchor[];
  endingsBySource: Map<string, EndingCandidate[]>;
  splicePoints: MashupMidSplicePointDto[];
  splicePolicy: MashupSplicePolicy;
  outros: OutroItemDto[];
  outroSelectionMode: MashupOutroSelectionMode;
  depthMode: MashupDepthMode;
  enableTransitionWhoosh: boolean;
  durationMode: MashupDurationMode;
  targetDurationSec?: number;
  hardMinSec: number;
  rawMaxSec: number;
  softUpperSec: number;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  lufsBySourceId: Map<string, number | null>;
  plannerUsed: "local_rules" | "cloud_ai";
  isVisionUsed: boolean;
  usedComboKeys: Set<string>;
  usedEndings: Array<{ sourceId: string; endSec: number; quote: string }>;
  initialHookUseCount?: Map<string, number>;
  avoidFps: PublishedFingerprintRecordDto[];
  warnings: string[];
}): { clips: MashupClipDto[]; nextClipNo: number } {
  const {
    dramaTitle,
    groupOrientation,
    groupSources,
    orientationMode,
    grpTargetCount,
    hookPool,
    bodyArcs,
    endingsBySource,
    splicePoints,
    splicePolicy,
    outros,
    outroSelectionMode,
    depthMode,
    enableTransitionWhoosh,
    durationMode,
    targetDurationSec,
    hardMinSec,
    rawMaxSec,
    softUpperSec,
    subtitlesBySourceId,
    lufsBySourceId,
    plannerUsed,
    isVisionUsed,
    usedComboKeys,
    usedEndings,
    avoidFps,
    warnings,
  } = options;

  const canvas = targetCanvasFor(groupOrientation, orientationMode);
  const longestSources = [...groupSources].sort((a, b) => b.usableBodySec - a.usableBodySec);
  const maxAchievableBody = longestSources[0]?.usableBodySec ?? 0;
  const maxHookDur = Math.max(...hookPool.map((h) => h.trimEnd - h.trimStart), 0);
  const avgOutroDur = outros.length > 0 ? outros[0].durationSec : 0;
  if (maxAchievableBody + maxHookDur + avgOutroDur < hardMinSec) {
    warnings.push(
      `当前分组最长可用连续正片仅 ${maxAchievableBody.toFixed(0)}s（含前贴/片尾约 ${(maxAchievableBody + maxHookDur + avgOutroDur).toFixed(0)}s），低于设定下限 ${hardMinSec}s，已尽力最大化延长。`,
    );
  }

  const desiredDurations = Array.from({ length: grpTargetCount }, (_, i) => {
    if (durationMode === "target_exact" && targetDurationSec) {
      return targetDurationSec;
    }
    const span = Math.max(10, rawMaxSec - hardMinSec);
    const frac = grpTargetCount <= 1 ? 0.5 : (i * 0.61803398875 + 0.2) % 1;
    return Math.round(hardMinSec + frac * span);
  });

  const isEndingAlreadyUsed = (sourceId: string, endSec: number, quote: string): boolean =>
    usedEndings.some((u) => areMashupEndingsColliding(u, { sourceId, endSec, quote }));

  const hookUseCount = new Map<string, number>(options.initialHookUseCount ?? []);
  const bodyArcUseCount = new Map<string, number>();
  const clips: MashupClipDto[] = [];
  let clipNoCounter = options.startClipNo;

  for (let slot = 0; slot < grpTargetCount; slot++) {
    const clipNo = clipNoCounter;
    const recipe = buildDedupRecipe(clipNo, depthMode, enableTransitionWhoosh);
    const outro = pickBestOutroForOrientation(outros, groupOrientation, slot, outroSelectionMode);
    const outroDur = outro ? Math.round(outro.durationSec * 100) / 100 : 0;
    const desiredDur = desiredDurations[slot];

    const searchSlot = (
      requireUniqueEnding: boolean,
      forbidSameSource: boolean,
    ): BuiltChainCandidate | null => {
      let bestCand: BuiltChainCandidate | null = null;
      for (const h of hookPool) {
        for (const ba of bodyArcs) {
          if (!h.isFlashForward && h.source.id === ba.body.id) {
            // M3: 真正按 forbidSameSource 控制多源同源过滤
            if (forbidSameSource && groupSources.length > 1) continue;
            if (!forbidSameSource && groupSources.length > 1) {
              // 放宽搜索时仍禁止同源前贴直接跳入长合集错峰中段
              if (Math.abs(ba.arcStartSec - ba.body.bodyStartSec) > 1.0) continue;
            }
            if (groupSources.length <= 1 && Math.abs(ba.arcStartSec - ba.body.bodyStartSec) > 1.0) continue;
          }
          // C6: 同开头复用 ≤2 次且同开头不得配同一结尾 —— 在搜索阶段即硬约束
          if ((hookUseCount.get(h.id) ?? 0) >= 2) continue;
          const cand = solveBestChainForPair({
            hook: h,
            body: ba.body,
            arcStartSec: ba.arcStartSec,
            outroDur,
            recipe,
            desiredDur,
            requireUniqueEnding,
            groupSources,
            splicePoints,
            splicePolicy,
            endingsBySource,
            subtitlesBySourceId,
            hardMinSec,
            rawMaxSec,
            softUpperSec,
            usedComboKeys,
            isEndingAlreadyUsed,
            hookUseCount,
            bodyArcUseCount,
            avoidFps,
          });
          if (cand && (!bestCand || cand.score > bestCand.score)) {
            bestCand = cand;
          }
        }
      }
      return bestCand;
    };

    let chosen = searchSlot(true, true);
    if (!chosen) chosen = searchSlot(true, false);
    // C6: 全局结尾唯一为硬约束，绝不再降级 requireUniqueEnding=false 放行重复尾。
    if (!chosen) {
      warnings.push(
        `第 ${clipNo} 条在全局结尾唯一 + 同开头复用≤2 的硬约束下找不到合格组合，已诚实减少产量（不为凑条数放行重复尾或超限开头）。`,
      );
    }

    if (!chosen && longestSources[0] && hookPool.length > 0) {
      // C1: 兜底必须遍历候选并严格要求 fbBridge.reject === false；
      // 同源倒叙还需重新执行区间重叠与起点越点检查。无合格候选时宁可少出条，绝不放行被拒绝的倒叙组合。
      outer: for (const b of longestSources) {
        const candidateHooks = [
          ...hookPool.filter((hp) => hp.source.id !== b.id),
          ...hookPool.filter((hp) => hp.source.id === b.id && !hp.isFlashForward && hp.trimStart <= b.bodyStartSec + 1.0),
          ...hookPool.filter((hp) => hp.source.id === b.id && !hp.isFlashForward),
        ];
        for (const h of candidateHooks) {
          // C6: 同开头复用 ≤2 硬约束，兜底同样不得豁免
          if ((hookUseCount.get(h.id) ?? 0) >= 2) continue;
          const hDur = Math.round((h.trimEnd - h.trimStart) * 100) / 100;
          let fbBodyStart = b.bodyStartSec;
          const fbBodyEnd = b.bodyEndSec;
          if (h.source.id === b.id && h.trimStart < fbBodyEnd - 0.5 && h.trimEnd > fbBodyStart + 0.5) {
            fbBodyStart = Math.max(fbBodyStart, h.trimEnd);
          }
          if (fbBodyEnd - fbBodyStart < 2.0) {
            fbBodyStart = b.bodyStartSec;
          }
          // C1: 同源倒叙兜底必须重新执行区间重叠与起点越点检查
          if (h.isFlashForward && h.source.id === b.id) {
            const overlaps = fbBodyStart < h.trimEnd - 0.5 && fbBodyEnd > h.trimStart + 0.5;
            const startsAhead = fbBodyStart > h.trimStart - 1.0;
            if (overlaps || startsAhead) continue;
          }
          // C6: 全局结尾唯一硬约束，兜底同样不得放行重复尾
          const fbEndTxt = findRealEndTextForSegment(
            {
              role: "body",
              sourceId: b.id,
              filePath: b.filePath,
              fileName: b.fileName,
              trimStartSec: fbBodyStart,
              trimEndSec: fbBodyEnd,
              durationSec: fbBodyEnd - fbBodyStart,
              sourceWidth: b.width,
              sourceHeight: b.height,
              gainDb: 0,
            },
            subtitlesBySourceId,
          );
          if (isEndingAlreadyUsed(b.id, fbBodyEnd, fbEndTxt)) continue;
          const key = `${h.id}|${b.id}@fallback_${slot}`;
          if (usedComboKeys.has(key)) continue;
          const fbBridge = evaluateHookToBodyLink({
            hook: h,
            body: b,
            arcStartSec: fbBodyStart,
            subtitlesBySourceId,
            splicePoints,
            groupSources,
          });
          // C1: 兜底绝不允许放行已被拒绝的倒叙重播/越点组合
          if (fbBridge.reject) continue;

          const bDur = Math.round((fbBodyEnd - fbBodyStart) * 100) / 100;
          const seg: MashupSegmentDto = {
            role: "body",
            sourceId: b.id,
            filePath: b.filePath,
            fileName: b.fileName,
            trimStartSec: fbBodyStart,
            trimEndSec: fbBodyEnd,
            durationSec: bDur,
            crop: b.activeCrop,
            sourceWidth: b.width,
            sourceHeight: b.height,
            gainDb: computeGainDbForSource(b.loudnessLufs),
          };
          const tot = Math.round(((hDur + bDur) / recipe.speedRatio + outroDur) * 100) / 100;
          chosen = {
            hook: h,
            bodySegs: [seg],
            bodySourceIds: [b.id],
            ending: {
              sourceId: b.id,
              endSec: fbBodyEnd,
              score: 7.0,
              quote: fbEndTxt,
              reason: "最长可用全段兜底（已通过倒叙拒绝与全局唯一尾校验）",
              aiPicked: false,
            },
            allCandidateEndings: [],
            midSpliceCount: 0,
            speedDeltaMax: 0,
            primaryBody: b,
            entryMatched: false,
            totalDurationSec: tot,
            durationCompliant: tot >= hardMinSec - 0.5 && tot <= softUpperSec + 0.5,
            score: 5.0,
            chainKey: key,
            hookToBodyBridge: fbBridge.bridge,
          };
          break outer;
        }
      }
      if (!chosen) {
        warnings.push(
          `第 ${clipNo} 条兜底同样未找到满足「倒叙拒绝 + 全局唯一尾 + 开头复用≤2」的合格组合，已诚实减少产量。`,
        );
      }
    }

    if (!chosen) break;

    clipNoCounter++;
    usedComboKeys.add(chosen.chainKey);
    usedEndings.push({
      sourceId: chosen.ending.sourceId,
      endSec: chosen.ending.endSec,
      quote: chosen.ending.quote,
    });
    hookUseCount.set(chosen.hook.id, (hookUseCount.get(chosen.hook.id) ?? 0) + 1);
    const arcKey = `${chosen.primaryBody.id}@${Math.round(chosen.bodySegs[0].trimStartSec / 30)}`;
    bodyArcUseCount.set(arcKey, (bodyArcUseCount.get(arcKey) ?? 0) + 1);

    const hookDur = Math.round((chosen.hook.trimEnd - chosen.hook.trimStart) * 100) / 100;
    const rawSegments: MashupSegmentDto[] = [
      {
        role: "hook",
        sourceId: chosen.hook.source.id,
        filePath: chosen.hook.source.filePath,
        fileName: chosen.hook.source.fileName,
        trimStartSec: chosen.hook.trimStart,
        trimEndSec: chosen.hook.trimEnd,
        durationSec: hookDur,
        crop: chosen.hook.source.activeCrop,
        sourceWidth: chosen.hook.source.width,
        sourceHeight: chosen.hook.source.height,
        gainDb: computeGainDbForSource(chosen.hook.source.loudnessLufs),
      },
      ...chosen.bodySegs,
    ];
    if (outro) {
      rawSegments.push({
        role: "outro",
        sourceId: outro.id,
        filePath: outro.filePath,
        fileName: outro.fileName,
        trimStartSec: 0,
        trimEndSec: outroDur,
        durationSec: outroDur,
        crop: null,
        sourceWidth: outro.width,
        sourceHeight: outro.height,
        gainDb: 0,
      });
    }
    const segments = rebalanceClipSegmentGains(rawSegments, lufsBySourceId);

    const totalDurationSec = computeWallClockDurationSec(segments, recipe.speedRatio);
    const durationCompliant =
      totalDurationSec >= hardMinSec - 0.5 && totalDurationSec <= softUpperSec + 0.5;
    // C6: isEndingUnique 必须根据全批实际尾点分布计算，绝不硬编码 true。
    const thisEndSec = chosen.bodySegs[chosen.bodySegs.length - 1]?.trimEndSec ?? chosen.ending.endSec;
    const thisEndSrc = chosen.ending.sourceId;
    const sameEndCount = usedEndings.filter((u) =>
      areMashupEndingsColliding(u, {
        sourceId: thisEndSrc,
        endSec: thisEndSec,
        quote: chosen.ending.quote,
      }),
    ).length;
    const isEndingActuallyUnique = sameEndCount <= 1;
    const originality = computeOriginalityScore({
      hookSourceId: chosen.hook.source.id,
      bodySourceIds: chosen.bodySourceIds,
      midSpliceCount: chosen.midSpliceCount,
      ctaStrippedOnBody: chosen.primaryBody.ctaDetected,
      hasOwnOutro: Boolean(outro),
      recipe,
      bodyQualityTier: chosen.primaryBody.qualityTier,
      blackBarFixed: Boolean(chosen.primaryBody.activeCrop || chosen.hook.source.activeCrop),
      isLongMinedFlashHook: chosen.hook.isFlashForward,
      isEndingUnique: isEndingActuallyUnique,
      isAiDriven: plannerUsed === "cloud_ai",
    });
    const bridge = chosen.hookToBodyBridge;
    const hasBridgeRisk = Boolean(bridge?.riskNote);
    const directorQuality = computeDirectorQualityScore({
      hookScore: chosen.hook.score,
      hookDurationSec: hookDur,
      endingScore: chosen.ending.score,
      hasDistinctHook: chosen.hook.source.hasDistinctHook || chosen.hook.isFlashForward,
      entryMatched: chosen.entryMatched,
      speedDeltaMax: chosen.speedDeltaMax,
      bodyQualityTier: chosen.primaryBody.qualityTier,
      durationCompliant,
      aiDriven: plannerUsed === "cloud_ai",
      hasBridgeRisk,
      isTruePreRoll: chosen.hook.origin === "opening_pre_roll" || chosen.hook.origin === "asset_bank",
    });

    const origin: MashupClipOrigin =
      plannerUsed === "cloud_ai"
        ? isVisionUsed
          ? "ai_vision_director"
          : "ai_director"
        : "local_fallback";

    const rejectedNotes: Array<{ label: string; whyWeaker: string }> = [];
    const weakerHook = hookPool.find(
      (hp) => hp.id !== chosen!.hook.id && hp.score < chosen!.hook.score - 0.1,
    );
    if (weakerHook) {
      const scoreDiff = (chosen.hook.score - weakerHook.score).toFixed(1);
      const originDiff = chosen.hook.origin !== weakerHook.origin
        ? `，来源类型 ${formatHookOriginLabel(weakerHook.origin)} vs ${formatHookOriginLabel(chosen.hook.origin)}`
        : "";
      rejectedNotes.push({
        label: `备选前贴 ${weakerHook.source.id}「${weakerHook.text.slice(0, 18)}」(${weakerHook.score.toFixed(1)}分)`,
        whyWeaker: `前贴综合分差 ${scoreDiff}${originDiff}`,
      });
    }
    const altEnd = chosen.allCandidateEndings.find((ce) => Math.abs(ce.endSec - chosen!.ending.endSec) > 8);
    if (altEnd) {
      rejectedNotes.push({
        label: `备选结尾 ${altEnd.sourceId}@${altEnd.endSec.toFixed(0)}s「${altEnd.text.slice(0, 16)}」(${altEnd.score.toFixed(1)}分)`,
        whyWeaker: `结尾评分差 ${(chosen.ending.score - altEnd.score).toFixed(1)} 分`,
      });
    }

    const hookOrigin = chosen.hook.origin;
    const hookOriginLabel = formatHookOriginLabel(hookOrigin);
    const hookSelectionReason = chosen.hook.reason;
    const bodyLeadText = bridge?.bodyLeadText ?? "";

    const bridgeFact = bridge
      ? `【衔接】${bridge.label}（${bridge.detail}）`
      : "";
    const bridgeRisk = bridge?.riskNote ? `；注意：${bridge.riskNote}` : "";
    const whyThisCombo = `【${hookOriginLabel}·${chosen.hook.category}】${chosen.hook.reason}；${bridgeFact}【主体】${chosen.bodySourceIds.join(" → 接力 ")}（${chosen.primaryBody.width}×${chosen.primaryBody.height}），【悬念尾】「${chosen.ending.quote.slice(0, 26)}」：${chosen.ending.reason}${bridgeRisk}。`;

    clips.push({
      no: clipNo,
      title: `${dramaTitle}-${chosen.hook.category}${String(clipNo).padStart(2, "0")}`,
      orientation: canvas.orientation,
      targetWidth: canvas.width,
      targetHeight: canvas.height,
      segments,
      hookSourceId: chosen.hook.source.id,
      bodySourceIds: chosen.bodySourceIds,
      outroId: outro?.id ?? null,
      outroFileName: outro?.fileName ?? null,
      totalDurationSec,
      hookDurationSec: hookDur,
      midSpliceCount: chosen.midSpliceCount,
      dedupRecipe: recipe,
      originality,
      directorQuality,
      origin,
      durationCompliant,
      candidateEndings: chosen.allCandidateEndings,
      audioCheckOk: true,
      audioNote: "待 04 原片 PCM 三轮闸门复核",
      hookText: chosen.hook.text,
      endText: chosen.ending.quote,
      hookOrigin,
      hookOriginLabel,
      hookSelectionReason,
      bodyLeadText,
      hookToBodyBridge: bridge,
      aiScore: Math.round(Math.min(9.9, Math.max(5.5, (chosen.hook.score + chosen.ending.score) / 2)) * 10) / 10,
      whyThisCombo,
      rejectedComboNotes: rejectedNotes,
    });
  }

  return { clips, nextClipNo: clipNoCounter };
}
