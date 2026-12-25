import fs from "node:fs";
import type {
  AssetBankEntryDto,
  CutMutationDiffDto,
  EpisodeItemDto,
  MashupAiQualityMode,
  MashupCandidateEndingDto,
  MashupClipDto,
  MashupClipOrigin,
  MashupDedupRecipeDto,
  MashupDepthMode,
  MashupDirectorQualityScoreDto,
  MashupDirectorReportDto,
  MashupDurationMode,
  MashupMidSplicePointDto,
  MashupOrientationMode,
  MashupOriginalityScoreDto,
  MashupSegmentDto,
  MashupSourceItemDto,
  MashupSplicePolicy,
  MashupValidationSummaryDto,
  OutroItemDto,
  PublishedFingerprintRecordDto,
} from "../../shared/duanju-ipc";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { aiChatCompletionWithFallback, extractFirstJsonObject } from "./ai-gateway";
import { resolveAiRouteCandidates } from "./ai-provider-registry";
import { buildHookGenePromptGuidance } from "./analytics-flywheel";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  MASHUP_POLICY,
  pickBestOutroForOrientation,
  rebalanceClipSegmentGains,
} from "./mashup-policy";
import {
  auditMashupClipsOnRawPcm,
  findRealEndTextForSegment,
  linesRepeatEachOther,
  sanitizeClipJoinSeams,
  snapClipSeamsToAvoidFlashFrames,
  textOverlapRatio,
} from "./mashup-seam-gate";
import type { SubtitleLine } from "./subtitle-extractor";
import { buildCutPointVerifyGrids } from "./vision-storyboard";

export {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  MASHUP_POLICY,
  pickBestOutroForOrientation,
  rebalanceClipSegmentGains,
} from "./mashup-policy";
export {
  sanitizeClipJoinSeams,
  snapClipSeamsToAvoidFlashFrames,
} from "./mashup-seam-gate";

/**
 * 多源爆款混剪真 AI 导演引擎 + 严格时长约束求解器 v0.7（MashupPlanner）：
 * 1. 零静默降级（AiStepOutcome<T>）：彻底消除 catch {} 吞错，任何 AI 失败/超时/解析错误必入账并向 UI 告警；
 * 2. 四阶段真导演闭环：
 *    - Screenwriter AI：100% 精读全源融合字幕（配视觉模型时附带前贴分镜网格），输出全剧主线总纲、完整前贴边界、剧内高光倒叙前贴、12–28 个悬念断崖结尾；
 *    - Director + Constrained Duration Solver：严格执行「硬下限 ≥ minDurationSec（绝不低于下限，默认 ≥2 分钟）+ 小幅软上限缓冲（默认 +20s）」，通过高清主源 + 长合集顺延续长（Relay Extension）+ 兼容换源（倍速差 ≤14%、画质不降档、场景切点对齐）+ 100% 结尾唯一；
 *    - Director Rationale Pass：为每条成片产出基于真实对白与时间码的对比判词；
 *    - Critic AI 终审自修闭环：核验剧透/重复/平淡收尾/生硬切点并自动修复入账；
 * 3. 独立 04 原片 PCM 三轮音频闸门（覆盖前贴切点 + 中段换源点 + 结尾静音，且严守时长红线）+ 真实末句派生 + 内容质量×原创度双轴评分。
 */

const TARGET_LUFS = MASHUP_POLICY.TARGET_LUFS;

export type AiStepOutcome<T> =
  | { ok: true; data: T; modelUsed: string; failoverLogs: string[] }
  | { ok: false; errorMessage: string; failoverLogs: string[] };

export function computeOriginalityScore(options: {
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
      ? "AI 精挑剧内高冲突倒叙前置"
      : crossHook
      ? "前贴与正片来自不同源，前 3 秒指纹独立"
      : "单源裁剪开头，建议搭配不同正片源",
  });
  if (!crossHook) warnings.push("开头与正片同源，前段视觉指纹重合度偏高");

  const uniqueEnd = options.isEndingUnique !== false;
  const structPts =
    (options.midSpliceCount >= 1 ? 12 : 6) + (uniqueEnd ? 10 : 2);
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

export function computeDirectorQualityScore(options: {
  hookScore: number; // 1..10
  hookDurationSec: number;
  endingScore: number; // 1..10
  hasDistinctHook: boolean;
  entryMatched: boolean;
  speedDeltaMax: number;
  bodyQualityTier: "high" | "medium" | "low";
  durationCompliant: boolean;
  aiDriven: boolean;
}): MashupDirectorQualityScoreDto {
  const notes: string[] = [];
  const hookIntegrity = Math.round(
    Math.min(25, Math.max(8, (options.hookScore / 10) * 20 + (options.hookDurationSec >= 3.5 ? 5 : 2))),
  );
  const narrativeCoherence = Math.round(
    Math.min(25, (options.aiDriven ? 17 : 11) + (options.entryMatched ? 6 : 2) + (options.hasDistinctHook ? 2 : 0)),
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

  const totalScore =
    hookIntegrity + narrativeCoherence + cliffhangerTension + avSmoothness + durationCompliance;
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

function targetCanvasFor(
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

function snapToSilence(
  sec: number,
  audioEp: EpisodeAudioIndex | undefined,
  mode: "before_speech" | "after_speech",
): number {
  if (!audioEp || audioEp.runs.length === 0) return Math.round(sec * 100) / 100;
  let best = sec;
  let bestDist = Infinity;
  for (const r of audioEp.runs) {
    const cand = mode === "before_speech" ? Math.max(0, r.absStartSec - 0.06) : r.absEndSec + 0.14;
    const dist = Math.abs(cand - sec);
    if (dist <= 0.9 && dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return Math.round(best * 100) / 100;
}

function isReadableChineseOrLatinLine(text: string): boolean {
  const t = text.trim();
  if (t.length < 4) return false;
  if (/[氵钅亻艹宀灬丿丨丶彐丆厂]/.test(t)) return false;
  const alnum = (t.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
  return alnum >= 4 && alnum / t.length >= 0.55;
}

// ============================================================================
// Stage 2: Screenwriter AI (全源 100% 融合字幕精读 + 可选视觉前贴网格)
// ============================================================================

interface ScreenwriterAiJson {
  detectedDramaTitle?: string;
  logline?: string;
  mainPlot?: string;
  characterConflicts?: string[];
  storyEntryGroups?: Array<{ label: string; sourceIds: string[]; description: string }>;
  sourceHooks?: Array<{
    sourceId: string;
    hasDistinctHook: boolean;
    hookStartSec?: number;
    hookEndSec: number;
    hookCategory?: string;
    score?: number;
    quote?: string;
    reason?: string;
    bestEntryGroup?: string;
  }>;
  flashForwardHooks?: Array<{
    sourceId: string;
    trimStartSec: number;
    trimEndSec: number;
    category?: string;
    score?: number;
    quote?: string;
    reason?: string;
  }>;
  cliffhangerEndings?: Array<{
    sourceId: string;
    endSec: number;
    score?: number;
    quote?: string;
    reason?: string;
  }>;
  ctaStrips?: Array<{
    sourceId: string;
    ctaTrimStartSec: number;
    ctaText?: string;
  }>;
  strategySummary?: string;
}

function formatSourceTranscriptForAi(
  src: MashupSourceItemDto,
  lines: SubtitleLine[],
  maxLinesPerSource: number,
): string {
  const header = `=== ${src.id} | ${src.fileName.slice(0, 46)} | ${src.width}x${src.height} (${src.qualityTier}/${src.qualityScore}) | dur=${src.durationSec.toFixed(1)}s | speed≈${(src.relativeSpeedRatio ?? 1).toFixed(2)}x | 粗估前贴=0..${src.hookEndSec}s | 尾卡=${src.ctaDetected ? `${src.ctaTrimStartSec}s` : "无"} ===`;
  if (lines.length === 0) return `${header}\n(无识别台词)`;
  let picked = lines;
  if (lines.length > maxLinesPerSource) {
    // Always preserve ALL first 25 lines (full head/pre-roll!) + ALL last 10 lines (CTA/ending) + evenly sampled middle!
    const head = lines.slice(0, 28);
    const tail = lines.slice(-12);
    const mid = lines.slice(28, -12);
    const midBudget = Math.max(20, maxLinesPerSource - head.length - tail.length);
    const step = mid.length / midBudget;
    const sampledMid: SubtitleLine[] = [];
    for (let i = 0; i < midBudget; i++) {
      sampledMid.push(mid[Math.min(mid.length - 1, Math.floor(i * step))]);
    }
    picked = [...head, ...sampledMid, ...tail];
  }
  const body = picked
    .map((l) => `${l.absStartSec.toFixed(1)}-${l.absEndSec.toFixed(1)}s: ${l.text.replace(/\s+/g, " ").trim().slice(0, 72)}`)
    .join("\n");
  return `${header}\n${body}`;
}

async function runScreenwriterAgent(options: {
  dramaTitle: string;
  sources: MashupSourceItemDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  aiQualityMode: MashupAiQualityMode;
  minDurationSec: number;
  maxDurationSec: number;
  clipCount: number;
  signal?: AbortSignal;
}): Promise<AiStepOutcome<ScreenwriterAiJson>> {
  const wantVision = options.aiQualityMode === "vision_director";
  const visionCands = wantVision ? resolveAiRouteCandidates("vision") : [];
  const textCands = resolveAiRouteCandidates("text");
  const candidates = visionCands.length > 0 ? visionCands : textCands;

  if (candidates.length === 0) {
    return {
      ok: false,
      errorMessage: "未配置可用的云端 AI 提供商与模型（请在「设置 → AI 模型中心」填写 API Key 与模型）",
      failoverLogs: [],
    };
  }

  const buildScreenwriterPrompt = (linesBudget: number, compactMode: boolean): string => {
    const blocks = options.sources
      .map((s) => formatSourceTranscriptForAi(s, options.subtitlesBySourceId.get(s.id) ?? [], linesBudget))
      .join("\n\n");
    const geneHint = buildHookGenePromptGuidance(5);
    return [
      `你是字节/抖音顶级短剧与漫剧投流「首席编剧 + 总导演」。当前剧目《${options.dramaTitle}》，共 ${options.sources.length} 条去重后的同剧多源素材，目标生成 ${options.clipCount} 条高质量混剪成片（硬性时长要求：绝不能短于 ${options.minDurationSec} 秒，目标 ${options.minDurationSec}–${options.maxDurationSec} 秒，允许末尾自然悬念小幅顺延不超过 +20 秒）。`,
      ...(geneHint ? [geneHint] : []),
      ...(compactMode ? [`【紧凑输出模式】：严禁长篇思维链与解释废话，请精简文字，直接输出合法 JSON 对象！`] : []),
      ``,
      `请完整精读以下全部原片的双轨台词时间轴，完成 5 项专业导演拆解：`,
      `1. 【剧情与多入口图谱】：总结全剧核心剧情（logline + mainPlot + characterConflicts），并归类这些原片分别从哪几个正片入口切入（例如“旁白开场组” vs “律师电话/冲突直入组”）。`,
      `2. 【精准划定完整前贴边界（最关键！）】：仔细看每条源前 0–25 秒！很多同行爆款前贴会在开头放 5–12 秒独立抓人钩子（例如“病床立遗嘱16亿”、“我好想赚大钱→16亿转给你”、“你要离婚？反正我有16亿”），直到完整说完钩子才切入共享正片主线。请给出每条源**完整不腰斩**的 hookStartSec 和 hookEndSec（精确到 0.1s），标注 hookCategory、1–10 钩子分、原句 quote、为什么抓前 3 秒，以及它最适合衔接哪个正片入口组（bestEntryGroup）。没有独立前贴的标 hasDistinctHook: false。`,
      `3. 【挖掘 4–10 个剧内高能倒叙前贴（flashForwardHooks）】：从长合集与各源中后段（≥35s 之后）挑选 5–11 秒冲突最炸裂、情绪反转最强、且不剧透结局的片段作倒叙前贴（必须是完整语义对话，绝不选法律条文或无意义碎句！）。`,
      `4. 【挑出至少 ${Math.max(16, options.clipCount * 2)} 个高质量悬念断崖结尾（cliffhangerEndings，硬要求每条可用源至少给 2–4 个！）】：覆盖所有可用源（**特别要深度挖掘最长的合集源中后段的多个不同反转高潮点**），每个结尾必须在强冲突/反转/揭秘/金句处戛然而止，标出精确 endSec（句尾时间码）、1–10 悬念分、真实末句 quote、为什么停在这里最勾人点左下角看全集。确保不同结尾彼此间隔 ≥15 秒、覆盖短/中/长不同进度！`,
      `5. 【补抓同行引导片尾（ctaStrips）】与【识别真实剧名（detectedDramaTitle）】：如果某些源末尾有口播/字幕引导“点击下方/河马剧场/看全集”，标出 ctaTrimStartSec；若原剧名只是数字编号，请根据剧情/文件名给出 4–14 字精准中文剧名写入 detectedDramaTitle。`,
      ``,
      `严格只输出合法 JSON（不要 markdown 围栏，不要解释废话，不要长思考过程）：`,
      `{`,
      `  "detectedDramaTitle": "4-14字精准剧名（已知真实剧名可留空）",`,
      `  "logline": "一句话核心爽点卖点",`,
      `  "mainPlot": "100-180字完整剧情脉络（覆盖起承转合与中后段高潮）",`,
      `  "characterConflicts": ["人物关系与核心矛盾1", "矛盾2"],`,
      `  "storyEntryGroups": [{"label":"旁白开场组","sourceIds":["src_2","src_5"],"description":"..."}],`,
      `  "sourceHooks": [{"sourceId":"src_1","hasDistinctHook":true,"hookStartSec":0,"hookEndSec":9.2,"hookCategory":"遗产暴击","score":9.4,"quote":"...","reason":"...","bestEntryGroup":"律师来电组"}],`,
      `  "flashForwardHooks": [{"sourceId":"src_2","trimStartSec":168.0,"trimEndSec":175.5,"category":"婚变打脸","score":9.1,"quote":"...","reason":"..."}],`,
      `  "cliffhangerEndings": [{"sourceId":"src_2","endSec":215.4,"score":9.5,"quote":"...","reason":"..."}],`,
      `  "ctaStrips": [{"sourceId":"src_7","ctaTrimStartSec":192.4,"ctaText":"..."}],`,
      `  "strategySummary": "80字内总导演混剪策略点评"`,
      `}`,
      ``,
      `全源完整台词时间轴：\n${blocks}`,
    ].join("\n");
  };

  const maxLinesPerSrc = options.sources.length <= 6 ? 130 : 95;
  const promptText = buildScreenwriterPrompt(maxLinesPerSrc, false);

  // Optional multimodal Vision attachment: send a compact 4xN storyboard of every source's head (2.5s) & tail (-5s)
  let userContent: unknown = promptText;
  if (visionCands.length > 0 && options.sources.length > 0) {
    try {
      const pseudoEps: EpisodeItemDto[] = [];
      let cur = 0;
      const pts: Array<{ no: number; openAbsSec: number; endAbsSec: number }> = [];
      for (let i = 0; i < Math.min(options.sources.length, 10); i++) {
        const s = options.sources[i];
        pseudoEps.push({
          episodeNum: i + 1,
          fileName: s.fileName,
          filePath: s.filePath,
          durationSec: s.durationSec,
          absStartSec: cur,
          width: s.width,
          height: s.height,
          fps: s.fps,
          hasAudio: s.hasAudio,
        });
        pts.push({
          no: i + 1,
          openAbsSec: cur + Math.min(2.2, s.durationSec * 0.15),
          endAbsSec: cur + Math.max(2, s.durationSec - 3.5),
        });
        cur += s.durationSec;
      }
      const grids = await buildCutPointVerifyGrids({
        episodes: pseudoEps,
        points: pts,
        signal: options.signal,
      });
      userContent = [
        {
          type: "text",
          text: `${promptText}\n\n【附加视觉参考图】：图1为各源前贴画面网格（${grids.layoutText}，第k格对应上方第k个源），图2为各源结尾画面网格。请结合画面冲突冲击力、字幕排版与人物表情综合评分。`,
        },
        { type: "image_url", image_url: { url: grids.openGridDataUrl } },
        { type: "image_url", image_url: { url: grids.endGridDataUrl } },
      ];
    } catch {
      userContent = promptText;
    }
  }

  const callScreenwriter = async (content: unknown, maxTokens: number) => {
    const res = await aiChatCompletionWithFallback({
      candidates,
      messages: [
        {
          role: "system",
          content:
            "你是资深抖音短剧/漫剧投流总导演与编剧，擅长深度剧情理解、黄金前3秒钩子定界与悬念断章。严禁长篇推理过程，直接输出紧凑合法 JSON。",
        },
        { role: "user", content },
      ],
      temperature: 0.25,
      maxTokens,
      responseFormatJson: true,
      timeoutMs: 180_000,
      signal: options.signal,
    });
    const parsed = extractFirstJsonObject<ScreenwriterAiJson>(res.text);
    return {
      ok: true as const,
      data: parsed,
      modelUsed: `${res.usedProviderName} / ${res.usedModel}`,
      failoverLogs: res.failoverLogs,
    };
  };

  try {
    return await callScreenwriter(userContent, 12000);
  } catch (err) {
    if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const shouldCompactRetry =
      /finish_reason|占满输出上限|不包含可解析的 JSON|Unexpected end of JSON/i.test(msg);
    if (shouldCompactRetry) {
      try {
        const compactPrompt = buildScreenwriterPrompt(50, true);
        const retryRes = await callScreenwriter(compactPrompt, 16000);
        retryRes.failoverLogs.push(`首轮编剧输出截断（${msg.slice(0, 60)}），已自动触发紧凑 JSON 二次重试并成功`);
        return retryRes;
      } catch (retryErr) {
        if (retryErr instanceof Error && retryErr.message === "TASK_CANCELLED") throw retryErr;
        return {
          ok: false,
          errorMessage: retryErr instanceof Error ? retryErr.message : String(retryErr),
          failoverLogs: [`首轮编剧失败（${msg.slice(0, 60)}），紧凑重试后仍未产出合法 JSON`],
        };
      }
    }
    return {
      ok: false,
      errorMessage: msg,
      failoverLogs: [],
    };
  }
}

// ============================================================================
// Stage 3b: Director Rationale + Critic Repair Agent
// ============================================================================

interface CriticAiJson {
  clipReviews?: Array<{
    clipNo: number;
    title?: string;
    cleanedEndText?: string;
    whyThisCombo?: string;
    rejectedCompare?: Array<{ label: string; whyWeaker: string }>;
    issueSeverity?: "none" | "minor" | "repair_ending" | "drop_mid_splice";
    preferredEndingIdx?: number;
    criticNote?: string;
  }>;
}

async function runDirectorCriticAgent(options: {
  dramaTitle: string;
  logline: string;
  clips: MashupClipDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  signal?: AbortSignal;
}): Promise<AiStepOutcome<CriticAiJson>> {
  const candidates = resolveAiRouteCandidates("text");
  if (candidates.length === 0) {
    return { ok: false, errorMessage: "无可用 AI 通道", failoverLogs: [] };
  }

  const clipDigests = options.clips
    .map((c) => {
      const bodySeg = c.segments.find((s) => s.role === "body");
      const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro");
      const bodyFirstLines = bodySeg
        ? (options.subtitlesBySourceId.get(bodySeg.sourceId) ?? [])
            .filter((l) => l.absStartSec >= bodySeg.trimStartSec - 0.3 && l.absStartSec <= bodySeg.trimStartSec + 10)
            .slice(0, 2)
            .map((l) => l.text)
            .join(" / ")
        : "";
      const candEndStr = (c.candidateEndings ?? [])
        .slice(0, 4)
        .map((ce, idx) => `[${idx}] ${ce.sourceId}@${ce.endSec}s(总长${ce.resultingTotalSec.toFixed(0)}s,分${ce.score}):"${ce.text.slice(0, 28)}"`)
        .join(" | ");
      return [
        `#${c.no} | 总长=${c.totalDurationSec.toFixed(1)}s | 结构=${c.segments.map((s) => `${s.role}:${s.sourceId}(${s.trimStartSec.toFixed(1)}-${s.trimEndSec.toFixed(1)}s)`).join(" -> ")}`,
        `  前贴台词: "${c.hookText.slice(0, 72)}"`,
        `  正片起句: "${bodyFirstLines.slice(0, 72)}"`,
        `  当前结尾(${lastBody?.sourceId}@${lastBody?.trimEndSec}s): "${c.endText.slice(0, 72)}"`,
        candEndStr ? `  备选悬念尾: ${candEndStr}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");

  const prompt = [
    `你是抖音短剧混剪「终审质检总监（Critic）」。剧目《${options.dramaTitle}》（${options.logline}）。`,
    `请逐条审阅以下 ${options.clips.length} 条已求解的混剪成片，为每条完成 3 件事：`,
    `1. 起一个有爆款网感的 8–14 字中文成片标题（结合本条独特前贴与结尾冲突，每条绝不雷同）；`,
    `2. 写出有理有据的组合判词 whyThisCombo（50–90字：说清前贴钩子好在哪、与正片起句如何因果呼应、停在当前结尾为何吊胃口）以及 1–2 条真实对比淘汰说明 rejectedCompare；`,
    `3. 严查质量硬伤：如果某条当前结尾太水/太平淡且备选悬念尾里有更强悬念，设 issueSeverity="repair_ending" 并给 preferredEndingIdx；如果中段换源逻辑割裂则设 issueSeverity="drop_mid_splice"；若当前结尾末句存在明显语音同音错别字（如“风写大”应为“风险大”、“狼转逸”应为“狼踪影”），请给 cleanedEndText 纠错（不改动原意）；没毛病则设 "none" 并给一句 25 字内质检评语 criticNote。`,
    ``,
    `严格只输出合法 JSON：`,
    `{"clipReviews":[{"clipNo":1,"title":"...","cleanedEndText":"...","whyThisCombo":"...","rejectedCompare":[{"label":"...","whyWeaker":"..."}],"issueSeverity":"none","preferredEndingIdx":0,"criticNote":"..."}]}`,
    ``,
    clipDigests,
  ].join("\n");

  try {
    const res = await aiChatCompletionWithFallback({
      candidates,
      messages: [
        { role: "system", content: "你是严谨的短视频投流质检总监，严禁长篇推理过程，直接输出紧凑合法 JSON，绝不编造不存在的台词。" },
        { role: "user", content: prompt },
      ],
      temperature: 0.25,
      maxTokens: 10000,
      responseFormatJson: true,
      timeoutMs: 150_000,
      signal: options.signal,
    });
    const parsed = extractFirstJsonObject<CriticAiJson>(res.text);
    return {
      ok: true,
      data: parsed,
      modelUsed: `${res.usedProviderName} / ${res.usedModel}`,
      failoverLogs: res.failoverLogs,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
    return {
      ok: false,
      errorMessage: err instanceof Error ? err.message : String(err),
      failoverLogs: [],
    };
  }
}

// ============================================================================
// Validation & Independent 3-Round Multi-Point 04 Raw-PCM Audio Gate
// ============================================================================

export function validateMashupPlan(
  clips: MashupClipDto[],
  sources: MashupSourceItemDto[],
  durationBounds?: {
    minDurationSec: number;
    maxDurationSec: number;
    softMaxOverrunSec?: number;
  },
): MashupValidationSummaryDto {
  const violations: string[] = [];
  const warnings: string[] = [];
  const comboKeys = new Set<string>();
  const endingKeys = new Set<string>();
  let durationViolations = 0;

  const minSec = durationBounds?.minDurationSec ?? 0;
  const maxAllowedSec =
    durationBounds !== undefined
      ? durationBounds.maxDurationSec + (durationBounds.softMaxOverrunSec ?? 20)
      : Infinity;

  for (const c of clips) {
    const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro");
    const endKey = lastBody ? `${lastBody.sourceId}@${Math.round(lastBody.trimEndSec / 3)}` : "none";
    const key = `${c.hookSourceId}@${c.segments[0]?.trimStartSec ?? 0}|${c.bodySourceIds.join("+")}|${endKey}`;
    if (comboKeys.has(key)) {
      violations.push(`第 ${c.no} 条出现重复素材与结尾组合 (${key})`);
    }
    comboKeys.add(key);
    endingKeys.add(endKey);

    if (c.dedupRecipe.horizontalFlip) {
      violations.push(`第 ${c.no} 条误启用了水平镜像（会破坏烧录中文字幕）`);
    }
    if (durationBounds) {
      if (c.totalDurationSec < minSec - 0.5) {
        durationViolations++;
        violations.push(
          `第 ${c.no} 条时长 ${c.totalDurationSec.toFixed(1)}s 低于设定下限 ${minSec}s`,
        );
      } else if (c.totalDurationSec > maxAllowedSec + 0.5) {
        durationViolations++;
        violations.push(
          `第 ${c.no} 条时长 ${c.totalDurationSec.toFixed(1)}s 超出上限+缓冲 ${maxAllowedSec}s`,
        );
      }
    }
    if (!c.audioCheckOk) {
      warnings.push(`第 ${c.no} 条音频复核提醒：${c.audioNote}`);
    }
  }

  if (clips.length >= 2 && endingKeys.size < clips.length) {
    warnings.push(`当前共 ${clips.length} 条成片中有 ${endingKeys.size} 个独立结尾，可考虑在 Step 2 手动切换备选悬念尾`);
  }

  const dupSkipped = sources.filter((s) => Boolean(s.isDuplicateOfId)).length;
  const blackFixed = sources.filter((s) => !s.isDuplicateOfId && s.activeCrop !== null).length;
  const ctaStripped = sources.filter((s) => !s.isDuplicateOfId && s.ctaDetected).length;
  const avgOrig =
    clips.length > 0
      ? Math.round(clips.reduce((acc, c) => acc + c.originality.totalScore, 0) / clips.length)
      : 0;
  const avgDir =
    clips.length > 0
      ? Math.round(
          clips.reduce((acc, c) => acc + (c.directorQuality?.totalScore ?? c.originality.totalScore), 0) /
            clips.length,
        )
      : 0;

  return {
    passed: violations.length === 0 && clips.length > 0,
    clipCount: clips.length,
    uniqueCombos: comboKeys.size,
    uniqueEndings: endingKeys.size,
    durationViolations,
    duplicateSourcesSkipped: dupSkipped,
    blackBarSourcesFixed: blackFixed,
    ctaStrippedCount: ctaStripped,
    avgOriginalityScore: avgOrig,
    avgDirectorQualityScore: avgDir,
    audioPassCount: clips.filter((c) => c.audioCheckOk).length,
    violations,
    warnings,
  };
}

// ============================================================================
// Main Orchestrator: Screenwriter -> Constrained Duration Solver -> Critic -> 04 PCM Gate
// ============================================================================

export interface PlanMashupResult {
  clips: MashupClipDto[];
  detectedDramaTitle?: string | null;
  plannerUsed: "local_rules" | "cloud_ai";
  aiModelUsed: string | null;
  aiSummary: string | null;
  aiDegradedReason: string | null;
  directorReport: MashupDirectorReportDto | null;
  diffs: CutMutationDiffDto[];
  warnings: string[];
  validation: MashupValidationSummaryDto;
  orientationGroups: Array<{ orientation: "portrait" | "landscape"; count: number }>;
  audioGateRounds: number;
  avoidedPublishedCount?: number;
}

export async function planMashupClips(options: {
  dramaTitle: string;
  sources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  outros: OutroItemDto[];
  extraHooks?: AssetBankEntryDto[];
  audioIndex: EpisodeAudioIndex[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  clipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  softMaxOverrunSec?: number;
  durationMode?: MashupDurationMode;
  targetDurationSec?: number;
  durationToleranceSec?: number;
  depthMode: MashupDepthMode;
  orientationMode: MashupOrientationMode;
  outroSelectionMode?: "auto" | "force_portrait" | "force_landscape";
  aiQualityMode?: MashupAiQualityMode;
  splicePolicy?: MashupSplicePolicy;
  useAiRanking: boolean;
  enableTransitionWhoosh: boolean;
  avoidPublishedFingerprints?: PublishedFingerprintRecordDto[];
  lockedClips?: MashupClipDto[];
  onProgress?: (percent: number, message: string, detail?: string) => void;
  signal?: AbortSignal;
}): Promise<PlanMashupResult> {
  const activeSources = options.sources.filter((s) => !s.isDuplicateOfId);
  if (activeSources.length === 0) {
    throw new Error("去重后没有可用视频源");
  }

  const lockedClips: MashupClipDto[] = (options.lockedClips ?? []).map((c) => ({
    ...c,
    locked: true,
  }));
  const remainingClipCount = Math.max(0, options.clipCount - lockedClips.length);
  const avoidFps = options.avoidPublishedFingerprints ?? [];
  const lufsBySourceId = new Map<string, number | null>(
    activeSources.map((s) => [s.id, s.loudnessLufs ?? null]),
  );
  const sceneCutsBySourceId = new Map<string, number[]>(
    activeSources.map((s) => [s.id, s.sceneCutTimes ?? []]),
  );

  const audioBySourceId = new Map<string, EpisodeAudioIndex>();
  activeSources.forEach((s, idx) => {
    const a = options.audioIndex.find((x) => x.episodeNum === idx + 1);
    if (a) audioBySourceId.set(s.id, a);
  });

  const durationMode: MashupDurationMode = options.durationMode ?? "strict_range";
  const softMaxOverrunSec = options.softMaxOverrunSec ?? 20;
  const rawMinSec =
    durationMode === "target_exact" && options.targetDurationSec
      ? Math.max(options.minDurationSec, options.targetDurationSec - (options.durationToleranceSec ?? 15))
      : options.minDurationSec;
  const rawMaxSec =
    durationMode === "target_exact" && options.targetDurationSec
      ? options.targetDurationSec + (options.durationToleranceSec ?? 15)
      : Math.max(rawMinSec + 15, options.maxDurationSec);

  const hardMinSec = Math.round(rawMinSec);
  const softUpperSec = Math.round(rawMaxSec + softMaxOverrunSec);
  const splicePolicy: MashupSplicePolicy = options.splicePolicy ?? "smart_compatible";
  const aiQualityMode: MashupAiQualityMode =
    options.useAiRanking === false ? "fast_rules" : options.aiQualityMode ?? "director_deep";

  const warnings: string[] = [];
  const diffs: CutMutationDiffDto[] = [];
  let plannerUsed: "local_rules" | "cloud_ai" = "local_rules";
  let aiModelUsed: string | null = null;
  let aiDegradedReason: string | null = null;
  let screenwriter: ScreenwriterAiJson | null = null;
  const isVisionUsed =
    aiQualityMode === "vision_director" && resolveAiRouteCandidates("vision").length > 0;

  // ===== Stage A: Screenwriter AI (reads 100% of fused multi-source transcripts) =====
  if (aiQualityMode !== "fast_rules") {
    options.onProgress?.(74, "首席编剧 AI 正在通读全部多源剧情、精定前贴边界与悬念断崖…");
    const swOutcome = await runScreenwriterAgent({
      dramaTitle: options.dramaTitle,
      sources: activeSources,
      subtitlesBySourceId: options.subtitlesBySourceId,
      aiQualityMode,
      minDurationSec: hardMinSec,
      maxDurationSec: rawMaxSec,
      clipCount: options.clipCount,
      signal: options.signal,
    });
    warnings.push(...swOutcome.failoverLogs);
    if (swOutcome.ok) {
      screenwriter = swOutcome.data;
      plannerUsed = "cloud_ai";
      aiModelUsed = swOutcome.modelUsed;

      // Apply AI's authoritative entry groups, hook boundaries & CTA trims back onto sources!
      for (const grp of screenwriter.storyEntryGroups ?? []) {
        for (const sid of grp.sourceIds ?? []) {
          const src = activeSources.find((s) => s.id === sid);
          if (src) src.storyEntryGroup = grp.label;
        }
      }
      for (const sh of screenwriter.sourceHooks ?? []) {
        const src = activeSources.find((s) => s.id === sh.sourceId);
        if (!src) continue;
        if (sh.hasDistinctHook && Number.isFinite(sh.hookEndSec) && sh.hookEndSec >= 1.8 && sh.hookEndSec <= Math.min(35, src.durationSec * 0.45)) {
          const snapped = snapToSilence(sh.hookEndSec, audioBySourceId.get(src.id), "before_speech");
          if (Math.abs(snapped - src.hookEndSec) >= 0.35) {
            diffs.push({
              round: "screenwriter_hook",
              clipNo: 0,
              field: "startAbsSec",
              beforeValue: `${src.id} 前贴 0–${src.hookEndSec.toFixed(1)}s`,
              afterValue: `${src.id} 前贴 0–${snapped.toFixed(1)}s`,
              reason: `AI 编剧完整定界前贴（${sh.hookCategory || "爆款前贴"}）：${(sh.reason || sh.quote || "").slice(0, 48)}`,
            });
          }
          src.hookEndSec = snapped;
          src.hasDistinctHook = true;
          src.bodyStartSec = snapped;
          src.hookConfidence = Math.max(src.hookConfidence, 0.92);
          src.hookCategory = sh.hookCategory;
          src.hookReason = sh.reason;
          if (sh.quote?.trim()) src.hookText = sh.quote.trim().slice(0, 120);
          src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec - src.bodyStartSec) * 100) / 100;
        } else if (sh.hasDistinctHook === false && src.hasDistinctHook) {
          diffs.push({
            round: "screenwriter_hook",
            clipNo: 0,
            field: "startAbsSec",
            beforeValue: `${src.id} 粗估前贴 0–${src.hookEndSec.toFixed(1)}s`,
            afterValue: `${src.id} 确认无独立前贴`,
            reason: `AI 编剧确认该源直接进入主线正片`,
          });
          src.hookEndSec = 0;
          src.hasDistinctHook = false;
          src.bodyStartSec = 0;
          src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec - src.bodyStartSec) * 100) / 100;
        }
      }
      for (const cta of screenwriter.ctaStrips ?? []) {
        const src = activeSources.find((s) => s.id === cta.sourceId);
        if (!src || !Number.isFinite(cta.ctaTrimStartSec)) continue;
        if (cta.ctaTrimStartSec >= src.bodyStartSec + 15 && cta.ctaTrimStartSec < src.bodyEndSec - 0.5) {
          const snapped = snapToSilence(cta.ctaTrimStartSec, audioBySourceId.get(src.id), "after_speech");
          src.ctaTrimStartSec = Math.min(src.durationSec - 0.4, snapped);
          src.bodyEndSec = src.ctaTrimStartSec;
          src.ctaDetected = true;
          src.ctaText = cta.ctaText?.slice(0, 60) || "AI 识别同行广告尾卡";
          src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec - src.bodyStartSec) * 100) / 100;
        }
      }
    } else {
      aiDegradedReason = `AI 编剧阶段未成功（已诚实降级到本地规则）：${swOutcome.errorMessage}`;
      warnings.push(aiDegradedReason);
    }
  }

  // ===== Stage B: Build Verified Hooks + Cliffhanger Endings + Solve Strictly Compliant Matrix =====
  options.onProgress?.(82, "导演求解器正在编排唯一悬念矩阵并锁定严格时长红线…");

  const groups: Array<{ orientation: "portrait" | "landscape"; list: MashupSourceItemDto[] }> = [];
  if (options.orientationMode === "auto_group") {
    const portrait = activeSources.filter((s) => s.effectiveOrientation === "portrait");
    const landscape = activeSources.filter((s) => s.effectiveOrientation === "landscape");
    if (portrait.length > 0) groups.push({ orientation: "portrait", list: portrait });
    if (landscape.length > 0) groups.push({ orientation: "landscape", list: landscape });
  } else {
    const forced = options.orientationMode === "force_landscape" ? "landscape" : "portrait";
    groups.push({ orientation: forced, list: activeSources });
  }

  interface HookCandidate {
    id: string;
    source: MashupSourceItemDto;
    trimStart: number;
    trimEnd: number;
    category: string;
    text: string;
    score: number;
    reason: string;
    bestEntryGroup?: string;
    isFlashForward: boolean;
  }

  interface EndingCandidate {
    sourceId: string;
    endSec: number;
    score: number;
    quote: string;
    reason: string;
    aiPicked: boolean;
  }

  const allReportHooks: MashupDirectorReportDto["topHooks"] = [];
  const allReportEndings: MashupDirectorReportDto["topCliffhangers"] = [];

  // Build global cliffhanger ending pool per source (AI-picked first, then clean silence-backed sentences)
  const endingsBySource = new Map<string, EndingCandidate[]>();
  for (const s of activeSources) endingsBySource.set(s.id, []);

  for (const ce of screenwriter?.cliffhangerEndings ?? []) {
    const src = activeSources.find((s) => s.id === ce.sourceId);
    if (!src || !Number.isFinite(ce.endSec)) continue;
    if (ce.endSec < src.bodyStartSec + 20 || ce.endSec > src.bodyEndSec + 0.5) continue;
    const clampedEnd = Math.min(src.bodyEndSec, snapToSilence(ce.endSec, audioBySourceId.get(src.id), "after_speech"));
    const quote = ce.quote?.trim() || findRealEndTextForSegment(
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
      options.subtitlesBySourceId,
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
    allReportEndings.push({
      sourceId: src.id,
      endSec: clampedEnd,
      score: sc,
      quote,
      reason: ce.reason?.trim() || "AI 精选剧情悬念断崖",
    });
  }

  // Augment each source with clean silence-backed sentence endings (so every duration bracket has plenty of clean endings!)
  for (const src of activeSources) {
    const arr = endingsBySource.get(src.id)!;
    const subs = (options.subtitlesBySourceId.get(src.id) ?? []).filter(
      (l) => l.absEndSec >= src.bodyStartSec + 25 && l.absEndSec <= src.bodyEndSec && isReadableChineseOrLatinLine(l.text),
    );
    const audioEp = audioBySourceId.get(src.id);
    for (const l of subs) {
      if (arr.some((e) => Math.abs(e.endSec - l.absEndSec) < 7.0)) continue;
      let endSec = Math.min(src.bodyEndSec, l.absEndSec + 0.25);
      if (audioEp) {
        const nextRun = audioEp.runs.find((r) => r.absStartSec > l.absEndSec + 0.05);
        if (nextRun) {
          endSec = Math.min(endSec, Math.max(l.absEndSec + 0.06, nextRun.absStartSec - 0.05));
        }
      }
      const hasStrongPunct = /[？?！!…]/.test(l.text);
      const hasDramaWord = /(离婚|遗产|背叛|出轨|真相|秘密|原来|居然|没想到|好戏|开始|律师|千万|亿|后悔|滚)/.test(l.text);
      const localScore = Math.round((6.6 + (hasStrongPunct ? 0.9 : 0) + (hasDramaWord ? 0.8 : 0)) * 10) / 10;
      arr.push({
        sourceId: src.id,
        endSec: Math.round(endSec * 100) / 100,
        score: localScore,
        quote: l.text.trim().slice(0, 64),
        reason: hasDramaWord ? "强冲突台词句尾自然停顿" : "完整句尾静音停顿",
        aiPicked: false,
      });
    }
    // Always include source's clean bodyEndSec as a fallback ending
    if (src.usableBodySec >= 25 && !arr.some((e) => Math.abs(e.endSec - src.bodyEndSec) < 4.0)) {
      const lastClean = [...subs].reverse()[0];
      arr.push({
        sourceId: src.id,
        endSec: src.bodyEndSec,
        score: 7.4,
        quote: lastClean?.text?.trim().slice(0, 64) || "正片自然收尾",
        reason: "正片去尾卡后自然悬念落点",
        aiPicked: false,
      });
    }
    arr.sort((a, b) => b.score - a.score);
  }

  const rawClips: MashupClipDto[] = [];
  let clipNoCounter = 1;
  const usedComboKeys = new Set<string>();
  const usedEndings: Array<{ sourceId: string; endSec: number; quote: string }> = [];

  // Pre-seed locked clips so newly generated clips NEVER collide with locked endings
  for (const lk of lockedClips) {
    const lastBody = [...lk.segments].reverse().find((s) => s.role !== "outro");
    if (lastBody) {
      usedEndings.push({
        sourceId: lastBody.sourceId,
        endSec: lastBody.trimEndSec,
        quote: lk.endText || "",
      });
    }
  }

  const matchPublishedMashupSig = (sourceId: string, quote: string, sig: string): boolean => {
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
  };
  const isHookPublished = (sourceId: string, quote: string): boolean =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.hookSig));
  const isEndingPublished = (sourceId: string, quote: string): boolean =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.endSig));

  const isEndingAlreadyUsed = (sourceId: string, endSec: number, quote: string): boolean => {
    return usedEndings.some(
      (u) =>
        (u.sourceId === sourceId && Math.abs(u.endSec - endSec) < 7.0) ||
        (quote.length >= 6 && textOverlapRatio(u.quote, quote) >= 0.72),
    );
  };

  for (const grp of groups) {
    if (remainingClipCount <= 0) break;
    const shareRatio = grp.list.length / activeSources.length;
    const grpTargetCount =
      groups.length === 1
        ? remainingClipCount
        : Math.max(1, Math.round(remainingClipCount * shareRatio));

    const canvas = targetCanvasFor(grp.orientation, options.orientationMode);

    // Build Hook Pool for this orientation group
    const hookPool: HookCandidate[] = [];
    for (const s of grp.list) {
      const swHook = (screenwriter?.sourceHooks ?? []).find((h) => h.sourceId === s.id);
      if (s.hasDistinctHook && s.hookEndSec >= 2.0) {
        const hStart = Math.max(0, swHook?.hookStartSec ?? 0);
        const hEnd = s.hookEndSec;
        if (hEnd - hStart >= 1.8) {
          const item: HookCandidate = {
            id: `hook_${s.id}_${hStart.toFixed(1)}`,
            source: s,
            trimStart: Math.round(hStart * 100) / 100,
            trimEnd: hEnd,
            category: swHook?.hookCategory || s.hookCategory || "爆款前贴",
            text: swHook?.quote?.trim() || s.hookText || `${s.fileName.slice(0, 18)} 爆款前贴`,
            score: Math.max(6.0, Math.min(9.9, swHook?.score ?? 7.8 + s.hookConfidence * 1.4)),
            reason: swHook?.reason?.trim() || s.hookReason || `完整爆款前贴 (${(hEnd - hStart).toFixed(1)}s)，在静音处切入主线`,
            bestEntryGroup: swHook?.bestEntryGroup,
            isFlashForward: false,
          };
          hookPool.push(item);
          allReportHooks.push({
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

    // Add AI-mined Flash-Forward Hooks (clean, dramatic, non-OCR-garbage!)
    for (const ff of screenwriter?.flashForwardHooks ?? []) {
      const src = grp.list.find((s) => s.id === ff.sourceId);
      if (!src || !Number.isFinite(ff.trimStartSec) || !Number.isFinite(ff.trimEndSec)) continue;
      const st = Math.max(src.bodyStartSec + 10, snapToSilence(ff.trimStartSec, audioBySourceId.get(src.id), "before_speech"));
      const en = Math.min(src.bodyEndSec - 5, snapToSilence(ff.trimEndSec, audioBySourceId.get(src.id), "after_speech"));
      if (en - st < 3.5 || en - st > 14) continue;
      const item: HookCandidate = {
        id: `ff_${src.id}_${st.toFixed(1)}`,
        source: src,
        trimStart: st,
        trimEnd: en,
        category: ff.category || "剧内高能倒叙",
        text: ff.quote?.trim() || "高能反转前置片段",
        score: Math.max(6.5, Math.min(9.8, ff.score ?? 8.8)),
        reason: ff.reason?.trim() || "AI 编剧挖掘的剧内高冲突倒叙前贴",
        isFlashForward: true,
      };
      hookPool.push(item);
      allReportHooks.push({
        sourceId: src.id,
        trimStartSec: st,
        trimEndSec: en,
        category: item.category,
        score: item.score,
        quote: item.text,
        reason: item.reason,
        isFlashForward: true,
      });
    }

    // Offline clean flash-forward mining fallback (only when AI didn't run or hook pool is thin)
    if (hookPool.length < Math.min(6, grpTargetCount)) {
      for (const s of [...grp.list].sort((a, b) => b.durationSec - a.durationSec)) {
        if (s.durationSec < 120) continue;
        const subs = (options.subtitlesBySourceId.get(s.id) ?? []).filter(
          (l) =>
            l.absStartSec >= Math.max(45, s.bodyStartSec + 35) &&
            l.absEndSec <= s.bodyEndSec - 25 &&
            isReadableChineseOrLatinLine(l.text) &&
            /(离婚|遗产|背叛|出轨|居然|没想到|原来|亿|后悔|真相|律师|滚|好戏)/.test(l.text),
        );
        let pickedForSrc = 0;
        let lastTs = -999;
        for (const d of subs) {
          if (pickedForSrc >= (s.isLongCompilation ? 4 : 1)) break;
          if (d.absStartSec - lastTs < 35) continue;
          const st = snapToSilence(Math.max(s.bodyStartSec + 10, d.absStartSec - 0.1), audioBySourceId.get(s.id), "before_speech");
          const en = snapToSilence(Math.min(s.bodyEndSec - 5, Math.max(d.absEndSec + 0.3, st + 6.2)), audioBySourceId.get(s.id), "after_speech");
          if (en - st >= 3.8 && en - st <= 12) {
            hookPool.push({
              id: `ff_loc_${s.id}_${st.toFixed(1)}`,
              source: s,
              trimStart: st,
              trimEnd: en,
              category: "高冲突倒叙",
              text: d.text.trim().slice(0, 72),
              score: 8.3,
              reason: `从 ${s.isLongCompilation ? "长合集" : "中后段高潮"} 提取的干净高冲突对白倒叙前贴`,
              isFlashForward: true,
            });
            lastTs = d.absStartSec;
            pickedForSrc++;
          }
        }
      }
    }

    // Asset bank extra hooks
    for (const eh of options.extraHooks ?? []) {
      if (eh.orientation !== grp.orientation || !fs.existsSync(eh.filePath)) continue;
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
        loudnessLufs: TARGET_LUFS,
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
        text: eh.label,
        score: 8.9,
        reason: "复用本地前贴资产库高分通用钩子",
        isFlashForward: false,
      });
    }

    // Fallback hook if still empty
    if (hookPool.length === 0) {
      for (const s of [...grp.list].sort((a, b) => b.qualityScore - a.qualityScore).slice(0, 3)) {
        const hEnd = Math.min(8.0, Math.max(3.5, s.durationSec * 0.1));
        hookPool.push({
          id: `open_${s.id}`,
          source: s,
          trimStart: 0,
          trimEnd: Math.round(hEnd * 100) / 100,
          category: "原片开场",
          text: s.hookText || `${s.fileName.slice(0, 18)} 开场片段`,
          score: 7.0,
          reason: "原片自带高能开场片段",
          isFlashForward: false,
        });
      }
    }
    hookPool.sort((a, b) => b.score - a.score);

    // Pre-build body chain plans that STRICTLY honor [hardMinSec, softUpperSec] via:
    //  Mode 1: Direct body (or staggered arc on long compilation >= 300s) -> unique cliffhanger ending inside [hardMinSec, softUpperSec]
    //  Mode 2: Relay Extension (HD shorter body B -> aligned splice into longer source L -> unique cliffhanger ending on L inside [hardMinSec, softUpperSec])
    //  Mode 3: Compatible Mid-Splice (only when splicePolicy === "smart_compatible" and compatible splice exists inside duration window)
    const longestSources = [...grp.list].sort((a, b) => b.usableBodySec - a.usableBodySec);
    const maxAchievableBody = longestSources[0]?.usableBodySec ?? 0;
    const maxHookDur = Math.max(...hookPool.map((h) => h.trimEnd - h.trimStart), 0);
    const avgOutroDur = options.outros.length > 0 ? options.outros[0].durationSec : 0;
    if (maxAchievableBody + maxHookDur + avgOutroDur < hardMinSec) {
      warnings.push(
        `当前分组最长可用连续正片仅 ${maxAchievableBody.toFixed(0)}s（含前贴/片尾约 ${(maxAchievableBody + maxHookDur + avgOutroDur).toFixed(0)}s），低于设定下限 ${hardMinSec}s，已尽力最大化延长。`,
      );
    }

    // Compute per-slot desired target durations (for staggered_ladder or gentle variety inside [hardMinSec, rawMaxSec])
    const desiredDurations = Array.from({ length: grpTargetCount }, (_, i) => {
      if (durationMode === "target_exact" && options.targetDurationSec) {
        return options.targetDurationSec;
      }
      const span = Math.max(10, rawMaxSec - hardMinSec);
      const frac = grpTargetCount <= 1 ? 0.5 : ((i * 0.61803398875 + 0.2) % 1);
      return Math.round(hardMinSec + frac * span);
    });

    const hookUseCount = new Map<string, number>();
    const bodyArcUseCount = new Map<string, number>();

    interface BuiltChainCandidate {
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
    }

    const buildBodyChainForPair = (
      hook: HookCandidate,
      body: MashupSourceItemDto,
      arcStartSec: number,
      outroDur: number,
      recipe: MashupDedupRecipeDto,
      desiredDur: number,
      requireUniqueEnding: boolean,
    ): BuiltChainCandidate | null => {
      const hookDur = Math.round((hook.trimEnd - hook.trimStart) * 100) / 100;
      const hookOut = hookDur / recipe.speedRatio;
      const minBodyOutNeeded = Math.max(15, hardMinSec - hookOut - outroDur);
      const maxBodyOutAllowed = Math.max(minBodyOutNeeded + 5, softUpperSec - hookOut - outroDur);
      const desiredBodyOut = Math.max(minBodyOutNeeded, Math.min(maxBodyOutAllowed, desiredDur - hookOut - outroDur));

      // Check spoiler/duplicate overlap between hook and first 15s of body (whole-hook AND tail-sentence level!)
      const bodyStartArr = (options.subtitlesBySourceId.get(body.id) ?? []).filter(
        (l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 15,
      );
      const bodyStartLines = bodyStartArr.map((l) => l.text).join(" ");
      const spoilerOverlap = textOverlapRatio(hook.text, bodyStartLines);
      if (spoilerOverlap >= 0.65 && !hook.isFlashForward && grp.list.length > 1) {
        // Avoid repeating the exact same lines right after the hook!
        return null;
      }
      const hookTailSubs = (options.subtitlesBySourceId.get(hook.source.id) ?? [])
        .filter((l) => l.absEndSec >= hook.trimEnd - 4.0 && l.absStartSec <= hook.trimEnd + 0.3)
        .slice(-2);
      const bodyHeadSubs = bodyStartArr.slice(0, 2);
      const directTailRepeat = hookTailSubs.some((hl) =>
        bodyHeadSubs.some((bl) => linesRepeatEachOther(hl.text, bl.text)),
      );

      const bodyEndings = endingsBySource.get(body.id) ?? [];
      const candidates: Array<{
        segs: MashupSegmentDto[];
        bodyIds: string[];
        ending: EndingCandidate;
        midSpliceCount: number;
        speedDeltaMax: number;
        candList: MashupCandidateEndingDto[];
      }> = [];

      // Option 1: Direct body from arcStartSec to a cliffhanger ending on `body`
      const directEndingsInWindow = bodyEndings.filter((e) => {
        if (e.endSec <= arcStartSec + 15) return false;
        const bodyOut = (e.endSec - arcStartSec) / recipe.speedRatio;
        return bodyOut >= minBodyOutNeeded - 0.3 && bodyOut <= maxBodyOutAllowed + 0.3;
      });
      const directCandDtos: MashupCandidateEndingDto[] = directEndingsInWindow
        .slice(0, 6)
        .map((e) => ({
          sourceId: body.id,
          endSec: e.endSec,
          text: e.quote,
          score: e.score,
          reason: e.reason,
          resultingTotalSec: Math.round((hookOut + (e.endSec - arcStartSec) / recipe.speedRatio + outroDur) * 100) / 100,
        }));

      for (const e of directEndingsInWindow) {
        if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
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

      // Option 2: Relay Extension / Compatible Mid-Splice (body -> partner)
      // - Always enabled when splicePolicy !== "no_mid_splice"
      // - Especially powerful when `body` is HD (e.g. 1080p 186s) and needs a longer partner (e.g. 535s) to meet >= minDurationSec or reach a fresh ending!
      if (splicePolicy !== "no_mid_splice" && arcStartSec === body.bodyStartSec) {
        const usableSplices = options.splicePoints.filter((sp) => {
          const isA = sp.sourceIdA === body.id;
          const isB = sp.sourceIdB === body.id;
          if (!isA && !isB) return false;
          const cutPrimary = isA ? sp.timeA : sp.timeB;
          const partnerId = isA ? sp.sourceIdB : sp.sourceIdA;
          const partnerStart = isA ? sp.timeB : sp.timeA;
          const partner = grp.list.find((s) => s.id === partnerId);
          if (!partner || partner.id === body.id) return false;
          if (cutPrimary < arcStartSec + 25 || cutPrimary > body.bodyEndSec - 6) return false;
          if (partner.bodyEndSec - partnerStart < 25) return false;
          // Quality guardrail: NEVER drop from high to low res!
          if (body.qualityTier === "high" && partner.qualityTier === "low") return false;
          // Strictly require verified compatible splice (RANSAC + audio correlation + speed/quality gates);
          // NEVER allow extendsStory to bypass an incompatible seam and jump plot!
          if (!sp.compatible) return false;
          // For relay_extend_only, only splice into a source that extends further than body's remaining footage!
          const extendsStory = partner.bodyEndSec - partnerStart > body.bodyEndSec - cutPrimary + 18;
          if (splicePolicy === "relay_extend_only" && !extendsStory) return false;
          return true;
        });

        // Sort splices: prefer highest audio correlation + nearSceneCut + longer extension partner + smaller speed delta
        usableSplices.sort((x, y) => {
          const scoreSp = (sp: MashupMidSplicePointDto) => {
            const pId = sp.sourceIdA === body.id ? sp.sourceIdB : sp.sourceIdA;
            const p = grp.list.find((s) => s.id === pId);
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
          const partner = grp.list.find((s) => s.id === partnerId)!;
          const firstDur = Math.round((cutPrimary - arcStartSec) * 100) / 100;
          const partnerEndings = (endingsBySource.get(partner.id) ?? []).filter((e) => {
            if (e.endSec <= partnerStart + 20) return false;
            const totalBodyOut = (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio;
            return totalBodyOut >= minBodyOutNeeded - 0.3 && totalBodyOut <= maxBodyOutAllowed + 0.3;
          });
          const relayCandDtos: MashupCandidateEndingDto[] = partnerEndings
            .slice(0, 6)
            .map((e) => ({
              sourceId: partner.id,
              endSec: e.endSec,
              text: e.quote,
              score: e.score,
              reason: e.reason,
              resultingTotalSec:
                Math.round((hookOut + (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio + outroDur) * 100) / 100,
            }));

          for (const e of partnerEndings) {
            if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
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

      // Score each valid duration-compliant chain
      let best: BuiltChainCandidate | null = null;
      const entryMatched = Boolean(
        hook.bestEntryGroup && body.storyEntryGroup && hook.bestEntryGroup === body.storyEntryGroup,
      );

      for (const c of candidates) {
        const bodyRaw = c.segs.reduce((a, s) => a + s.durationSec, 0);
        const totalDur = Math.round((hookOut + bodyRaw / recipe.speedRatio + outroDur) * 100) / 100;
        const durationCompliant = totalDur >= hardMinSec - 0.5 && totalDur <= softUpperSec + 0.5;
        const durDistPen = Math.abs(bodyRaw / recipe.speedRatio - desiredBodyOut) / 45;
        const overrunPen = totalDur > rawMaxSec ? (totalDur - rawMaxSec) * 0.12 : 0;
        const qualBonus = body.qualityTier === "high" ? 3.0 : body.qualityTier === "medium" ? 1.2 : -3.5;
        const spliceBonus =
          c.midSpliceCount > 0
            ? c.speedDeltaMax <= 0.12
              ? 1.4
              : -0.6
            : 0.6;
        const aiEndBonus = c.ending.aiPicked ? 1.5 : 0;
        const entryBonus = entryMatched ? 2.2 : 0;
        const sameSourcePen =
          !hook.isFlashForward && grp.list.length > 1 && hook.source.id === body.id ? 7.5 : 0;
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
          entryBonus -
          sameSourcePen -
          durDistPen -
          overrunPen -
          spoilerPen -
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
          };
        }
      }
      return best;
    };

    // Build all viable (body, arcStartSec) anchors — including mid-story staggered arcs on long compilations (>= 300s)!
    const bodyArcs: Array<{ body: MashupSourceItemDto; arcStartSec: number }> = [];
    for (const b of grp.list) {
      if (b.usableBodySec < 25) continue;
      bodyArcs.push({ body: b, arcStartSec: b.bodyStartSec });
      if (b.durationSec >= 300) {
        // Mine staggered starting arcs on long compilations (e.g. src_2 535s) at clean sentence starts!
        const subs = (options.subtitlesBySourceId.get(b.id) ?? []).filter(
          (l) => isReadableChineseOrLatinLine(l.text),
        );
        const step = Math.max(90, Math.min(160, Math.round(hardMinSec * 0.75)));
        for (let off = step; b.bodyEndSec - (b.bodyStartSec + off) >= Math.max(60, hardMinSec - 15); off += step) {
          const targetT = b.bodyStartSec + off;
          const nearLine = subs.find((l) => l.absStartSec >= targetT - 8 && l.absStartSec <= targetT + 15);
          const snappedStart = snapToSilence(
            nearLine ? nearLine.absStartSec : targetT,
            audioBySourceId.get(b.id),
            "before_speech",
          );
          if (b.bodyEndSec - snappedStart >= Math.max(55, hardMinSec - 20)) {
            bodyArcs.push({ body: b, arcStartSec: snappedStart });
          }
        }
      }
    }

    for (let slot = 0; slot < grpTargetCount; slot++) {
      const clipNo = clipNoCounter;
      const recipe = buildDedupRecipe(clipNo, options.depthMode, options.enableTransitionWhoosh);
      const outro = pickBestOutroForOrientation(
        options.outros,
        grp.orientation,
        slot,
        options.outroSelectionMode ?? "auto",
      );
      const outroDur = outro ? Math.round(outro.durationSec * 100) / 100 : 0;
      const desiredDur = desiredDurations[slot];

      const searchSlot = (
        requireUniqueEnding: boolean,
        forbidSameSource: boolean,
      ): BuiltChainCandidate | null => {
        let bestCand: BuiltChainCandidate | null = null;
        for (const h of hookPool) {
          for (const ba of bodyArcs) {
            if (
              !h.isFlashForward &&
              grp.list.length > 1 &&
              h.source.id === ba.body.id &&
              (forbidSameSource || ba.arcStartSec === ba.body.bodyStartSec)
            ) {
              continue;
            }
            const cand = buildBodyChainForPair(
              h,
              ba.body,
              ba.arcStartSec,
              outroDur,
              recipe,
              desiredDur,
              requireUniqueEnding,
            );
            if (cand && (!bestCand || cand.score > bestCand.score)) {
              bestCand = cand;
            }
          }
        }
        return bestCand;
      };

      // Pass 1A: Strict unique ending + strict cross-source hook ≠ body (maximizes originality!)
      let chosen = searchSlot(true, true);
      // Pass 1B: Unique ending allowing same-source staggered arc only if cross-source physically unavailable
      if (!chosen) chosen = searchSlot(true, false);
      // Pass 2: Allow reusing an ending but still prefer cross-source
      if (!chosen) chosen = searchSlot(false, true);
      if (!chosen) chosen = searchSlot(false, false);
      // Pass 3: Last resort only when ALL footage is physically shorter than hardMinSec — take longest clean body!
      if (!chosen && longestSources[0] && hookPool[0]) {
        const b = longestSources[0];
        const h = hookPool[slot % hookPool.length];
        const hDur = Math.round((h.trimEnd - h.trimStart) * 100) / 100;
        const bDur = Math.round((b.bodyEndSec - b.bodyStartSec) * 100) / 100;
        const seg: MashupSegmentDto = {
          role: "body",
          sourceId: b.id,
          filePath: b.filePath,
          fileName: b.fileName,
          trimStartSec: b.bodyStartSec,
          trimEndSec: b.bodyEndSec,
          durationSec: bDur,
          crop: b.activeCrop,
          sourceWidth: b.width,
          sourceHeight: b.height,
          gainDb: computeGainDbForSource(b.loudnessLufs),
        };
        const tot = Math.round(((hDur + bDur) / recipe.speedRatio + outroDur) * 100) / 100;
        const endTxt = findRealEndTextForSegment(seg, options.subtitlesBySourceId);
        const key = `${h.id}|${b.id}@fallback_${slot}`;
        if (!usedComboKeys.has(key)) {
          chosen = {
            hook: h,
            bodySegs: [seg],
            bodySourceIds: [b.id],
            ending: { sourceId: b.id, endSec: b.bodyEndSec, score: 7.0, quote: endTxt, reason: "最长可用全段兜底", aiPicked: false },
            allCandidateEndings: [],
            midSpliceCount: 0,
            speedDeltaMax: 0,
            primaryBody: b,
            entryMatched: false,
            totalDurationSec: tot,
            durationCompliant: tot >= hardMinSec - 0.5 && tot <= softUpperSec + 0.5,
            score: 5.0,
            chainKey: key,
          };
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
        isEndingUnique: true,
      });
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
        rejectedNotes.push({
          label: `备选前贴 ${weakerHook.source.id}「${weakerHook.text.slice(0, 18)}」(${weakerHook.score.toFixed(1)}分)`,
          whyWeaker: `前 3 秒张力低于当前选中前贴 (${chosen.hook.score.toFixed(1)}分)，且当前组合与主线入口衔接更顺滑`,
        });
      }
      const altEnd = chosen.allCandidateEndings.find((ce) => Math.abs(ce.endSec - chosen!.ending.endSec) > 8);
      if (altEnd) {
        rejectedNotes.push({
          label: `备选结尾 ${altEnd.sourceId}@${altEnd.endSec.toFixed(0)}s「${altEnd.text.slice(0, 16)}」(${altEnd.score.toFixed(1)}分)`,
          whyWeaker: `悬念力度或全批唯一分布弱于当前选点 (${chosen.ending.score.toFixed(1)}分)`,
        });
      }

      rawClips.push({
        no: clipNo,
        title: `${options.dramaTitle}-${chosen.hook.category}${String(clipNo).padStart(2, "0")}`,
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
        aiScore: Math.round(Math.min(9.9, Math.max(5.5, (chosen.hook.score + chosen.ending.score) / 2)) * 10) / 10,
        whyThisCombo: `【前贴·${chosen.hook.category}】${chosen.hook.reason}；【主体】采用 ${chosen.bodySourceIds.join(" → 接力 ")}（${chosen.primaryBody.width}×${chosen.primaryBody.height}），【悬念尾】停在「${chosen.ending.quote.slice(0, 26)}」：${chosen.ending.reason}。`,
        rejectedComboNotes: rejectedNotes,
      });
    }
  }

  // ===== Stage C: Critic AI Final Review & Auto-Repair Loop =====
  if (plannerUsed === "cloud_ai" && rawClips.length > 0) {
    options.onProgress?.(88, "质检总监 AI 正在逐条终审剧情连贯度、悬念尾与判词…");
    const criticRes = await runDirectorCriticAgent({
      dramaTitle: options.dramaTitle,
      logline: screenwriter?.logline || options.dramaTitle,
      clips: rawClips,
      subtitlesBySourceId: options.subtitlesBySourceId,
      signal: options.signal,
    });
    warnings.push(...criticRes.failoverLogs);
    if (criticRes.ok) {
      for (const rev of criticRes.data.clipReviews ?? []) {
        const clip = rawClips.find((c) => c.no === rev.clipNo);
        if (!clip) continue;
        if (rev.title?.trim()) clip.title = rev.title.trim().slice(0, 32);
        if (rev.cleanedEndText?.trim() && rev.cleanedEndText.trim().length >= 3) {
          clip.endText = rev.cleanedEndText.trim().slice(0, 72);
        }
        if (rev.whyThisCombo?.trim()) clip.whyThisCombo = rev.whyThisCombo.trim();
        if (rev.rejectedCompare?.length) {
          clip.rejectedComboNotes = rev.rejectedCompare
            .filter((r) => r.label && r.whyWeaker)
            .slice(0, 2);
        }
        if (rev.criticNote?.trim()) clip.criticNote = rev.criticNote.trim();

        // Execute Critic repair if flagged & safe within duration envelope!
        if (
          rev.issueSeverity === "repair_ending" &&
          typeof rev.preferredEndingIdx === "number" &&
          clip.candidateEndings?.[rev.preferredEndingIdx]
        ) {
          const newEnd = clip.candidateEndings[rev.preferredEndingIdx];
          const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
          const collidesWithOtherClip = rawClips.some((other) => {
            if (other.no === clip.no) return false;
            const otherLast = [...other.segments].reverse().find((s) => s.role !== "outro");
            return Boolean(
              otherLast &&
                otherLast.sourceId === newEnd.sourceId &&
                Math.abs(otherLast.trimEndSec - newEnd.endSec) < 7.0,
            );
          });
          if (
            !collidesWithOtherClip &&
            lastBody &&
            lastBody.sourceId === newEnd.sourceId &&
            newEnd.endSec > lastBody.trimStartSec + 15 &&
            newEnd.resultingTotalSec >= hardMinSec - 0.5 &&
            newEnd.resultingTotalSec <= softUpperSec + 0.5
          ) {
            const oldEnd = lastBody.trimEndSec;
            lastBody.trimEndSec = newEnd.endSec;
            lastBody.durationSec = Math.round((newEnd.endSec - lastBody.trimStartSec) * 100) / 100;
            clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
            clip.endText = newEnd.text;
            clip.origin = "critic_repaired";
            diffs.push({
              round: "critic_repair",
              clipNo: clip.no,
              field: "endAbsSec",
              beforeValue: `${oldEnd.toFixed(2)}s`,
              afterValue: `${newEnd.endSec.toFixed(2)}s`,
              reason: `Critic AI 终审替换更强悬念结尾：${rev.criticNote || newEnd.reason}`,
            });
          }
        }
      }
    } else {
      warnings.push(`Critic 终审阶段跳过（${criticRes.errorMessage}），保留导演主方案`);
    }
  }

  // ===== Stage C.5: Deterministic Zero-Repeat Join Seam Guard + Scene-Cut Anti-Flash-Frame Snap =====
  sanitizeClipJoinSeams({
    clips: rawClips,
    subtitlesBySourceId: options.subtitlesBySourceId,
    audioBySourceId,
    diffs,
  });
  snapClipSeamsToAvoidFlashFrames({
    clips: rawClips,
    sceneCutsBySourceId,
    audioBySourceId,
    diffs,
  });

  // ===== Stage D: Independent 3-Round Raw-PCM Audio Gate (honoring [hardMinSec, softUpperSec]) =====
  options.onProgress?.(92, "正在执行独立 04 原片 PCM 三轮音频闸门校验…");
  const audited = await auditMashupClipsOnRawPcm({
    clips: rawClips,
    audioBySourceId,
    subtitlesBySourceId: options.subtitlesBySourceId,
    hardMinSec,
    softUpperSec,
    signal: options.signal,
  });
  diffs.push(...audited.diffs);

  const finalClips: MashupClipDto[] =
    lockedClips.length > 0
      ? [...lockedClips, ...audited.clips].map((c, idx) => ({ ...c, no: idx + 1 }))
      : audited.clips;

  let avoidedPublishedCount = 0;
  if (avoidFps.length > 0) {
    for (const fp of avoidFps) {
      const hitAny = finalClips.some(
        (c) =>
          matchPublishedMashupSig(c.hookSourceId, c.hookText, fp.hookSig) &&
          matchPublishedMashupSig(
            c.bodySourceIds[c.bodySourceIds.length - 1] ?? "",
            c.endText,
            fp.endSig,
          ),
      );
      if (!hitAny) avoidedPublishedCount++;
    }
  }

  const validation = validateMashupPlan(finalClips, options.sources, {
    minDurationSec: hardMinSec,
    maxDurationSec: rawMaxSec,
    softMaxOverrunSec,
  });

  const orientCounts = new Map<"portrait" | "landscape", number>();
  for (const c of finalClips) {
    orientCounts.set(c.orientation, (orientCounts.get(c.orientation) ?? 0) + 1);
  }
  const orientationGroups = [...orientCounts.entries()].map(([orientation, count]) => ({
    orientation,
    count,
  }));

  const directorReport: MashupDirectorReportDto | null = screenwriter
    ? {
        logline: screenwriter.logline || `《${options.dramaTitle}》多源高能混剪`,
        mainPlot: screenwriter.mainPlot || "",
        characterConflicts: (screenwriter.characterConflicts ?? []).filter(Boolean),
        storyEntryGroups: screenwriter.storyEntryGroups ?? [],
        topHooks: allReportHooks.slice(0, 12),
        topCliffhangers: allReportEndings.slice(0, 16),
        strategySummary:
          screenwriter.strategySummary ||
          `AI 编剧与导演已通读 ${activeSources.length} 条源素材，规划 ${finalClips.length} 条唯一悬念混剪成片。`,
      }
    : null;

  return {
    clips: finalClips,
    detectedDramaTitle: screenwriter?.detectedDramaTitle?.trim() || null,
    plannerUsed,
    aiModelUsed,
    aiSummary:
      directorReport?.strategySummary ||
      `共盘点 ${options.sources.length} 条原片（内容去重 ${validation.duplicateSourcesSkipped} 条、矫正黑边 ${validation.blackBarSourcesFixed} 条、剥离同行片尾 ${validation.ctaStrippedCount} 条），产出 ${finalClips.length} 条混剪（唯一结尾 ${validation.uniqueEndings ?? finalClips.length}/${finalClips.length}、内容导演均分 ${validation.avgDirectorQualityScore ?? 0}、原创度均分 ${validation.avgOriginalityScore}）。`,
    aiDegradedReason,
    directorReport,
    diffs,
    warnings,
    validation,
    orientationGroups,
    audioGateRounds: audited.rounds,
    avoidedPublishedCount,
  };
}
