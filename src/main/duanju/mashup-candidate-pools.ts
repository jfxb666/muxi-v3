import fs from "node:fs";
import type {
  AssetBankEntryDto,
  MashupDirectorReportDto,
  MashupHookOrigin,
  MashupOrientationMode,
  MashupSourceItemDto,
} from "../../shared/duanju-ipc";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { computeHookGeneBoost } from "./analytics-flywheel";
import {
  isReadableChineseOrLatinLine,
  type ScreenwriterAiJson,
  snapToSilence,
} from "./mashup-director-agents";
import { MASHUP_POLICY } from "./mashup-policy";
import { findRealEndTextForSegment } from "./mashup-seam-gate";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 混剪候选池构建深模块（MashupCandidatePools）：
 * 独立构建三大候选池并开放窄测试面：
 * 1. 悬念断崖结尾池（buildEndingPoolBySource）：AI 精选 + 静音停顿兜底；
 * 2. 前贴钩子池（buildHookPoolForGroup）：爆款独立前贴 + 剧内倒叙前贴 + 资产库前贴；
 * 3. 正片起播锚点池（buildBodyArcsForGroup）：常规主线入口 + 长合集（≥300s）错峰起播点。
 */

export type HookOrigin = MashupHookOrigin;

export function formatHookOriginLabel(origin: HookOrigin): string {
  switch (origin) {
    case "opening_pre_roll":
      return "片头独立前贴";
    case "asset_bank":
      return "资产库独立前贴";
    case "ai_flash_forward":
      return "AI 剧内倒叙前贴";
    case "local_flash_forward":
      return "规则剧内倒叙前贴";
    case "source_opening_fallback":
      return "原片开场兜底（非独立前贴）";
  }
}

export interface HookCandidate {
  id: string;
  source: MashupSourceItemDto;
  trimStart: number;
  trimEnd: number;
  category: string;
  /** 前贴类型：只有片头独立前贴/资产库前贴才是真正的「视频前贴」，片中摘取只能是「倒叙前贴」 */
  origin: HookOrigin;
  isTruePreRoll: boolean;
  text: string;
  score: number;
  reason: string;
  bestEntryGroup?: string;
  isFlashForward: boolean;
}

const HOOK_CONFLICT_PATTERNS: Array<{ re: RegExp; weight: number; label: string }> = [
  { re: /(离婚|退婚|悔婚|休书|赶出家门|扫地出门|净身出户)/, weight: 1.2, label: "婚变/退婚冲突" },
  { re: /(遗产|遗嘱|继承|家产|股权|股份|财产|破产|欠债|天价|买单|赔不起)/, weight: 0.95, label: "资产/利益冲突" },
  { re: /(\d+(?:\.\d+)?|[一二两三四五六七八九十百千万]+)(?:亿|千万|百万|万|倍)/, weight: 0.75, label: "高额数字刺激" },
  { re: /(背叛|出轨|小三|情人|真面目|陷害|算计|骗我|欺骗|栽赃|偷走|顶替)/, weight: 1.1, label: "背叛/陷害反转" },
  { re: /(真相|原来|居然|竟然|没想到|想不到|怎么可能|你以为|傻眼|慌了|愣住)/, weight: 0.9, label: "悬念/反转表达" },
  {
    re: /(滚出去|滚开|滚|跪下|求我|休想|做梦|凭什么|你配|还敢|等着瞧|后悔|晚了|打脸|巴掌|撕毁|当众|闭嘴|住口|开除|滚蛋|封杀|报警|曝光)/,
    weight: 1.2,
    label: "当众对峙/反杀",
  },
  { re: /(首富|真千金|亲生|私生|董事长|总裁|大老板|大佬|身份|隐藏|最难订|顶级|至尊)/, weight: 0.85, label: "身份反差/高门槛设定" },
  { re: /(死|杀|弄死|消失|毁掉|报复|代价|付出|偿命|坐牢|监狱)/, weight: 0.85, label: "生死/强后果威慑" },
  { re: /(全在.*名下|名下|归.*所有|一分都别想|一分钱都|每一分钱|好戏|才刚刚开始|这顿饭|全免|免费.*年会)/, weight: 0.85, label: "强宣示/局势翻转" },
];

export const CONJUNCTION_CONTINUATION_PREFIX_RE =
  /^(于是|然后|接着|后来|因为|所以|不过|但是|可是|而且|这时|此时|就这样|所以说|其实|话说|第二天|与此同时|另一边|那你|可他|可她|因此|正因为|结果呢|那么)/;

/**
 * 前贴「爆点强度」本地可解释评分：
 * 覆盖豪门/职场/商业/悬疑/都市/情感等常见短剧强冲突特征，并返回真实命中的信号清单，
 * 让每条本地理由都能说出可核验的依据，同时拦住普通过场台词。
 */
export function scoreHookExcerptSalience(text: string): {
  score: number;
  strongHits: number;
  matchedSignals: string[];
} {
  const t = text.trim();
  if (!t) return { score: 0, strongHits: 0, matchedSignals: [] };
  let score = 0;
  let strongHits = 0;
  const matchedSignals: string[] = [];
  for (const { re, weight, label } of HOOK_CONFLICT_PATTERNS) {
    if (re.test(t)) {
      score += weight;
      strongHits++;
      matchedSignals.push(label);
    }
  }
  if (/[！!]/.test(t)) {
    score += 0.85;
    matchedSignals.push("感叹强语气");
  } else if (/[？?]/.test(t)) {
    score += 0.6;
    matchedSignals.push("质问/悬念句式");
  }
  if (/[…]|\.\.\./.test(t)) score += 0.4;
  if (/(你|你们|我告诉你|听着)/.test(t)) score += 0.3;
  if (CONJUNCTION_CONTINUATION_PREFIX_RE.test(t)) score -= 1.0;
  if (t.length > 56) score -= 0.5;
  else if (t.length > 42) score -= 0.2;
  return { score: Math.round(score * 100) / 100, strongHits, matchedSignals };
}

const MAX_HOOK_DURATION_SEC = 12;
const MIN_HOOK_DURATION_SEC = 3.5;
const DEEP_EXCERPT_MIN_START_SEC = 35;
const DEEP_EXCERPT_FINALE_GUARD_SEC = 20;
const AI_FLASH_HOOK_MIN_SALIENCE = 1.2;
const LOCAL_FLASH_HOOK_MIN_SALIENCE = 1.6;

/**
 * 把提示区间扩展/收缩为完整句子组成的候选前贴片段：
 * 起点必须落在句首静音，终点必须落在句尾（+0.14s 戛然而止），绝不从半句中间切入或切在下一句半途。
 */
export function buildSnappedHookExcerpt(
  subtitles: SubtitleLine[],
  startHint: number,
  endHint: number,
  minDur = MIN_HOOK_DURATION_SEC,
  maxDur = MAX_HOOK_DURATION_SEC,
): { start: number; end: number; lines: SubtitleLine[] } | null {
  const usable = subtitles
    .filter((l) => {
      const dur = l.absEndSec - l.absStartSec;
      return dur > 0.1 && dur <= 4.8 && isReadableChineseOrLatinLine(l.text);
    })
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec);
  if (usable.length === 0) return null;
  const firstIdx = usable.findIndex(
    (l) => l.absEndSec > startHint + 0.2 && l.absStartSec < endHint - 0.2,
  );
  if (firstIdx < 0) return null;
  let lastIdx = firstIdx;
  for (let i = firstIdx; i < usable.length; i++) {
    if (usable[i].absStartSec >= endHint - 0.2) break;
    lastIdx = i;
  }
  while (lastIdx > firstIdx && usable[lastIdx].absEndSec - usable[firstIdx].absStartSec > maxDur) {
    lastIdx--;
  }
  while (
    lastIdx + 1 < usable.length &&
    usable[lastIdx].absEndSec - usable[firstIdx].absStartSec < minDur &&
    usable[lastIdx + 1].absEndSec - usable[firstIdx].absStartSec <= maxDur &&
    usable[lastIdx + 1].absStartSec - usable[lastIdx].absEndSec <= 3.0
  ) {
    lastIdx++;
  }
  const chosen = usable.slice(firstIdx, lastIdx + 1);
  if (chosen.length === 0) return null;
  const start = Math.round(Math.max(0, chosen[0].absStartSec - 0.06) * 100) / 100;
  const end = Math.round((chosen[chosen.length - 1].absEndSec + 0.14) * 100) / 100;
  if (end - start < minDur || end - start > maxDur + 0.5) return null;
  return { start, end, lines: chosen };
}

export interface EndingCandidate {
  sourceId: string;
  endSec: number;
  score: number;
  quote: string;
  reason: string;
  aiPicked: boolean;
}

export interface BodyArcAnchor {
  body: MashupSourceItemDto;
  arcStartSec: number;
}

export function targetCanvasFor(
  sourceOrientation: "portrait" | "landscape",
  orientationMode: MashupOrientationMode,
): { orientation: "portrait" | "landscape"; width: number; height: number } {
  const orientation =
    orientationMode === "force_portrait"
      ? "portrait"
      : orientationMode === "force_landscape"
      ? "landscape"
      : sourceOrientation;
  return orientation === "landscape"
    ? { orientation: "landscape", width: 1920, height: 1080 }
    : { orientation: "portrait", width: 1080, height: 1920 };
}

/**
 * 将候选结尾时间点从源头吸附到最后一句真实人声尾（+0.28s 戛然而止），
 * 消除 Whisper 字幕拖尾或源片尾空白段（0.8s~8s+）导致的下游黄牌修复疲劳。
 */
export function snapEndingToLastSpeechRun(
  rawEndSec: number,
  minStartSec: number,
  maxEndSec: number,
  audioEp: EpisodeAudioIndex | undefined,
): number {
  let base = Math.max(minStartSec, Math.min(maxEndSec, rawEndSec));
  if (!audioEp || audioEp.runs.length === 0) {
    return Math.round(base * 100) / 100;
  }

  // If rawEndSec falls inside an active speech run, finish that word cleanly (+0.25s)
  const activeRun = audioEp.runs.find(
    (r) => r.absStartSec < base - 0.05 && base < r.absEndSec - 0.04,
  );
  if (activeRun) {
    base = Math.min(maxEndSec, activeRun.absEndSec + 0.25);
  }

  // Pull back excessive dead air (>0.42s after the last real speech run) to +0.28s
  const prevRuns = audioEp.runs.filter((r) => r.absEndSec <= base + 0.12);
  const lastRun = prevRuns[prevRuns.length - 1];
  if (lastRun && base - lastRun.absEndSec > 0.42) {
    const tight = Math.min(maxEndSec, lastRun.absEndSec + 0.28);
    if (tight >= minStartSec) {
      base = tight;
    }
  }

  // Never bleed into the next spoken sentence
  const nextRun = audioEp.runs.find(
    (r) => r.absStartSec > (lastRun ? lastRun.absEndSec + 0.03 : base - 0.2),
  );
  if (nextRun && base > nextRun.absStartSec - 0.04 && nextRun.absStartSec - 0.05 >= minStartSec) {
    base = nextRun.absStartSec - 0.05;
  }

  return Math.round(base * 100) / 100;
}

export function buildEndingPoolBySource(options: {
  activeSources: MashupSourceItemDto[];
  screenwriter: ScreenwriterAiJson | null;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
}): {
  endingsBySource: Map<string, EndingCandidate[]>;
  reportEndings: MashupDirectorReportDto["topCliffhangers"];
} {
  const { activeSources, screenwriter, subtitlesBySourceId, audioBySourceId } = options;
  const endingsBySource = new Map<string, EndingCandidate[]>();
  const reportEndings: MashupDirectorReportDto["topCliffhangers"] = [];
  for (const s of activeSources) endingsBySource.set(s.id, []);

  for (const ce of screenwriter?.cliffhangerEndings ?? []) {
    const src = activeSources.find((s) => s.id === ce.sourceId);
    if (!src || !Number.isFinite(ce.endSec)) continue;
    if (ce.endSec < src.bodyStartSec + 20 || ce.endSec > src.bodyEndSec + 0.5) continue;
    const snappedAi = snapToSilence(ce.endSec, audioBySourceId.get(src.id), "after_speech");
    const clampedEnd = snapEndingToLastSpeechRun(
      snappedAi,
      src.bodyStartSec + 20,
      src.bodyEndSec,
      audioBySourceId.get(src.id),
    );
    const quote =
      ce.quote?.trim() ||
      findRealEndTextForSegment(
        {
          role: "body",
          sourceId: src.id,
          filePath: src.filePath,
          fileName: src.fileName,
          trimStartSec: src.bodyStartSec,
          trimEndSec: clampedEnd,
          durationSec: clampedEnd - src.bodyStartSec,
          sourceWidth: src.width,
          sourceHeight: src.height,
          gainDb: 0,
        },
        subtitlesBySourceId,
      );
    const sc = Math.max(5.0, Math.min(9.9, Number(ce.score ?? 8.6)));
    endingsBySource.get(src.id)!.push({
      sourceId: src.id,
      endSec: clampedEnd,
      score: sc,
      quote,
      reason: ce.reason?.trim() || "AI 精选剧情悬念断崖",
      aiPicked: true,
    });
    reportEndings.push({
      sourceId: src.id,
      endSec: clampedEnd,
      score: sc,
      quote,
      reason: ce.reason?.trim() || "AI 精选剧情悬念断崖",
    });
  }

  for (const src of activeSources) {
    const arr = endingsBySource.get(src.id)!;
    const subs = (subtitlesBySourceId.get(src.id) ?? [])
      .filter(
        (l) =>
          l.absEndSec >= src.bodyStartSec + 25 &&
          l.absEndSec <= src.bodyEndSec &&
          isReadableChineseOrLatinLine(l.text),
      )
      .slice()
      .sort((a, b) => a.absEndSec - b.absEndSec);
    const audioEp = audioBySourceId.get(src.id);
    for (const l of subs) {
      const endSec = snapEndingToLastSpeechRun(
        l.absEndSec + 0.25,
        src.bodyStartSec + 25,
        src.bodyEndSec,
        audioEp,
      );
      // 与共享结尾碰撞尺子保持安全余量（同源 <7.0s 即碰撞），按 >=7.2s 间隔充分收录候选尾点，
      // 为后置全批防撞避让留足同源备选。
      if (arr.some((e) => Math.abs(e.endSec - endSec) < 7.2)) continue;
      const hasStrongPunct = /[？?！!…]/.test(l.text);
      const hasDramaWord = /(离婚|遗产|背叛|出轨|真相|秘密|原来|居然|没想到|好戏|开始|律师|千万|亿|后悔|滚)/.test(
        l.text,
      );
      const localScore = Math.round((6.6 + (hasStrongPunct ? 0.9 : 0) + (hasDramaWord ? 0.8 : 0)) * 10) / 10;
      arr.push({
        sourceId: src.id,
        endSec,
        score: localScore,
        quote: l.text.trim().slice(0, 64),
        reason: hasDramaWord ? "强冲突台词句尾自然停顿" : "完整句尾静音停顿",
        aiPicked: false,
      });
    }
    if (src.usableBodySec >= 25) {
      const naturalEnd = snapEndingToLastSpeechRun(
        src.bodyEndSec,
        src.bodyStartSec + 25,
        src.bodyEndSec,
        audioEp,
      );
      if (!arr.some((e) => Math.abs(e.endSec - naturalEnd) < 4.0)) {
        const lastClean = [...subs].reverse().find((l) => l.absStartSec <= naturalEnd + 0.2) ?? [...subs].reverse()[0];
        arr.push({
          sourceId: src.id,
          endSec: naturalEnd,
          score: 7.4,
          quote: lastClean?.text?.trim().slice(0, 64) || "正片自然收尾",
          reason: "正片去尾卡后自然悬念落点",
          aiPicked: false,
        });
      }
    }
    arr.sort((a, b) => b.score - a.score);
  }

  return { endingsBySource, reportEndings };
}

export function buildHookPoolForGroup(options: {
  groupSources: MashupSourceItemDto[];
  groupOrientation: "portrait" | "landscape";
  canvas: { width: number; height: number };
  grpTargetCount: number;
  screenwriter: ScreenwriterAiJson | null;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  extraHooks?: AssetBankEntryDto[];
}): {
  hookPool: HookCandidate[];
  reportHooks: MashupDirectorReportDto["topHooks"];
} {
  const {
    groupSources,
    groupOrientation,
    canvas,
    grpTargetCount,
    screenwriter,
    subtitlesBySourceId,
    audioBySourceId,
    extraHooks,
  } = options;
  const hookPool: HookCandidate[] = [];
  const reportHooks: MashupDirectorReportDto["topHooks"] = [];

  /**
   * 校验并吸附一条「片中倒叙前贴」：
   * - 必须落在 body 中段（不得取片尾最后 20s 的结局/反转，避免剧透与误选普通收尾画面）；
   * - 必须取完整句子（句首入、句尾出），不得半句切入；
   * - 必须通过本地「爆点强度」门槛，普通过场台词一律拒绝。
   */
  const validateFlashForwardRange = (params: {
    src: MashupSourceItemDto;
    rawStart: number;
    rawEnd: number;
    quote?: string;
    minStartSec: number;
    minSalience: number;
  }): { start: number; end: number; text: string; salience: number; lineCount: number } | null => {
    const { src, rawStart, rawEnd, quote, minStartSec, minSalience } = params;
    const audio = audioBySourceId.get(src.id);
    const subs = subtitlesBySourceId.get(src.id) ?? [];
    const minStart = Math.max(src.bodyStartSec + 10, minStartSec);
    const maxEnd = src.bodyEndSec - DEEP_EXCERPT_FINALE_GUARD_SEC;
    if (maxEnd - minStart < MIN_HOOK_DURATION_SEC) return null;

    let startClamped = Math.max(minStart, Math.min(maxEnd - MIN_HOOK_DURATION_SEC, rawStart));
    let endClamped = Math.max(startClamped + MIN_HOOK_DURATION_SEC, Math.min(maxEnd, rawEnd));
    if (!Number.isFinite(startClamped) || !Number.isFinite(endClamped)) return null;

    const excerpt = buildSnappedHookExcerpt(subs, startClamped, endClamped);
    if (excerpt) {
      if (excerpt.start < minStart - 1.2 || excerpt.end > maxEnd + 1.0) return null;
      if (excerpt.start < src.bodyStartSec + 8) return null;
      let start = excerpt.start;
      let end = excerpt.end;
      if (audio && audio.runs.length > 0) {
        const snappedStart = snapToSilence(start, audio, "before_speech");
        if (Math.abs(snappedStart - start) <= 0.4 && snappedStart >= Math.max(0, src.bodyStartSec + 8)) {
          start = Math.min(start, snappedStart);
        }
        const snappedEnd = snapToSilence(end, audio, "after_speech");
        if (Math.abs(snappedEnd - end) <= 0.45) {
          end = Math.max(end, Math.min(end + 0.35, snappedEnd));
        }
      }
      start = Math.round(start * 100) / 100;
      end = Math.round(end * 100) / 100;
      if (end - start < MIN_HOOK_DURATION_SEC || end - start > MAX_HOOK_DURATION_SEC + 0.6) return null;
      const text = excerpt.lines.map((l) => l.text.trim()).join(" ").slice(0, 120);
      if (scoreHookExcerptSalience(text).score < minSalience) return null;
      return { start, end, text, salience: scoreHookExcerptSalience(text).score, lineCount: excerpt.lines.length };
    }

    // 字幕索引里没有任何完整台词落在该区间：不是可验证的对白前贴，拒绝（除非整条源确实无字幕时由 AI quote 兜底）
    if (subs.length > 0 || !quote?.trim()) return null;
    const st = Math.round(Math.max(minStart, snapToSilence(startClamped, audio, "before_speech")) * 100) / 100;
    const en = Math.round(
      Math.min(maxEnd, snapToSilence(endClamped, audio, "after_speech")) * 100,
    ) / 100;
    if (en - st < MIN_HOOK_DURATION_SEC || en - st > MAX_HOOK_DURATION_SEC + 0.6) return null;
    const salience = scoreHookExcerptSalience(quote).score;
    if (salience < minSalience) return null;
    return { start: st, end: en, text: quote.trim().slice(0, 120), salience, lineCount: 0 };
  };

  for (const s of groupSources) {
    const swHook = (screenwriter?.sourceHooks ?? []).find((h) => h.sourceId === s.id);
    if (s.hasDistinctHook && s.hookEndSec >= 2.0) {
      const maxPreRollEnd = Math.min(35, Math.max(2, s.durationSec * 0.45));
      const srcSubs = (subtitlesBySourceId.get(s.id) ?? []).filter(
        (l) => l.absEndSec - l.absStartSec <= 4.8,
      );
      let hEnd = Math.round(Math.min(s.hookEndSec, maxPreRollEnd) * 100) / 100;
      // 若前贴终点落在某句台词中段，自动收整至完整句尾（不超过 maxPreRollEnd 且不吃进明显下一句）
      const endSplitLine = srcSubs.find(
        (l) => l.absStartSec < hEnd - 0.15 && l.absEndSec > hEnd + 0.18,
      );
      if (endSplitLine) {
        const finishSentence = Math.round(Math.min(maxPreRollEnd, endSplitLine.absEndSec + 0.12) * 100) / 100;
        if (finishSentence - hEnd <= 1.6) {
          hEnd = finishSentence;
        }
      }
      let hStart = Math.max(0, Math.min(25, swHook?.hookStartSec ?? 0));
      hStart = Math.min(hStart, Math.max(0, hEnd - 1.8));
      // 若 AI 给的起点落在某句台词中间，回拉到句首，避免前贴开口半句切入
      const startLine = srcSubs.find(
        (l) => l.absStartSec < hStart - 0.1 && l.absEndSec > hStart + 0.15,
      );
      if (startLine) {
        hStart = Math.max(0, Math.round((startLine.absStartSec - 0.06) * 100) / 100);
      }
      hStart = Math.round(hStart * 100) / 100;
      if (hEnd - hStart >= 1.8) {
        const rangeSubsText = srcSubs
          .filter((l) => l.absEndSec >= hStart + 0.1 && l.absStartSec <= hEnd - 0.1)
          .map((l) => l.text.trim())
          .join(" ")
          .trim();
        const rawQuote =
          swHook?.quote?.trim() ||
          rangeSubsText.slice(0, 120) ||
          s.hookText ||
          `${s.fileName.slice(0, 18)} 片头前贴`;
        const salience = scoreHookExcerptSalience(rawQuote);
        const geneBoost = computeHookGeneBoost(rawQuote);
        const localFactualReason =
          s.hookDetectionNote
            ? `${s.hookDetectionNote}（区间 ${hStart.toFixed(1)}–${hEnd.toFixed(1)}s${salience.matchedSignals.length > 0 ? `，命中：${salience.matchedSignals.slice(0, 2).join("/")}` : ""}）`
            : `片头独立前贴区间 ${hStart.toFixed(1)}–${hEnd.toFixed(1)}s（检测置信度 ${Math.round(s.hookConfidence * 100)}%${salience.matchedSignals.length > 0 ? `，命中：${salience.matchedSignals.slice(0, 2).join("/")}` : ""}）`;
        const item: HookCandidate = {
          id: `hook_${s.id}_${hStart.toFixed(1)}`,
          source: s,
          trimStart: hStart,
          trimEnd: hEnd,
          category: swHook?.hookCategory || s.hookCategory || "片头独立前贴",
          origin: "opening_pre_roll",
          isTruePreRoll: true,
          text: rawQuote,
          score: Math.max(
            6.0,
            Math.min(9.9, Math.round(((swHook?.score ?? 7.8 + s.hookConfidence * 1.4) + geneBoost) * 100) / 100),
          ),
          reason: swHook?.reason?.trim() || s.hookReason || localFactualReason,
          bestEntryGroup: swHook?.bestEntryGroup,
          isFlashForward: false,
        };
        hookPool.push(item);
        reportHooks.push({
          sourceId: s.id,
          trimStartSec: item.trimStart,
          trimEndSec: item.trimEnd,
          category: item.category,
          score: item.score,
          quote: item.text,
          reason: item.reason,
        });
      }
    }
  }

  for (const ff of screenwriter?.flashForwardHooks ?? []) {
    const src = groupSources.find((s) => s.id === ff.sourceId);
    if (!src || !Number.isFinite(ff.trimStartSec) || !Number.isFinite(ff.trimEndSec)) continue;
    const validated = validateFlashForwardRange({
      src,
      rawStart: ff.trimStartSec,
      rawEnd: ff.trimEndSec,
      quote: ff.quote,
      minStartSec: src.bodyStartSec + 10,
      minSalience: AI_FLASH_HOOK_MIN_SALIENCE,
    });
    if (!validated) continue;
    const item: HookCandidate = {
      id: `ff_${src.id}_${validated.start.toFixed(1)}`,
      source: src,
      trimStart: validated.start,
      trimEnd: validated.end,
      category: ff.category || "剧内高能倒叙",
      origin: "ai_flash_forward",
      isTruePreRoll: false,
      text: validated.text || ff.quote?.trim() || "高能反转前置片段",
      score: Math.max(6.5, Math.min(9.8, ff.score ?? 8.8)),
      reason:
        ff.reason?.trim() ||
        `AI 编剧从 ${src.id} 中段 ${validated.start.toFixed(1)}–${validated.end.toFixed(1)}s 提取的倒叙高冲突对白`,
      bestEntryGroup: ff.bestEntryGroup,
      isFlashForward: true,
    };
    hookPool.push(item);
    reportHooks.push({
      sourceId: src.id,
      trimStartSec: validated.start,
      trimEndSec: validated.end,
      category: item.category,
      score: item.score,
      quote: item.text,
      reason: item.reason,
      isFlashForward: true,
    });
  }

  // 同一开头最多复用 2 次：要凑满 grpTargetCount 条，至少需要 ceil(grpTargetCount / 2) 个不同前贴。
  const minDistinctHooksForTarget = Math.ceil(grpTargetCount / 2);
  const minHooksNeeded = Math.max(6, Math.ceil(grpTargetCount / 2) + 2);
  const localFlashStartsBySource = new Map<string, number[]>();
  const markLocalFlashStart = (sourceId: string, startSec: number) => {
    const arr = localFlashStartsBySource.get(sourceId) ?? [];
    arr.push(startSec);
    localFlashStartsBySource.set(sourceId, arr);
  };
  const isTooCloseToUsedFlash = (sourceId: string, startSec: number, minGapSec: number): boolean =>
    (localFlashStartsBySource.get(sourceId) ?? []).some((t) => Math.abs(t - startSec) < minGapSec);
  // 已由 AI 编剧/片头前贴占用的同源区间不得被本地倒叙重复挖出。
  for (const h of hookPool) {
    if (h.isFlashForward) markLocalFlashStart(h.source.id, h.trimStart);
  }

  const mineLocalFlashForwardForSource = (
    s: MashupSourceItemDto,
    maxPerSrc: number,
    minSalience: number,
    requireStrongHit: boolean,
  ): void => {
    if (s.durationSec < 120 || maxPerSrc <= 0) return;
    const allSubs = subtitlesBySourceId.get(s.id) ?? [];
    const subs = allSubs
      .filter((l) => {
        const salience = scoreHookExcerptSalience(l.text);
        return (
          l.absStartSec >= Math.max(45, s.bodyStartSec + DEEP_EXCERPT_MIN_START_SEC) &&
          l.absEndSec <= s.bodyEndSec - DEEP_EXCERPT_FINALE_GUARD_SEC &&
          isReadableChineseOrLatinLine(l.text) &&
          salience.score >= minSalience &&
          (!requireStrongHit || salience.strongHits >= 1)
        );
      })
      .slice()
      .sort((x, y) => x.absStartSec - y.absStartSec);
    let pickedForSrc = 0;
    for (const d of subs) {
      if (pickedForSrc >= maxPerSrc) break;
      // 相邻倒叙间隔 >=22s，避免同一源多个前贴互相重叠/重复画面。
      if (isTooCloseToUsedFlash(s.id, d.absStartSec, 22)) continue;
      const validated = validateFlashForwardRange({
        src: s,
        rawStart: d.absStartSec,
        rawEnd: d.absEndSec,
        quote: d.text,
        minStartSec: s.bodyStartSec + DEEP_EXCERPT_MIN_START_SEC,
        minSalience,
      });
      if (!validated) continue;
      if (isTooCloseToUsedFlash(s.id, validated.start, 22)) continue;
      const salienceInfo = scoreHookExcerptSalience(validated.text);
      if (salienceInfo.score < minSalience) continue;
      if (requireStrongHit && salienceInfo.strongHits < 1) continue;
      const salience = salienceInfo.score;
      const sigText = salienceInfo.matchedSignals.slice(0, 3).join("、");
      hookPool.push({
        id: `ff_loc_${s.id}_${validated.start.toFixed(1)}`,
        source: s,
        trimStart: validated.start,
        trimEnd: validated.end,
        category: requireStrongHit ? "倒叙高能前贴（安全补池）" : "倒叙高能前贴",
        origin: "local_flash_forward",
        isTruePreRoll: false,
        text: validated.text.slice(0, 96),
        score: Math.max(7.0, Math.min(7.4, Math.round((7.0 + salience * 0.15) * 100) / 100)),
        reason: `本地规则从 ${s.id} 中段 ${validated.start.toFixed(1)}–${validated.end.toFixed(1)}s 提取的完整倒叙对白（爆点 ${salience.toFixed(1)}${sigText ? `，命中：${sigText}` : ""}），非片头独立前贴`,
        isFlashForward: true,
      });
      markLocalFlashStart(s.id, validated.start);
      pickedForSrc++;
    }
  };

  if (hookPool.length < minHooksNeeded) {
    for (const s of [...groupSources].sort((a, b) => b.durationSec - a.durationSec)) {
      if (hookPool.length >= minHooksNeeded) break;
      // 每条源可挖倒叙前贴配额随目标条数与当前缺口动态放大，彻底打破旧版 6×2=12 的硬天花板。
      const maxPerSrc = Math.max(
        s.isLongCompilation ? 3 : 2,
        Math.ceil((minHooksNeeded - hookPool.length) / Math.max(1, groupSources.length)) + 1,
      );
      mineLocalFlashForwardForSource(s, maxPerSrc, LOCAL_FLASH_HOOK_MIN_SALIENCE, false);
    }
  }

  // 二档安全补池：第一轮强冲突（>=1.6）挖完后仍不足 ceil(grpTargetCount/2) 时，
  // 放宽到「爆点 >=1.2 且至少命中 1 个真实冲突信号」——仍严守完整句、片尾 20s 保护与 >=22s 间隔，绝不收无冲突普通台词。
  if (hookPool.length < minDistinctHooksForTarget) {
    for (const s of [...groupSources].sort((a, b) => b.durationSec - a.durationSec)) {
      if (hookPool.length >= minDistinctHooksForTarget) break;
      const maxPerSrc = Math.max(
        s.isLongCompilation ? 3 : 2,
        Math.ceil((minDistinctHooksForTarget - hookPool.length) / Math.max(1, groupSources.length)) + 1,
      );
      mineLocalFlashForwardForSource(s, maxPerSrc, 1.2, true);
    }
  }

  for (const eh of extraHooks ?? []) {
    if (eh.orientation !== groupOrientation || !fs.existsSync(eh.filePath)) continue;
    const fakeSource: MashupSourceItemDto = {
      id: `bank_${eh.id}`,
      fileName: eh.label,
      filePath: eh.filePath,
      fileSizeBytes: 0,
      durationSec: eh.durationSec,
      width: canvas.width,
      height: canvas.height,
      fps: 30,
      bitrateKbps: 3500,
      hasAudio: true,
      loudnessLufs: MASHUP_POLICY.TARGET_LUFS,
      truePeakDb: -1.0,
      isDuplicateOfId: null,
      activeCrop: null,
      effectiveOrientation: eh.orientation,
      qualityScore: 90,
      qualityTier: "high",
      hookEndSec: eh.trimEndSec ?? eh.durationSec,
      hookConfidence: 1,
      hasDistinctHook: true,
      hookText: eh.label,
      ctaTrimStartSec: eh.durationSec,
      ctaDetected: false,
      ctaText: "",
      bodyStartSec: 0,
      bodyEndSec: eh.durationSec,
      usableBodySec: eh.durationSec,
      isLongCompilation: false,
      relativeSpeedRatio: 1.0,
    };
    hookPool.push({
      id: `bank_${eh.id}`,
      source: fakeSource,
      trimStart: eh.trimStartSec ?? 0,
      trimEnd: eh.trimEndSec ?? eh.durationSec,
      category: "资产库前贴",
      origin: "asset_bank",
      isTruePreRoll: true,
      text: eh.label,
      score: 8.9,
      reason: "复用本地前贴资产库高分通用钩子",
      isFlashForward: false,
    });
  }

  // 真前贴 + 倒叙依然不足 ceil(grpTargetCount/2) 个不同前贴（同开头复用≤2 红线要求至少这么多个不同开头）时，
  // 允许按低优先级把尚未进入前贴池的其他源的开场片段（诚实标注「原片开场兜底」）补入池中；
  // 求解器优先选高分真前贴与倒叙，只有确实不够凑目标条数时才会落到这些兜底前贴上。
  const targetDistinctHooks = Math.ceil(grpTargetCount / 2);
  const sourcesWithHooks = new Set(hookPool.map((h) => h.source.id));
  const fallbackSources = [...groupSources]
    .filter((s) => !sourcesWithHooks.has(s.id))
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const fallbackNeeded =
    hookPool.length === 0
      ? Math.max(3, targetDistinctHooks)
      : Math.max(0, targetDistinctHooks - hookPool.length);
  for (const s of fallbackSources.slice(0, fallbackNeeded)) {
    const subs = subtitlesBySourceId.get(s.id) ?? [];
    const fallbackMax = Math.min(10.0, Math.max(4.0, s.durationSec * 0.12));
    const snapped = buildSnappedHookExcerpt(subs, 0, Math.min(8.0, fallbackMax), 2.2, fallbackMax);
    const hStart = snapped ? snapped.start : 0;
    const hEnd = snapped
      ? snapped.end
      : Math.round(
          snapToSilence(
            Math.min(8.0, Math.max(3.5, s.durationSec * 0.1)),
            audioBySourceId.get(s.id),
            "after_speech",
          ) * 100,
        ) / 100;
    const text =
      (snapped ? snapped.lines.map((l) => l.text.trim()).join(" ").slice(0, 96) : "") ||
      s.hookText ||
      `${s.fileName.slice(0, 18)} 原片开场片段`;
    hookPool.push({
      id: `open_${s.id}`,
      source: s,
      trimStart: hStart,
      trimEnd: Math.max(hStart + 1.8, hEnd),
      category: "原片开场兜底",
      origin: "source_opening_fallback",
      isTruePreRoll: false,
      text,
      score: 6.4,
      reason:
        hookPool.length === 0
          ? `当前素材组未检测到片头独立前贴或达标倒叙，兜底使用 ${s.id} 开头 ${hStart.toFixed(1)}–${Math.max(hStart + 1.8, hEnd).toFixed(1)}s（非独立爆款前贴）`
          : `真前贴与达标倒叙仅 ${hookPool.length} 个，不足目标 ${grpTargetCount} 条所需的 ${targetDistinctHooks} 个不同开头，低优先级补入 ${s.id} 原片开场 ${hStart.toFixed(1)}–${Math.max(hStart + 1.8, hEnd).toFixed(1)}s（非独立爆款前贴）`,
      isFlashForward: false,
    });
  }

  hookPool.sort((a, b) => b.score - a.score);
  return { hookPool, reportHooks };
}

/**
 * I6: 单方前贴（single-side pre-roll）判定纯函数。
 * 必须有结构证据（边界附近镜头硬切）或至少 1 个真实冲突信号（strongHits >= 1）才能认定为独立前贴；
 * 不能仅靠感叹号 + "你" 拿到 1.15 分就绕过。
 */
export function classifySourceOpeningHook(input: {
  preText: string;
  sceneCutTimes: number[];
  boundarySec: number;
}): {
  isDistinctHook: boolean;
  reason: string;
  salienceScore: number;
  strongHits: number;
  hasStructuralCut: boolean;
} {
  const hasCutNearBoundary = input.sceneCutTimes.some((c) => Math.abs(c - input.boundarySec) <= 1.4);
  const salience = scoreHookExcerptSalience(input.preText);
  const hasConflictEvidence = salience.strongHits >= 1 && salience.score >= 1.0;
  const isDistinctHook = hasCutNearBoundary || hasConflictEvidence;
  const reason = isDistinctHook
    ? `单方前置匹配 ${input.boundarySec.toFixed(1)}s${hasCutNearBoundary ? "，边界附近有镜头硬切" : ""}${salience.matchedSignals.length > 0 ? `，命中信号：${salience.matchedSignals.slice(0, 2).join("/")}` : ""}`
    : `单方前置匹配 ${input.boundarySec.toFixed(1)}s：边界无镜头硬切且台词无真实冲突信号（语气分 ${salience.score.toFixed(2)} 不构成独立前贴证据），判定为对方剪掉开头、本源保留正常正片开场`;
  return {
    isDistinctHook,
    reason,
    salienceScore: salience.score,
    strongHits: salience.strongHits,
    hasStructuralCut: hasCutNearBoundary,
  };
}

export function buildBodyArcsForGroup(options: {
  groupSources: MashupSourceItemDto[];
  hardMinSec: number;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
}): BodyArcAnchor[] {
  const { groupSources, hardMinSec, subtitlesBySourceId, audioBySourceId } = options;
  const bodyArcs: BodyArcAnchor[] = [];

  for (const b of groupSources) {
    if (b.usableBodySec < 25) continue;
    bodyArcs.push({ body: b, arcStartSec: b.bodyStartSec });
    if (b.durationSec >= 300) {
      const subs = (subtitlesBySourceId.get(b.id) ?? []).filter((l) =>
        isReadableChineseOrLatinLine(l.text),
      );
      const sceneCuts = b.sceneCutTimes ?? [];
      const audioEp = audioBySourceId.get(b.id);
      const step = Math.max(90, Math.min(160, Math.round(hardMinSec * 0.75)));
      for (
        let off = step;
        b.bodyEndSec - (b.bodyStartSec + off) >= Math.max(60, hardMinSec - 15);
        off += step
      ) {
        const targetT = b.bodyStartSec + off;
        const windowSubs = subs.filter((l) => l.absStartSec >= targetT - 12 && l.absStartSec <= targetT + 18);
        // 优先挑选「非半截承接词开头 + 靠近镜头硬切或长静音停顿」的新场景起句，避免切进半截对话
        const rankedLine = windowSubs
          .map((l) => {
            const isContinuation = CONJUNCTION_CONTINUATION_PREFIX_RE.test(l.text.trim());
            const nearScene = sceneCuts.some((c) => l.absStartSec - c >= -0.2 && l.absStartSec - c <= 1.8);
            const prevSub = [...subs].reverse().find((p) => p.absEndSec <= l.absStartSec + 0.05);
            const preGap = prevSub ? l.absStartSec - prevSub.absEndSec : 1.0;
            const rank = (isContinuation ? -5 : 2) + (nearScene ? 3 : 0) + (preGap >= 0.7 ? 1.5 : 0) - Math.abs(l.absStartSec - targetT) / 25;
            return { line: l, rank, isContinuation };
          })
          .sort((x, y) => y.rank - x.rank)[0];
        const nearSceneCut = sceneCuts.find((c) => c >= targetT - 10 && c <= targetT + 14);
        const anchorTime = rankedLine
          ? rankedLine.line.absStartSec
          : nearSceneCut ?? targetT;
        const snappedStart = snapToSilence(anchorTime, audioEp, "before_speech");
        if (b.bodyEndSec - snappedStart >= Math.max(55, hardMinSec - 20)) {
          bodyArcs.push({ body: b, arcStartSec: snappedStart });
        }
      }
    }
  }
  return bodyArcs;
}
