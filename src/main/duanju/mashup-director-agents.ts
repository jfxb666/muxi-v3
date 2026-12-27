import type {
  CutMutationDiffDto,
  EpisodeItemDto,
  MashupAiQualityMode,
  MashupClipDto,
  MashupMidSplicePointDto,
  MashupSourceItemDto,
} from "../../shared/duanju-ipc";
import type { EpisodeAudioIndex } from "./audio-envelope";
import { aiChatCompletionWithFallback, extractFirstJsonObject } from "./ai-gateway";
import { resolveAiRouteCandidates } from "./ai-provider-registry";
import { buildHookGenePromptGuidance } from "./analytics-flywheel";
import { classifySourceOpeningHook } from "./mashup-candidate-pools";
import {
  buildEndingHookForClip,
  isFlashForwardHookSeg,
} from "./mashup-chain-solver";
import { computeWallClockDurationSec } from "./mashup-policy";
import type { SubtitleLine } from "./subtitle-extractor";
import { buildCutPointVerifyGrids } from "./vision-storyboard";

/**
 * 混剪 AI 导演代理深模块（MashupDirectorAgents）：
 * 封装首席编剧 AI（Screenwriter）与终审质检总监 AI（Critic）的结构化调用、
 * 动态字幕预算、JSON Schema 约束、紧凑重试与安全批注回写。
 */

export type AiStepOutcome<T> =
  | { ok: true; data: T; modelUsed: string; failoverLogs: string[] }
  | { ok: false; errorMessage: string; failoverLogs: string[] };

export interface ScreenwriterAiJson {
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
    bestEntryGroup?: string;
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

export interface CriticAiJson {
  clipReviews?: Array<{
    clipNo: number;
    title?: string;
    cleanedEndText?: string;
    whyThisCombo?: string;
    rejectedCompare?: Array<{ label: string; whyWeaker: string }>;
    issueSeverity?: "none" | "minor" | "repair_ending" | "drop_mid_splice";
    preferredEndingIdx?: number;
    criticNote?: string;
    hookBodyCoherence?: "strong" | "acceptable" | "weak";
    hookBodyBridgeNote?: string;
  }>;
}

export function snapToSilence(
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

/**
 * Snap a hook boundary to a silence gap without cutting into the last spoken line.
 * - If sec falls inside an active speech run:
 *   - If closer to end, snap to absEndSec + 0.10 (capped before next line start)
 *   - If closer to start (<= 0.25s), snap to absStartSec - 0.04
 * - Without audioEp, returns rounded sec as-is (backward compat).
 */
export function snapBoundaryToSilenceGap(
  sec: number,
  audioEp: EpisodeAudioIndex | undefined,
): number {
  if (!audioEp || audioEp.runs.length === 0) return Math.round(sec * 100) / 100;
  const activeRun = audioEp.runs.find(
    (r) => r.absStartSec <= sec + 0.05 && sec <= r.absEndSec + 0.05,
  );
  if (!activeRun) return Math.round(sec * 100) / 100;

  const distToEnd = activeRun.absEndSec - sec;
  const distToStart = sec - activeRun.absStartSec;

  if (distToStart <= 0.25) {
    return Math.round(Math.max(0, activeRun.absStartSec - 0.04) * 100) / 100;
  }

  // Closer to end: snap to end + 0.10, but don't cross into next line
  const nextRun = audioEp.runs.find((r) => r.absStartSec > activeRun.absEndSec + 0.02);
  let target = activeRun.absEndSec + 0.10;
  if (nextRun) {
    target = Math.min(target, nextRun.absStartSec - 0.04);
  }
  return Math.round(target * 100) / 100;
}

export function isReadableChineseOrLatinLine(text: string): boolean {
  const t = text.trim();
  if (t.length < 4) return false;
  if (/[氵钅亻艹宀灬丿丨丶彐丆厂]/.test(t)) return false;
  const alnum = (t.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
  return alnum >= 4 && alnum / t.length >= 0.55;
}

export function formatSourceTranscriptForAi(
  src: MashupSourceItemDto,
  lines: SubtitleLine[],
  maxLinesPerSource: number,
): string {
  const header = `=== ${src.id} | ${src.fileName.slice(0, 46)} | ${src.width}x${src.height} (${src.qualityTier}/${src.qualityScore}) | dur=${src.durationSec.toFixed(1)}s | speed≈${(src.relativeSpeedRatio ?? 1).toFixed(2)}x | 本地初筛前贴参考=0..${src.hookEndSec}s(仅作参考，请以剧情独立核验，切勿将正常正片开场误当独立前贴) | 尾卡=${src.ctaDetected ? `${src.ctaTrimStartSec}s` : "无"} ===`;
  if (lines.length === 0) return `${header}\n(无识别台词)`;

  // I13: 先生成完整 picked 数组（带原始下标 origIdx），midBudget clamp 到 mid.length 且去重
  let picked: Array<{ line: SubtitleLine; origIdx: number }>;
  if (lines.length > maxLinesPerSource) {
    const headN = Math.min(28, lines.length);
    const tailN = Math.min(12, Math.max(0, lines.length - headN));
    const head = lines.slice(0, headN).map((line, i) => ({ line, origIdx: i }));
    const tail = lines.slice(lines.length - tailN).map((line, i) => ({ line, origIdx: lines.length - tailN + i }));
    const midStart = headN;
    const midEnd = lines.length - tailN;
    const mid = lines.slice(midStart, midEnd);
    const midBudget = Math.min(mid.length, Math.max(0, maxLinesPerSource - headN - tailN));
    const sampledMid: Array<{ line: SubtitleLine; origIdx: number }> = [];
    const seenIdx = new Set<number>();
    if (midBudget > 0 && mid.length > 0) {
      const step = mid.length / midBudget;
      for (let i = 0; i < midBudget; i++) {
        const idx = Math.min(mid.length - 1, Math.floor(i * step));
        if (seenIdx.has(idx)) continue;
        seenIdx.add(idx);
        sampledMid.push({ line: mid[idx], origIdx: midStart + idx });
      }
    }
    picked = [...head, ...sampledMid, ...tail];
  } else {
    picked = lines.map((line, i) => ({ line, origIdx: i }));
  }

  // I13: 遍历相邻 picked[i]/picked[i+1]，只要 origIdx 差 > 1 就精准插入省略标记
  const bodyParts: string[] = [];
  for (let i = 0; i < picked.length; i++) {
    const { line } = picked[i];
    bodyParts.push(
      `${line.absStartSec.toFixed(1)}-${line.absEndSec.toFixed(1)}s: ${line.text.replace(/\s+/g, " ").trim().slice(0, 72)}`,
    );
    const next = picked[i + 1];
    if (next) {
      const gap = next.origIdx - picked[i].origIdx;
      if (gap > 1) {
        const skipCount = gap - 1;
        const gapSec = next.line.absStartSec - line.absEndSec;
        bodyParts.push(`[... 省略 ${skipCount} 句，间隔 ${gapSec.toFixed(1)}s ...]`);
      }
    }
  }
  return `${header}\n${bodyParts.join("\n")}`;
}

export async function runScreenwriterAgent(options: {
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
      `请精读以下原片台词时间轴（长片已标注省略区间），完成 5 项专业导演拆解：`,
      `1. 【剧情与多入口图谱】：总结全剧核心剧情（logline + mainPlot + characterConflicts），并归类这些原片分别从哪几个正片入口切入（例如”旁白开场组” vs “律师电话/冲突直入组”）。`,
      `2. 【精准划定完整前贴边界（最关键！）】：仔细看每条源前 0–25 秒！严格区分三种情况：(A) 真独立前贴=开头 5–12 秒独立抓人钩子，说完后才切入共享正片主线，标 hasDistinctHook: true；(B) 正常正片开场=开头就是正片内容，只是恰好其他源剪掉了这段，标 hasDistinctHook: false；(C) 剧内倒叙=从原片中后段摘取的高冲突片段。对 (A) 给出完整不腰斩的 hookStartSec 和 hookEndSec（精确到 0.1s）、hookCategory、1–10 钩子分、原句 quote、具体台词/冲突依据（严禁空话），以及最适合衔接的正片入口组（bestEntryGroup）。**每一个片头前贴（hasDistinctHook: true 的 sourceHooks）都必须给出 bestEntryGroup，并写清「衔接依据」（reason 中必须指出前贴尾句与哪个源的正片首句/入口组逻辑咬合：如「前贴尾句『遗嘱谁签的字』→ 正片首句『律师把遗嘱摔在桌上』直接接住」；没有衔接依据的前贴视为不合格）。**`,
      `3. 【挖掘 4–10 个剧内高能倒叙前贴（flashForwardHooks）】：从长合集与各源中后段（≥35s 之后）挑选 5–11 秒冲突最炸裂、情绪反转最强、且不剧透结局的片段作倒叙前贴（必须是完整语义对话，绝不选法律条文或无意义碎句！）。每条 reason 必须写清具体台词和冲突依据，并给出最佳衔接正片入口组 bestEntryGroup。`,
      `4. 【挑出至少 ${Math.max(16, options.clipCount * 2)} 个高质量悬念断崖结尾（cliffhangerEndings，硬要求每条可用源至少给 2–4 个！）】：覆盖所有可用源（**特别要深度挖掘最长的合集源中后段的多个不同反转高潮点**），每个结尾必须在强冲突/反转/揭秘/金句处戛然而止，标出精确 endSec（句尾时间码）、1–10 悬念分、真实末句 quote、为什么停在这里最勾人点左下角看全集。**优先挖掘四类强悬念断崖：① 质问悬念（反问/质问收口，如「你凭什么替我签这份协议？」）；② 反转摊牌（打脸/认亲/翻盘/亮底牌前夕）；③ 真相揭密（秘密/原来/竟然/真相/居然）；④ 危机威胁（倒计时/威胁/住手/出事/报警/下跪）。严禁把「好的/行吧/知道了/没事/走吧/嗯/谢谢」这类日常寒暄平淡句当结尾！** 确保不同结尾彼此间隔 ≥15 秒、覆盖短/中/长不同进度！`,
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

  const maxLinesPerSrc = Math.max(45, Math.min(130, Math.floor(720 / Math.max(1, options.sources.length))));
  const promptText = buildScreenwriterPrompt(maxLinesPerSrc, false);

  const screenwriterSchema = {
    name: "mashup_screenwriter_plan",
    schema: {
      type: "object",
      properties: {
        detectedDramaTitle: { type: "string" },
        logline: { type: "string" },
        mainPlot: { type: "string" },
        characterConflicts: { type: "array", items: { type: "string" } },
        storyEntryGroups: { type: "array", items: { type: "object" } },
        sourceHooks: { type: "array", items: { type: "object" } },
        flashForwardHooks: { type: "array", items: { type: "object" } },
        cliffhangerEndings: { type: "array", items: { type: "object" } },
        ctaStrips: { type: "array", items: { type: "object" } },
        strategySummary: { type: "string" },
      },
    },
  };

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
      jsonSchema: screenwriterSchema,
      telemetry: { workflowKind: "mashup", taskKind: "screenwriter" },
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

export function applyScreenwriterAnnotationsToSources(options: {
  screenwriter: ScreenwriterAiJson;
  activeSources: MashupSourceItemDto[];
  audioBySourceId: Map<string, EpisodeAudioIndex>;
  diffs: CutMutationDiffDto[];
  /** I6: 字幕索引（用于 AI hasDistinctHook 证据校验，可选） */
  subtitlesBySourceId?: Map<string, SubtitleLine[]>;
}): void {
  const { screenwriter, activeSources, audioBySourceId, diffs, subtitlesBySourceId } = options;

  for (const grp of screenwriter.storyEntryGroups ?? []) {
    for (const sid of grp.sourceIds ?? []) {
      const src = activeSources.find((s) => s.id === sid);
      if (src) src.storyEntryGroup = grp.label;
    }
  }
  for (const sh of screenwriter.sourceHooks ?? []) {
    const src = activeSources.find((s) => s.id === sh.sourceId);
    if (!src) continue;
    if (
      sh.hasDistinctHook &&
      Number.isFinite(sh.hookEndSec) &&
      sh.hookEndSec >= 1.8 &&
      sh.hookEndSec <= Math.min(35, src.durationSec * 0.45)
    ) {
      const snapped = snapBoundaryToSilenceGap(sh.hookEndSec, audioBySourceId.get(src.id));
      const srcSubs = subtitlesBySourceId?.get(src.id) ?? [];
      const preText = srcSubs.filter((l) => l.absEndSec <= snapped).map((l) => l.text).join(" ");
      const verdict = srcSubs.length > 0 ? classifySourceOpeningHook({
        preText,
        sceneCutTimes: src.sceneCutTimes ?? [],
        boundarySec: snapped,
      }) : null;
      const hasStructuralCut = (src.sceneCutTimes ?? []).some((cut) => Math.abs(cut - snapped) <= 1.4);
      const locallyVerified = src.hasDistinctHook || Boolean(verdict?.isDistinctHook) ||
        (srcSubs.length === 0 && hasStructuralCut);
      if (!locallyVerified) {
        src.hasDistinctHook = false;
        src.hookEndSec = 0;
        src.bodyStartSec = 0;
        src.usableBodySec = Math.round(Math.max(0, src.bodyEndSec) * 100) / 100;
        src.hookDetectionNote = `AI 建议独立前贴 0–${snapped.toFixed(1)}s 但缺乏本地结构/冲突证据，已保留原片开场兜底（待核验）`;
        continue;
      }
      const evidenceNote = src.hasDistinctHook
        ? "本地跨源序列对齐已证实独立前贴，AI 精修边界"
        : verdict?.isDistinctHook
          ? `本地证据已复核：${verdict.hasStructuralCut ? "边界硬切" : `冲突信号 strongHits=${verdict.strongHits}`}`
          : "无字幕，边界附近镜头硬切已复核";
      const aiConfidence = 0.92;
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
      src.hookConfidence = Math.max(src.hookConfidence, aiConfidence);
      src.hookCategory = sh.hookCategory;
      src.hookReason = sh.reason;
      if (sh.quote?.trim()) src.hookText = sh.quote.trim().slice(0, 120);
      src.hookDetectionNote = `${evidenceNote || `AI 编剧确认独立前贴 0–${snapped.toFixed(1)}s`}（${sh.hookCategory || "爆款前贴"}）：${(sh.reason || sh.quote || "").slice(0, 60)}`;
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
      src.hookDetectionNote = "AI 编剧确认该源无独立前贴，开头即为正常正片";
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
}

export async function runDirectorCriticAgent(options: {
  dramaTitle: string;
  logline: string;
  clips: MashupClipDto[];
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  splicePoints?: MashupMidSplicePointDto[];
  signal?: AbortSignal;
}): Promise<AiStepOutcome<CriticAiJson>> {
  const candidates = resolveAiRouteCandidates("text");
  if (candidates.length === 0) {
    return { ok: false, errorMessage: "无可用 AI 通道", failoverLogs: [] };
  }

  const clipDigests = options.clips
    .map((c) => {
      const bodySeg = c.segments.find((s) => s.role === "body");
      const spliceSeg = c.segments.find((s) => s.role === "body_splice");
      const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro");
      const hookSeg = c.segments.find((s) => s.role === "hook");

      const bodyFirstLines = bodySeg
        ? (options.subtitlesBySourceId.get(bodySeg.sourceId) ?? [])
            .filter((l) => l.absStartSec >= bodySeg.trimStartSec - 0.3 && l.absStartSec <= bodySeg.trimStartSec + 10)
            .slice(0, 2)
            .map((l) => l.text)
            .join(" / ")
        : "";

      const hookTailLines = hookSeg
        ? (options.subtitlesBySourceId.get(hookSeg.sourceId) ?? [])
            .filter((l) => l.absEndSec >= hookSeg.trimEndSec - 4.0 && l.absStartSec <= hookSeg.trimEndSec + 0.3)
            .slice(-2)
            .map((l) => l.text)
            .join(" / ")
        : "";

      const bridge = c.hookToBodyBridge;
      const bridgeStr = bridge
        ? `  前贴→正片衔接: ${bridge.label}(${bridge.relation}) | 前贴末句: "${bridge.hookTailText}" | 正片首句: "${bridge.bodyLeadText}"${typeof bridge.coherenceScore === "number" ? ` | 逻辑咬合: ${bridge.coherenceScore}/100(${bridge.coherenceLevel ?? "未分级"})` : ""}${bridge.logicEvidence ? ` | 咬合依据: ${bridge.logicEvidence.slice(0, 140)}` : ""}${bridge.riskNote ? ` | 风险: ${bridge.riskNote}` : ""}`
        : "";

      // v2.3: ALL relay hops (3-source hop 1; 4-source hop 1 + hop 2) with handover lines + audioCorr
      const relayDigestStr = (c.relayHops ?? [])
        .map(
          (h) =>
            `  接力第${h.hopIndex}棒: ${h.fromSourceId}@${h.cutOutSec.toFixed(1)}s 交棒末句:"${h.outLineText || "无字幕"}" → ${h.toSourceId}@${h.cutInSec.toFixed(1)}s 接棒首句:"${h.inLineText || "无字幕"}"${h.matchedText ? ` | 匹配台词:"${h.matchedText.slice(0, 40)}"` : ""}${typeof h.audioCorr === "number" ? ` | 音轨相关性:${h.audioCorr.toFixed(2)}` : ""} | 连续性:${h.continuityStatus}${h.reason ? `(${h.reason.slice(0, 70)})` : ""}`,
        )
        .join("\n");

      // Legacy fallback context when relayHops is absent (e.g. locked old clips)
      let spliceStr = relayDigestStr;
      if (!spliceStr && bodySeg && spliceSeg) {
        const bodyTailLines = (options.subtitlesBySourceId.get(bodySeg.sourceId) ?? [])
          .filter((l) => l.absEndSec >= bodySeg.trimEndSec - 5.0 && l.absStartSec <= bodySeg.trimEndSec + 0.3)
          .slice(-2)
          .map((l) => l.text)
          .join(" / ");
        const spliceHeadLines = (options.subtitlesBySourceId.get(spliceSeg.sourceId) ?? [])
          .filter((l) => l.absStartSec >= spliceSeg.trimStartSec - 0.3 && l.absStartSec <= spliceSeg.trimStartSec + 8)
          .slice(0, 2)
          .map((l) => l.text)
          .join(" / ");
        // Find the splice point that matches this body→splice transition (with time proximity)
        const sp = (options.splicePoints ?? []).find(
          (p) =>
            (p.sourceIdA === bodySeg.sourceId && p.sourceIdB === spliceSeg.sourceId && Math.abs(p.timeA - bodySeg.trimEndSec) <= 3.0) ||
            (p.sourceIdB === bodySeg.sourceId && p.sourceIdA === spliceSeg.sourceId && Math.abs(p.timeB - bodySeg.trimEndSec) <= 3.0),
        );
        const spInfo = sp
          ? ` | 匹配台词: "${sp.matchedText?.slice(0, 40)}" | 音轨相关性: ${sp.audioCorr?.toFixed(2) ?? "N/A"}`
          : "";
        spliceStr = `  换源接缝: ${bodySeg.sourceId}@${bodySeg.trimEndSec.toFixed(1)}s 切出末句: "${bodyTailLines}" → ${spliceSeg.sourceId}@${spliceSeg.trimStartSec.toFixed(1)}s 切入首句: "${spliceHeadLines}"${spInfo}`;
      }

      const endingHook = c.endingHook;
      const endingHookStr = endingHook
        ? `  结尾钩子(${endingHook.category}/${endingHook.strength}, ${endingHook.score}/10): 倒数第2句:"${endingHook.preLineText ?? "无字幕"}" → 末句:"${endingHook.endLineText}" | 依据: ${endingHook.reason.slice(0, 100)}`
        : "";

      const candEndStr = (c.candidateEndings ?? [])
        .slice(0, 4)
        .map(
          (ce, idx) =>
            `[${idx}] ${ce.sourceId}@${ce.endSec}s(总长${ce.resultingTotalSec.toFixed(0)}s,分${ce.score}):"${ce.text.slice(0, 28)}"`,
        )
        .join(" | ");

      const rejectedStr = (c.rejectedComboNotes ?? [])
        .map((r) => `  淘汰备选: ${r.label} → ${r.whyWeaker}`)
        .join("\n");

      return [
        `#${c.no} | 总长=${c.totalDurationSec.toFixed(1)}s | 结构=${c.segments.map((s) => `${s.role}:${s.sourceId}(${s.trimStartSec.toFixed(1)}-${s.trimEndSec.toFixed(1)}s)`).join(" -> ")}`,
        `  前贴来源类型: ${c.hookOriginLabel ?? c.hookOrigin ?? "未知"} | 区间: ${hookSeg ? `${hookSeg.trimStartSec.toFixed(1)}-${hookSeg.trimEndSec.toFixed(1)}s` : "N/A"}`,
        `  前贴完整台词: "${c.hookText.slice(0, 100)}"`,
        `  前贴末句: "${hookTailLines}"`,
        `  正片起句: "${bodyFirstLines}"`,
        bridgeStr,
        spliceStr,
        endingHookStr,
        `  当前结尾(${lastBody?.sourceId}@${lastBody?.trimEndSec}s): "${c.endText.slice(0, 72)}"`,
        candEndStr ? `  备选悬念尾: ${candEndStr}` : "",
        rejectedStr,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");

  const prompt = [
    `你是抖音短剧混剪「终审质检总监（Critic）」。剧目《${options.dramaTitle}》（${options.logline}）。`,
    `请逐条审阅以下 ${options.clips.length} 条已求解的混剪成片，为每条完成 4 件事：`,
    `1. 起一个有爆款网感的 8–14 字中文成片标题（结合本条独特前贴与结尾冲突，每条绝不雷同）；`,
    `2. 写出客观组合判词 whyThisCombo（50–90字：客观说明前贴特点、前贴与正片起句的真实衔接关系（如有跳跃或弱关联须直说，严禁硬夸因果呼应）、以及当前结尾的悬念强弱）。`,
    `3. 严查质量硬伤：如果某条当前结尾太水/太平淡且备选悬念尾里有更强悬念，设 issueSeverity="repair_ending" 并给 preferredEndingIdx；如果中段换源逻辑割裂则设 issueSeverity="drop_mid_splice"；若当前结尾末句存在明显语音同音错别字，请给 cleanedEndText 纠错（不改动原意）；没毛病则设 "none" 并给一句 25 字内质检评语 criticNote。`,
    `4. 评估前贴→正片衔接质量：设 hookBodyCoherence 为 "strong"(完美衔接) / "acceptable"(可接受) / "weak"(跳跃生硬)，并在 hookBodyBridgeNote 中写具体原因（30字内）；请结合上方给出的「逻辑咬合分 / 咬合依据 / 前贴末句 / 正片首句」以及每一棒接力的交棒末句、接棒首句、音轨相关性如实判断，若系统给出的逻辑咬合分偏低或前贴末句与正片首句明显接不上，必须判 weak，严禁硬夸。`,
    ``,
    `【多段接力与结尾钩子审查】：4 素材成片含「接力第1棒」「接力第2棒」两条换源接缝，请逐棒检查交棒末句与接棒首句是否语义连贯（不连贯可设 issueSeverity="drop_mid_splice"）；结尾钩子给出倒数第2句与末句的悬念类型，若类别为「偏平淡收尾」或 strength="weak" 且备选悬念尾中有更强断崖，设 issueSeverity="repair_ending" 并给 preferredEndingIdx。`,
    ``,
    `【淘汰备选引用规则】：rejectedCompare 只允许引用上方明确列出的「淘汰备选」条目，严禁编造不存在的备选方案。如果上方没有列出淘汰备选，则 rejectedCompare 留空数组。`,
    ``,
    `严格只输出合法 JSON：`,
    `{"clipReviews":[{"clipNo":1,"title":"...","cleanedEndText":"...","whyThisCombo":"...","rejectedCompare":[{"label":"...","whyWeaker":"..."}],"issueSeverity":"none","preferredEndingIdx":0,"criticNote":"...","hookBodyCoherence":"strong","hookBodyBridgeNote":"..."}]}`,
    ``,
    clipDigests,
  ].join("\n");

  try {
    const res = await aiChatCompletionWithFallback({
      candidates,
      messages: [
        {
          role: "system",
          content: "你是严谨的短视频投流质检总监，严禁长篇推理过程，直接输出紧凑合法 JSON，绝不编造不存在的台词。",
        },
        { role: "user", content: prompt },
      ],
      temperature: 0.25,
      maxTokens: 10000,
      responseFormatJson: true,
      jsonSchema: {
        name: "mashup_critic_reviews",
        schema: {
          type: "object",
          properties: {
            clipReviews: { type: "array", items: { type: "object" } },
          },
        },
      },
      telemetry: { workflowKind: "mashup", taskKind: "critic" },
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

export function applyCriticReviewsToClips(options: {
  reviews: NonNullable<CriticAiJson["clipReviews"]>;
  clips: MashupClipDto[];
  sources?: MashupSourceItemDto[];
  subtitlesBySourceId?: Map<string, SubtitleLine[]>;
  hardMinSec: number;
  softUpperSec: number;
  diffs: CutMutationDiffDto[];
}): void {
  const { reviews, clips, sources, subtitlesBySourceId, hardMinSec, softUpperSec, diffs } = options;

  for (const rev of reviews) {
    const clip = clips.find((c) => c.no === rev.clipNo);
    if (!clip) continue;
    if (rev.title?.trim()) clip.title = rev.title.trim().slice(0, 32);
    // I1: cleanedEndText 必须与当前 clip.endText 高相似度（仅允许少量同音/标点纠错），大幅改写/编造则忽略保留原文
    if (rev.cleanedEndText?.trim() && rev.cleanedEndText.trim().length >= 3) {
      const original = (clip.endText ?? "").trim();
      const cleaned = rev.cleanedEndText.trim();
      const normalize = (t: string) => t.toLowerCase().replace(/[^一-鿿a-z0-9]/g, "");
      const no = normalize(original);
      const nc = normalize(cleaned);
      let accept = false;
      if (no.length > 0 && nc.length > 0) {
        const lenRatio = Math.min(no.length, nc.length) / Math.max(no.length, nc.length);
        if (lenRatio >= 0.75) {
          // 字符重叠率（按位置对齐的公共字符数 / 最大长度）
          const charSet = new Set(no.split(""));
          let overlap = 0;
          for (const ch of nc) if (charSet.has(ch)) overlap++;
          const overlapRatio = overlap / Math.max(no.length, nc.length);
          // 允许少量同音/标点纠错：重叠率 ≥0.72 且长度比 ≥0.75
          if (overlapRatio >= 0.72) accept = true;
        }
      }
      if (accept) {
        clip.endText = cleaned.slice(0, 72);
        // Fix Pass A：接受 AI 纠错 cleanedEndText 时立即同步重算 endingHook（避免 endText 与 endingHook.endLineText 脱节）
        clip.endingHook = buildEndingHookForClip(
          clip,
          subtitlesBySourceId ?? new Map(),
        ) ?? clip.endingHook;
      }
    }
    if (rev.whyThisCombo?.trim()) clip.whyThisCombo = rev.whyThisCombo.trim();
    if (rev.rejectedCompare?.length) {
      // I1: rejectedCompare 只保留 label 规范化后命中当前真实 clip.rejectedComboNotes 或 candidateEndings 白名单的条目
      const normalizeLabel = (t: string) => t.toLowerCase().replace(/\s+/g, "").replace(/[「」"''()（）]/g, "");
      const whitelist = new Set<string>();
      for (const r of clip.rejectedComboNotes ?? []) whitelist.add(normalizeLabel(r.label));
      for (const ce of clip.candidateEndings ?? []) {
        whitelist.add(normalizeLabel(`备选结尾 ${ce.sourceId}@${ce.endSec.toFixed(0)}s「${ce.text.slice(0, 16)}」(${ce.score.toFixed(1)}分)`));
        whitelist.add(normalizeLabel(`${ce.sourceId}@${ce.endSec.toFixed(0)}s`));
      }
      const validRejects = rev.rejectedCompare.filter((r) => {
        if (!r.label?.trim() || !r.whyWeaker?.trim()) return false;
        const nl = normalizeLabel(r.label);
        if (whitelist.has(nl)) return true;
        // 允许白名单 label 包含关系（AI 可能省略部分前后缀）
        for (const w of whitelist) {
          if (w.length >= 8 && (nl.includes(w) || w.includes(nl))) return true;
        }
        return false;
      });
      if (validRejects.length > 0) {
        clip.rejectedComboNotes = validRejects.slice(0, 2);
      }
    }
    if (rev.criticNote?.trim()) clip.criticNote = rev.criticNote.trim();

    // Apply hook-body coherence review: append AI note, preserve system facts
    // Fix Pass A：Critic 判 weak 时即使 hookBodyBridgeNote 为空也必须立即降级（无 note 用清晰默认说明）。
    const isCriticWeak = rev.hookBodyCoherence === "weak";
    if (clip.hookToBodyBridge && (rev.hookBodyBridgeNote?.trim() || isCriticWeak)) {
      const aiNote =
        rev.hookBodyBridgeNote?.trim() ||
        "AI 终审判定前贴与正片衔接生硬，主题/因果关联不足（未补充具体说明）";
      const bridge = clip.hookToBodyBridge;
      const isDefaultDetail = bridge.detail === "前贴与正片衔接未检测到异常";
      if (!bridge.detail.includes(aiNote)) {
        bridge.detail = isDefaultDetail ? aiNote : `${bridge.detail}；AI终审：${aiNote}`;
      }
      if (isCriticWeak) {
        // v2.3：Critic 判 weak 时必须同步结构化咬合字段（coherenceLevel/coherenceScore/logicEvidence）与 riskNote
        bridge.coherenceLevel = "weak";
        bridge.coherenceScore = Math.min(bridge.coherenceScore ?? 45, 45);
        // 向 riskNote 追加而非覆盖旧风险
        const weakRiskTag = `AI 终审：${aiNote}`;
        bridge.riskNote = bridge.riskNote?.trim()
          ? bridge.riskNote.includes(weakRiskTag)
            ? bridge.riskNote
            : `${bridge.riskNote}；${weakRiskTag}`
          : weakRiskTag;
        const prevEvidence = bridge.logicEvidence?.trim();
        bridge.logicEvidence =
          prevEvidence && !prevEvidence.includes(aiNote)
            ? `${prevEvidence}；AI 终审判定衔接 weak：${aiNote}`
            : prevEvidence && prevEvidence.includes(aiNote)
              ? prevEvidence
              : `AI 终审判定衔接 weak：${aiNote}`;
        // Deduct narrative coherence and recalculate total/level；同时强制施加桥接风险上限（<=78 且不得 high）
        if (clip.directorQuality) {
          const dq = clip.directorQuality;
          dq.narrativeCoherence = Math.max(4, dq.narrativeCoherence - 4);
          const recomputed =
            dq.hookIntegrity +
            dq.narrativeCoherence +
            dq.cliffhangerTension +
            dq.avSmoothness +
            dq.durationCompliance;
          dq.totalScore = Math.min(78, recomputed);
          dq.level = dq.totalScore >= 82 ? "high" : dq.totalScore >= 64 ? "medium" : "low";
          if (dq.totalScore <= 78) dq.level = dq.totalScore >= 64 ? "medium" : "low";
          const noteText = `AI 终审判定前贴→正片衔接 weak：${aiNote}`;
          if (!dq.notes.includes(noteText)) dq.notes.push(noteText);
        }
      }
    } else if (isCriticWeak) {
      // clip 缺少 bridge 字段时也要建立 weak 结构化桥接（绝不因字段缺失放行 acceptable/strong）
      const aiNote =
        rev.hookBodyBridgeNote?.trim() || "AI 终审判定前贴与正片衔接生硬（未补充具体说明）";
      clip.hookToBodyBridge = {
        relation: "unverified_fallback",
        label: "AI 终审弱衔接",
        hookTailText: clip.hookToBodyBridge?.hookTailText ?? "",
        bodyLeadText: clip.hookToBodyBridge?.bodyLeadText ?? clip.bodyLeadText ?? "",
        detail: aiNote,
        riskNote: `AI 终审：${aiNote}`,
        coherenceScore: 40,
        coherenceLevel: "weak",
        logicEvidence: `AI 终审判定衔接 weak：${aiNote}`,
      };
      if (clip.directorQuality) {
        const dq = clip.directorQuality;
        dq.narrativeCoherence = Math.max(4, dq.narrativeCoherence - 4);
        const recomputed =
          dq.hookIntegrity + dq.narrativeCoherence + dq.cliffhangerTension + dq.avSmoothness + dq.durationCompliance;
        dq.totalScore = Math.min(78, recomputed);
        dq.level = dq.totalScore >= 64 ? "medium" : "low";
        dq.notes.push(`AI 终审判定前贴→正片衔接 weak：${aiNote}`);
      }
    }

    if (
      rev.issueSeverity === "repair_ending" &&
      typeof rev.preferredEndingIdx === "number" &&
      clip.candidateEndings?.[rev.preferredEndingIdx]
    ) {
      const newEnd = clip.candidateEndings[rev.preferredEndingIdx];
      const lastBody = [...clip.segments].reverse().find((s) => s.role !== "outro");
      const collidesWithOtherClip = clips.some((other) => {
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
    } else if (rev.issueSeverity === "drop_mid_splice") {
      // Fix Pass A（Critical）：4 素材成片可能含 2 个 body_splice —— 触发 drop_mid_splice 时必须
      // 一次性移除全部 body_splice 段，再安全延伸 bodySeg（夹在 bodySrc.bodyEndSec 与 softUpperSec 内、避让倒叙重叠）。
      const spliceSegs = clip.segments.filter((s) => s.role === "body_splice");
      const bodySeg = clip.segments.find((s) => s.role === "body");
      if (spliceSegs.length > 0 && bodySeg) {
        const droppedSet = new Set(spliceSegs);
        const speed = clip.dedupRecipe.speedRatio;
        const otherWallSec = clip.segments
          .filter((s) => s !== bodySeg && !droppedSet.has(s))
          .reduce(
            (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / speed),
            0,
          );
        const bodySrc = sources?.find((s) => s.id === bodySeg.sourceId);
        const maxBodyEnd = bodySrc ? bodySrc.bodyEndSec : bodySeg.trimEndSec;
        const maxBySoft = bodySeg.trimStartSec + Math.max(0, (softUpperSec - otherWallSec) * speed);
        const effectiveMaxEnd = Math.min(maxBodyEnd, maxBySoft);
        const hookSeg = clip.segments.find((s) => s.role === "hook");
        const hookIsFlash = isFlashForwardHookSeg(clip, hookSeg, sources ?? []);
        const overlapsFlashHook = (endSec: number): boolean =>
          hookIsFlash &&
          Boolean(hookSeg) &&
          bodySeg.sourceId === hookSeg!.sourceId &&
          bodySeg.trimStartSec < hookSeg!.trimEndSec - 0.5 &&
          endSec > hookSeg!.trimStartSec + 0.5;
        const collidesBodyEnd = (endSec: number) =>
          clips.some((other) => {
            if (other.no === clip.no) return false;
            const otherLast = [...other.segments].reverse().find((s) => s.role !== "outro");
            return Boolean(
              otherLast &&
                otherLast.sourceId === bodySeg.sourceId &&
                Math.abs(otherLast.trimEndSec - endSec) < 7.0,
            );
          });
        const totalForBodyEnd = (endSec: number) =>
          otherWallSec + (endSec - bodySeg.trimStartSec) / speed;

        const candOnBody = (clip.candidateEndings ?? []).find((ce) => {
          if (ce.sourceId !== bodySeg.sourceId) return false;
          if (ce.endSec <= bodySeg.trimStartSec + 15 || ce.endSec > effectiveMaxEnd + 0.1) return false;
          if (overlapsFlashHook(ce.endSec)) return false;
          if (collidesBodyEnd(ce.endSec)) return false;
          const tot = totalForBodyEnd(ce.endSec);
          return tot >= hardMinSec - 0.5 && tot <= softUpperSec + 0.5;
        });

        let chosenEndSec: number | null = candOnBody?.endSec ?? null;
        const chosenEndText: string | null = candOnBody?.text ?? null;

        if (chosenEndSec === null) {
          const neededBodyRaw = Math.max(20, (hardMinSec - otherWallSec) * speed);
          const maxBodyRaw = Math.max(neededBodyRaw, (softUpperSec - otherWallSec) * speed);
          const availRaw = effectiveMaxEnd - bodySeg.trimStartSec;
          if (availRaw >= neededBodyRaw - 0.5) {
            const droppedRawDur = spliceSegs.reduce((a, s) => a + s.durationSec, 0);
            const targetRaw = Math.min(
              availRaw,
              Math.max(neededBodyRaw + 6, Math.min(maxBodyRaw, bodySeg.durationSec + droppedRawDur)),
            );
            const candEnd =
              Math.round(Math.min(effectiveMaxEnd, bodySeg.trimStartSec + targetRaw) * 100) / 100;
            if (!collidesBodyEnd(candEnd) && !overlapsFlashHook(candEnd)) {
              chosenEndSec = candEnd;
            }
          }
        }

        if (chosenEndSec !== null) {
          const beforeDesc = `${bodySeg.sourceId}+${spliceSegs.map((s) => s.sourceId).join("+")}`;
          bodySeg.trimEndSec = chosenEndSec;
          bodySeg.durationSec = Math.round((chosenEndSec - bodySeg.trimStartSec) * 100) / 100;
          // 移除全部 body_splice 段（不只第 1 个）
          clip.segments = clip.segments.filter((s) => s.role !== "body_splice");
          clip.bodySourceIds = [bodySeg.sourceId];
          clip.midSpliceCount = 0;
          clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
          if (chosenEndText) clip.endText = chosenEndText;
          // 清空 relayHops 并同步刷新 endingHook / candidateEndings
          clip.relayHops = [];
          const keptBodyIds = new Set(clip.bodySourceIds);
          clip.candidateEndings = (clip.candidateEndings ?? [])
            .filter((ce) => keptBodyIds.has(ce.sourceId))
            .map((ce) => ({
              ...ce,
              resultingTotalSec: Math.round(totalForBodyEnd(ce.endSec) * 100) / 100,
            }));
          clip.endingHook =
            buildEndingHookForClip(
              clip,
              subtitlesBySourceId ?? new Map(),
              candOnBody && Number.isFinite(candOnBody.score) ? candOnBody.score : undefined,
              candOnBody?.reason,
            ) ?? clip.endingHook;
          clip.origin = "critic_repaired";
          diffs.push({
            round: "critic_repair",
            clipNo: clip.no,
            field: "midSplice",
            beforeValue: beforeDesc,
            afterValue: `${bodySeg.sourceId}(${bodySeg.trimStartSec.toFixed(1)}-${chosenEndSec.toFixed(1)}s 单源)`,
            reason: `Critic AI 终审移除割裂换源（清除全部 ${spliceSegs.length} 个接力段）：${rev.criticNote || "改为单源连续叙事"}`,
          });
        }
      }
    }
  }
}
