import fs from "node:fs";
import type {
  AssetBankEntryDto,
  MashupDirectorReportDto,
  MashupEndingHookDto,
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
import { findRealEndTextForSegment, resolveCrossSourceHookEnd, snapHookSentenceEnd } from "./mashup-seam-gate";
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
 * 起点回到句首，终点结合末句收声、下句字幕和下次起音确定。
 */
export function buildSnappedHookExcerpt(
  subtitles: SubtitleLine[],
  startHint: number,
  endHint: number,
  minDur = MIN_HOOK_DURATION_SEC,
  maxDur = MAX_HOOK_DURATION_SEC,
  audio?: EpisodeAudioIndex,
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
  const nextStart = usable[lastIdx + 1]?.absStartSec;
  const target = snapHookSentenceEnd(usable[lastIdx].absEndSec, nextStart, audio);
  const end = resolveCrossSourceHookEnd(start, target, usable, audio);
  if (end === null || (nextStart !== undefined && end > nextStart) ||
      end - start < minDur || end - start > maxDur + 0.5) return null;
  return { start, end, lines: chosen };
}

export interface EndingCandidate {
  sourceId: string;
  endSec: number;
  /** 仅用于排片优先级的包络预测，实际音频仍须经过 PCM 复核。 */
  cleanTail?: boolean;
  score: number;
  quote: string;
  reason: string;
  aiPicked: boolean;
  /** v2.3：倒数第 2 句，补足悬念上下文 */
  preLineText?: string;
  /** v2.3：结尾悬念类型（质问悬念 / 反转摊牌 / 真相揭秘 / 危机威胁 / AI 精选悬念 / 自然句尾 / 偏平淡收尾） */
  category?: string;
  /** v2.3：悬念强度分档 */
  strength?: "strong" | "medium" | "weak";
}

const FLAT_ENDING_TAIL_RE =
  /^(好的|好吧|好嘞|好呀|好哒|行|行吧|行啊|可以|没事|没关系|没什么|知道了|知道啦|明白|明白了|懂了|收到|谢谢|谢谢你|多谢|走吧|走啦|走咯|再见|拜拜|嗯|嗯嗯|哦|哦哦|早|晚安|辛苦了|不客气|没问题|对的|是的|好了|算了|随便|还好|不错|对|好|哦好|嗯好)+$/;

// v2.3 Fix Pass A：常见平淡收场/附和句式前缀（如「原来如此，我知道了」「原来是这样啊，明白了」），
// 必须在强悬念信号（"原来" 会命中真相揭秘）之前优先判定为平淡收尾。
const FLAT_ENDING_PREFIX_RE =
  /^(原来如此|原来是这样子?|原来是这样啊|原来是这样|原来啊|这样啊|是嘛|是吗|哦这样|这样啊那行|那好吧)+/;

const ENDING_CLIFFHANGER_SIGNALS: Array<{
  category: string;
  re: RegExp;
  weight: number;
  note: string;
}> = [
  {
    category: "质问悬念",
    re: /(凭什么|为什么|怎么|难道|是不是|你以为|谁|什么|还敢|怎么可能|到底|难道说|你配|算什么|吗|呢)/,
    weight: 1.5,
    note: "以反问/质问收口，留下未解之问",
  },
  {
    category: "反转摊牌",
    re: /(打脸|翻盘|底牌|认亲|亲生|摊牌|不装了|亮出|等着瞧|后悔|跪下|求我|休想|做梦|撕破脸|好戏|才刚刚开始|是你逼我的|身份)/,
    weight: 1.7,
    note: "打脸/摊牌前夕戛然而止",
  },
  {
    category: "真相揭秘",
    re: /(秘密|原来|竟然|真相|居然|没想到|想不到|瞒|冒充|顶替|幕后|黑手|真凶|监控|证据|病历|遗嘱)/,
    weight: 1.4,
    note: "真相/身份揭秘瞬间断章",
  },
  {
    category: "危机威胁",
    re: /(倒计时|威胁|住手|出事|报警|下跪|跪下|死|杀|弄死|毁掉|完了|来不及|滚出去|滚开|闭嘴|代价|偿命|坐牢)/,
    weight: 1.5,
    note: "危机/威胁逼近的强后果悬念",
  },
];

/**
 * v2.3 结尾强悬念钩子引擎（本地可解释 + AI 精选融合）：
 * - 识别并加分：质问悬念（反问词 + 问号/吗）、反转摊牌、真相揭秘、危机威胁；
 * - 明确惩罚平淡收束 / 日常寒暄句（好的/行吧/知道了/没事/走吧/嗯/谢谢…），分数压低至 <=5.8；
 * - 结合 AI 编剧精选（aiInfo.score / reason）输出诚实 strength / category / score / reason / preLineText / endLineText。
 */
export function evaluateEndingCliffhanger(
  endLineText: string,
  prevLineText?: string,
  aiInfo?: { score?: number; reason?: string },
): MashupEndingHookDto {
  const raw = (endLineText ?? "").trim().replace(/\s+/g, " ");
  const endLineNorm = raw.slice(0, 80) || "悬念自然收尾";
  const preLineNorm = (prevLineText ?? "").trim().replace(/\s+/g, " ").slice(0, 80) || undefined;
  const compact = raw.replace(/[\s，。、；：！？!?,.…""''《》()（）~—\-]/g, "");

  const finish = (
    strength: "strong" | "medium" | "weak",
    category: string,
    score: number,
    reason: string,
  ): MashupEndingHookDto => ({
    strength,
    category,
    score: Math.round(Math.max(0, Math.min(10, score)) * 10) / 10,
    reason,
    ...(preLineNorm ? { preLineText: preLineNorm } : {}),
    endLineText: endLineNorm,
  });

  // 1) 平淡收束 / 日常寒暄句：优先判定并明确压低分数（<=5.4），确保高分悬念尾稳定胜出
  // （先剔除「我/那/先/就/也/都/真的」等口语填充词，再剔除「原来如此/原来是这样」等附和前缀，
  //   避免「好的，我知道了，谢谢你」「原来如此，我知道了」这类收场句被“原来”误判成真相揭秘）
  const flatProbe = compact
    .replace(/(我|那|先|就|也|都|真的|实在|这就)/g, "")
    .replace(FLAT_ENDING_PREFIX_RE, "")
    .replace(/^(啊|呀|哦|嗯|诶|哎)+/, "");
  const isFlat = flatProbe.length > 0 && flatProbe.length <= 10 && FLAT_ENDING_TAIL_RE.test(flatProbe);
  if (isFlat) {
    return finish(
      "weak",
      "偏平淡收尾",
      4.6,
      `末句「${endLineNorm.slice(0, 18)}」属于平淡的日常应答/寒暄收束，无悬念张力，不适合做断崖结尾`,
    );
  }

  // 2) 强悬念本地信号识别
  const hits: Array<{ category: string; weight: number; note: string }> = [];
  const hasQuestionMark = /[？?]/.test(raw);
  for (const s of ENDING_CLIFFHANGER_SIGNALS) {
    if (!s.re.test(raw)) continue;
    if (s.category === "质问悬念" && !(hasQuestionMark || /吗/.test(raw))) continue;
    hits.push({ category: s.category, weight: s.weight, note: s.note });
  }

  let score = 6.4; // 中性陈述句尾：自然句尾保底
  let category = "自然句尾";
  let reason = `末句「${endLineNorm.slice(0, 18)}」为常规陈述/自然收束，未命中强悬念冲突词，建议优先更高张力断崖句`;

  if (hits.length > 0) {
    hits.sort((a, b) => b.weight - a.weight);
    category = hits[0].category;
    score = 6.4 + hits[0].weight + (hits.length > 1 ? 0.45 * (hits.length - 1) : 0);
    if (hasQuestionMark) score += 0.55;
    if (/[！!]/.test(raw)) score += 0.35;
    if (/[…]|\.\.\.|——/.test(raw)) score += 0.35;
    if (raw.length <= 16) score += 0.2;
    const catList = hits.map((h) => h.category).join("+");
    reason = `末句「${endLineNorm.slice(0, 22)}」命中「${catList}」（${hits[0].note}${hasQuestionMark ? "，问句收口" : ""}）`;
  } else if (/[！!]/.test(raw)) {
    category = "自然句尾";
    score += 0.35;
    reason = `末句「${endLineNorm.slice(0, 22)}」以感叹强语气收尾，有一定情绪张力但缺少核心悬念冲突`;
  }

  // 3) 融合 AI 编剧精选高分悬念
  const aiScoreRaw = aiInfo?.score;
  if (typeof aiScoreRaw === "number" && Number.isFinite(aiScoreRaw) && aiScoreRaw >= 5) {
    const aiScore = Math.max(5, Math.min(9.9, aiScoreRaw));
    if (aiScore > score) {
      score = aiScore;
      const aiReason = aiInfo?.reason?.trim();
      if (hits.length === 0 || aiScore >= 8.6) {
        category = "AI 精选悬念";
        reason = aiReason
          ? `AI 编剧精选高分悬念断崖（${aiScore.toFixed(1)} 分）：${aiReason}`
          : `AI 编剧精选高分悬念断崖（${aiScore.toFixed(1)} 分），末句「${endLineNorm.slice(0, 20)}」`;
      } else if (aiReason) {
        reason = `${reason}；AI 复评：${aiReason}`;
      }
    } else if (aiInfo?.reason?.trim()) {
      reason = `${reason}；AI 复评：${aiInfo.reason.trim()}`;
    }
  }

  const strength: "strong" | "medium" | "weak" = score >= 8.0 ? "strong" : score >= 6.4 ? "medium" : "weak";
  return finish(strength, category, score, reason);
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

/** 返回干净静音区之前的人声末点。按毫秒对照收尾闸门，避免 0.35 / 0.15 边界浮点误差。 */
export function cleanTailSpeechEnd(endSec: number, audio: EpisodeAudioIndex | undefined): number | null {
  if (!audio?.runs.length) return null;
  const nextIndex = audio.runs.findIndex((run) => run.absEndSec > endSec);
  const last = audio.runs[(nextIndex < 0 ? audio.runs.length : nextIndex) - 1];
  if (!last) return null;
  const cutMs = Math.round(endSec * 1000);
  const lastMs = Math.round(last.absEndSec * 1000);
  const tailMs = cutMs - lastMs;
  if (tailMs < 150 || tailMs > 600) return null;
  if (nextIndex >= 0) {
    const nextMs = Math.round(audio.runs[nextIndex].absStartSec * 1000);
    if (nextMs - lastMs < 350 || nextMs - cutMs < 40) return null;
  }
  return last.absEndSec;
}

export function buildEndingPoolBySource(options: {
  activeSources: MashupSourceItemDto[];
  screenwriter: ScreenwriterAiJson | null;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId: Map<string, EpisodeAudioIndex>;
}): {
  endingsBySource: Map<string, EndingCandidate[]>;
  pcmEndingsBySource: Map<string, EndingCandidate[]>;
  reportEndings: MashupDirectorReportDto["topCliffhangers"];
} {
  const { activeSources, screenwriter, subtitlesBySourceId, audioBySourceId } = options;
  const endingsBySource = new Map<string, EndingCandidate[]>();
  const pcmEndingsBySource = new Map<string, EndingCandidate[]>();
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
    const sortedSubs = (subtitlesBySourceId.get(src.id) ?? [])
      .filter((l) => isReadableChineseOrLatinLine(l.text))
      .slice()
      .sort((a, b) => a.absEndSec - b.absEndSec);
    let endIdx = -1;
    for (let i = 0; i < sortedSubs.length; i++) {
      if (sortedSubs[i].absEndSec <= clampedEnd + 0.35) endIdx = i;
    }
    const prevLine = endIdx > 0 ? sortedSubs[endIdx - 1].text : undefined;
    const sc = Math.max(5.0, Math.min(9.9, Number(ce.score ?? 8.6)));
    const aiHook = evaluateEndingCliffhanger(quote, prevLine, {
      score: sc,
      reason: ce.reason?.trim() || "AI 精选剧情悬念断崖",
    });
    // Fix Pass A（Round 2 · Minor #1）：AI 精选句被判定为平淡/偏弱收尾（weak）时，不得用 Math.max 拉回 8.6
    // 自相矛盾，回落到 aiHook.score（<=5.4），保证分数与 weak 标签一致。
    const finalScore = aiHook.strength === "weak" ? aiHook.score : Math.max(sc, aiHook.score);
    endingsBySource.get(src.id)!.push({
      sourceId: src.id,
      endSec: clampedEnd,
      cleanTail: cleanTailSpeechEnd(clampedEnd, audioBySourceId.get(src.id)) !== null,
      score: finalScore,
      quote,
      reason: aiHook.reason,
      aiPicked: true,
      preLineText: aiHook.preLineText,
      category: aiHook.category,
      strength: aiHook.strength,
    });
    reportEndings.push({
      sourceId: src.id,
      endSec: clampedEnd,
      score: finalScore,
      quote,
      reason: aiHook.reason,
    });
  }

  for (const src of activeSources) {
    const arr = endingsBySource.get(src.id)!;
    const cleanAlternatives: EndingCandidate[] = [];
    const audioEp = audioBySourceId.get(src.id);
    const sortedSubsForPrev = (subtitlesBySourceId.get(src.id) ?? [])
      .filter((l) => isReadableChineseOrLatinLine(l.text))
      .sort((a, b) => a.absEndSec - b.absEndSec);
    for (let li = 0; li < sortedSubsForPrev.length; li++) {
      const l = sortedSubsForPrev[li];
      if (!(l.absEndSec >= src.bodyStartSec + 25 && l.absEndSec <= src.bodyEndSec)) continue;
      const endSec = snapEndingToLastSpeechRun(
        l.absEndSec + 0.25,
        src.bodyStartSec + 25,
        src.bodyEndSec,
        audioEp,
      );
      // 干净尾独立去重，不让先到的短停顿挡住后续干净尾。保留原时间序列作时长、撞尾兜底。
      const speechEnd = cleanTailSpeechEnd(endSec, audioEp);
      const cleanTail = speechEnd !== null;
      const nearby = arr.some((e) => Math.abs(e.endSec - endSec) < 7.2);
      if (nearby && !cleanTail) continue;
      // +0.25s 若已落入下一段人声，吸附后要用真正播到的末句。沿用终检 0.6s 字幕拖尾容差，
      // 但下一句若到静音区才开口，不能借用它的台词、悬念分或去重身份。
      let endIdx = li;
      if (cleanTail && endSec > l.absEndSec + 0.25) {
        for (let j = li + 1; j < sortedSubsForPrev.length; j++) {
          const next = sortedSubsForPrev[j];
          if (next.absEndSec > endSec + 0.6 || next.absEndSec > src.bodyEndSec) break;
          if (next.absStartSec < speechEnd) endIdx = j;
        }
      }
      const quote = sortedSubsForPrev[endIdx].text;
      const hook = evaluateEndingCliffhanger(quote, sortedSubsForPrev[endIdx - 1]?.text);
      (nearby ? cleanAlternatives : arr).push({
        sourceId: src.id,
        endSec,
        cleanTail,
        score: hook.score,
        quote: quote.trim().slice(0, 64),
        reason: hook.reason,
        aiPicked: false,
        preLineText: hook.preLineText,
        category: hook.category,
        strength: hook.strength,
      });
    }
    if (src.usableBodySec >= 25) {
      const naturalEnd = snapEndingToLastSpeechRun(
        src.bodyEndSec,
        src.bodyStartSec + 25,
        src.bodyEndSec,
        audioEp,
      );
      const cleanTail = cleanTailSpeechEnd(naturalEnd, audioEp) !== null;
      if (!arr.some((e) => (!cleanTail || e.cleanTail) && Math.abs(e.endSec - naturalEnd) < 4.0)) {
        let lastIdx = -1;
        for (let i = 0; i < sortedSubsForPrev.length; i++) {
          if (sortedSubsForPrev[i].absStartSec <= naturalEnd + 0.2) lastIdx = i;
        }
        const lastClean = lastIdx >= 0 ? sortedSubsForPrev[lastIdx] : [...sortedSubsForPrev].reverse()[0];
        const prevClean = lastIdx > 0 ? sortedSubsForPrev[lastIdx - 1].text : undefined;
        const naturalHook = evaluateEndingCliffhanger(lastClean?.text?.trim() || "正片自然收尾", prevClean);
        // Fix Pass A：取消 naturalEnd 对平淡句的 Math.max(7.4, ...) 硬抬升 —— weak 保留真实低分与 weak；
        // 非平淡自然尾保持分数与 strength 一致（score 与 strength 由同一阈值派生）。
        arr.push({
          sourceId: src.id,
          endSec: naturalEnd,
          cleanTail,
          score: naturalHook.score,
          quote: lastClean?.text?.trim().slice(0, 64) || "正片自然收尾",
          reason: naturalHook.category === "自然句尾" ? "正片去尾卡后自然悬念落点" : naturalHook.reason,
          aiPicked: false,
          preLineText: naturalHook.preLineText,
          category: naturalHook.category,
          strength: naturalHook.strength,
        });
      }
    }
    for (const alt of cleanAlternatives.sort((a, b) => b.score - a.score)) {
      if (!arr.some((e) => e.cleanTail && Math.abs(e.endSec - alt.endSec) < 7.2)) arr.push(alt);
    }
    arr.sort((a, b) => Number(b.cleanTail === true) - Number(a.cleanTail === true) || b.score - a.score);
    // 主排 7.2s 去重不变。邻近句尾只供 PCM 失败后的复验，仍要逐个通过整批防撞。
    pcmEndingsBySource.set(src.id, [...arr.filter((e) => e.cleanTail), ...cleanAlternatives]);
  }

  return { endingsBySource, pcmEndingsBySource, reportEndings };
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
  reserveOpenings: HookCandidate[];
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

    const excerpt = buildSnappedHookExcerpt(subs, startClamped, endClamped, undefined, undefined, audio);
    if (excerpt) {
      if (excerpt.start < minStart - 1.2 || excerpt.end > maxEnd + 1.0) return null;
      if (excerpt.start < src.bodyStartSec + 8) return null;
      let start = excerpt.start;
      const end = excerpt.end;
      if (audio && audio.runs.length > 0) {
        const snappedStart = snapToSilence(start, audio, "before_speech");
        if (Math.abs(snappedStart - start) <= 0.4 && snappedStart >= Math.max(0, src.bodyStartSec + 8)) {
          start = Math.min(start, snappedStart);
        }
      }
      start = Math.round(start * 100) / 100;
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
  // I4：只把「已收录独立开场/片头前贴（open_* 或 opening_pre_roll）」的源排除在兜底开场之外；
  // 仅有片中倒叙前贴（flash_forward）的源必须仍可作为开场兜底候选，绝不因已有倒叙前贴而失去兜底资格。
  const sourcesWithOpeningHooks = new Set(
    hookPool
      .filter((h) => h.origin === "opening_pre_roll" || h.id === `open_${h.source.id}`)
      .map((h) => h.source.id),
  );
  const fallbackSources = [...groupSources]
    .filter((s) => !sourcesWithOpeningHooks.has(s.id))
    .sort((a, b) => b.qualityScore - a.qualityScore);
  // M1：在兜底循环前记录真实前贴数量，避免 reason 文案把刚 push 的兜底项误算成「真前贴数量」
  const initialRealHookCount = hookPool.length;
  const fallbackNeeded =
    initialRealHookCount === 0
      ? Math.max(3, targetDistinctHooks)
      : Math.max(0, targetDistinctHooks - initialRealHookCount);
  // 池长只代表理论容量。有些倒叙与所有正片都无法配对，最多预留四次按质量顺序补池的机会。
  const reserveOpenings: HookCandidate[] = [];
  const maxOpeningRetries = 4;
  for (const s of fallbackSources) {
    if (reserveOpenings.length >= maxOpeningRetries) break;
    // 同一源可能既已有倒叙前贴又补入兜底开场：id 仍用 open_${s.id}，origin 区分 opening_pre_roll 与 source_opening_fallback
    if (sourcesWithOpeningHooks.has(s.id)) continue;
    const subs = subtitlesBySourceId.get(s.id) ?? [];
    const fallbackMax = Math.min(10.0, Math.max(4.0, s.durationSec * 0.12));
    const snapped = buildSnappedHookExcerpt(
      subs, 0, Math.min(8.0, fallbackMax), 2.2, fallbackMax, audioBySourceId.get(s.id),
    );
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
    const trimEnd = Math.max(hStart + 1.8, hEnd);
    if (!Number.isFinite(trimEnd) || trimEnd > Math.min(s.durationSec, s.bodyEndSec)) continue;
    sourcesWithOpeningHooks.add(s.id);
    const text =
      (snapped ? snapped.lines.map((l) => l.text.trim()).join(" ").slice(0, 96) : "") ||
      s.hookText ||
      `${s.fileName.slice(0, 18)} 原片开场片段`;
    const reserve = hookPool.length - initialRealHookCount >= fallbackNeeded;
    const pool = reserve ? reserveOpenings : hookPool;
    const range = `${hStart.toFixed(1)}–${trimEnd.toFixed(1)}s（非独立爆款前贴）`;
    pool.push({
      id: `open_${s.id}`,
      source: s,
      trimStart: hStart,
      trimEnd,
      category: "原片开场兜底",
      origin: "source_opening_fallback",
      isTruePreRoll: false,
      text,
      score: 6.4,
      reason: reserve
        ? `已有前贴无法配足目标 ${grpTargetCount} 条，按画质顺序补入 ${s.id} 原片开场 ${range}`
        : initialRealHookCount === 0
          ? `当前素材组未检测到片头独立前贴或达标倒叙，兜底使用 ${s.id} 开头 ${range}`
          : `真前贴与达标倒叙仅 ${initialRealHookCount} 个，不足目标 ${grpTargetCount} 条所需的 ${targetDistinctHooks} 个不同开头，低优先级补入 ${s.id} 原片开场 ${range}`,
      isFlashForward: false,
    });
  }

  hookPool.sort((a, b) => b.score - a.score);
  return { hookPool, reserveOpenings, reportHooks };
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
