import type {
  EpisodeItemDto,
  OutroItemDto,
  SentenceAnchorDto,
  ThinkingDepth,
} from "../../shared/duanju-ipc";
import { aiChatCompletionText, extractFirstJsonObject } from "./ai-gateway";
import { planWithLocalRules } from "./planner-local";
import {
  type AiPlanResult,
  buildRowFromAnchors,
  pacingPromptHint,
  type PlannerConfig,
  totalFootageUnderMin,
} from "./planner-shared";

/**
 * Adapter 2：纯文本大模型导演级深度选点器（支持 fast / deep 两阶段思考链 + 开头/结尾质量评分 + 投流加权）。
 */
export async function planWithCloudAi(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  dramaTitle: string;
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  totalDurationSec: number;
  config: PlannerConfig;
  thinkingDepth?: ThinkingDepth;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
}): Promise<AiPlanResult> {
  const {
    baseUrl,
    apiKey,
    model,
    dramaTitle,
    episodes,
    outros,
    anchors,
    totalDurationSec,
    config,
    thinkingDepth = "deep",
    onProgress,
    signal,
  } = options;

  const cleanAnchors = anchors.filter((a) => a.text.trim().length > 0);
  const step = Math.max(1, Math.floor(cleanAnchors.length / 260));
  const sampled = cleanAnchors
    .filter((_, idx) => idx % step === 0 || cleanAnchors[idx].postSilenceSec >= 0.45)
    .slice(0, 280);

  const avgOutro =
    outros.length > 0
      ? outros.reduce((acc, o) => acc + o.durationSec, 0) / outros.length
      : 0;
  const footageShort = totalFootageUnderMin(totalDurationSec, avgOutro, config.minDurationSec);
  const minBody = footageShort
    ? Math.max(8, Math.round(totalDurationSec * 0.32 - avgOutro))
    : Math.max(12, Math.round(config.minDurationSec - avgOutro));
  const maxBody = footageShort
    ? Math.max(minBody + 6, Math.round(totalDurationSec * 0.78 - avgOutro))
    : Math.max(minBody + 15, Math.round(config.maxDurationSec - avgOutro));

  const linesText = sampled
    .map(
      (a) =>
        `${a.id}|EP${a.episodeNum}@${a.absStartSec.toFixed(1)}-${a.absEndSec.toFixed(1)}s|sil=${a.postSilenceSec.toFixed(2)}s|${a.text.slice(0, 44)}`,
    )
    .join("\n");

  let dramaSummary: string | null = null;
  let hookBrief = "";

  if (thinkingDepth === "deep") {
    onProgress?.(`AI 深度思考阶段 1/2：梳理《${dramaTitle}》剧情冲突与钩子评级…`);
    const pass1Prompt = [
      `你是爆款短剧投流编剧与剪辑总监（精通中文与英文海外短剧）。请深度阅读《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的台词时间轴：`,
      `1. 用 2 句话中文概括全剧核心主线、主角身份反差与最大爽点；`,
      `2. 找出全剧最抓前 3 秒的 Top 20 高光开头锚点（强冲突/当众羞辱/身份反转/危机降临/抓人反问），给 1-10 分与 10 字内钩子标签；`,
      `3. 找出全剧最让人想继续看的 Top 24 断崖悬念结尾锚点（优先 sil>=0.35s 且话未说完/秘密将揭晓/反杀瞬间），给 1-10 分与 10 字内理由。`,
      `只输出严格 JSON：{"dramaSummary":"两句话中文剧情总结","topOpens":[{"id":"anc_x","score":9.2,"tag":"当众退婚打脸"}],"topEnds":[{"id":"anc_y","score":9.5,"tag":"真相揭晓前"}]}`,
      `台词锚点表：\n${linesText}`,
    ].join("\n");

    try {
      const p1Raw = await aiChatCompletionText({
        baseUrl,
        apiKey,
        model,
        temperature: 0.25,
        messages: [
          { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
          { role: "user", content: pass1Prompt },
        ],
        signal,
      });
      const p1 = extractFirstJsonObject<{
        dramaSummary?: string;
        topOpens?: Array<{ id?: string; score?: number; tag?: string }>;
        topEnds?: Array<{ id?: string; score?: number; tag?: string }>;
      }>(p1Raw);
      dramaSummary = p1.dramaSummary?.trim() || null;
      const openHints = (p1.topOpens ?? [])
        .slice(0, 24)
        .map((x) => `${x.id}(${x.score ?? 8}分:${x.tag ?? ""})`)
        .join(", ");
      const endHints = (p1.topEnds ?? [])
        .slice(0, 28)
        .map((x) => `${x.id}(${x.score ?? 8}分:${x.tag ?? ""})`)
        .join(", ");
      if (openHints || endHints) {
        hookBrief = `\n阶段1导演评级参考：\n- 高分开头池：${openHints}\n- 高分悬念结尾池：${endHints}\n`;
      }
    } catch {
      // Proceed to Pass 2 gracefully
    }
  }

  onProgress?.(
    thinkingDepth === "deep"
      ? `AI 深度思考阶段 2/2：按红线编排 ${config.clipCount} 条错落方案并质检打分…`
      : `AI 快速剧情选点：正在生成 ${config.clipCount} 条排片与质量评分…`,
  );

  const pass2Prompt = [
    `你是顶级短剧投流剪辑总监。请从《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的锚点表中编排 ${config.clipCount} 条推广成片方案，并给出每条的开头/结尾质量评分与中文理由。`,
    hookBrief,
    `硬规则：`,
    `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
    `2. 正片跨度 (end.absEndSec - start.absStartSec) 必须在 ${minBody}~${maxBody} 秒之间，${config.clipCount} 条时长错落分布；`,
    `3. 结尾优先选 sil>=0.35s 且悬念感极强的台词，${config.clipCount} 个 endId 必须 100% 全局唯一；`,
    `4. startId 按时间递增排列，同一 startId 最多复用 2 次且绝不能配相同 endId；`,
    `5. 严格自检：若某条开头平淡（<7分）或结尾无悬念（<7分），请在输出前自行替换为更高分锚点；`,
    `6. 只输出严格 JSON：{"dramaSummary":"一句话中文总结","clips":[{"startId":"anc_x","endId":"anc_y","title":"8字内中文爽点标题","openScore":9.1,"openReason":"12字内中文开头抓人原因","endScore":9.4,"endReason":"12字内中文结尾悬念原因","storyArc":"14字内中文起承转合"}]}`,
    `台词锚点表：\n${linesText}`,
  ].join("\n");

  const content = await aiChatCompletionText({
    baseUrl,
    apiKey,
    model,
    temperature: 0.25,
    messages: [
      { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
      { role: "user", content: pass2Prompt },
    ],
    signal,
  });

  const parsed = extractFirstJsonObject<{
    dramaSummary?: string;
    clips?: Array<{
      startId?: string;
      endId?: string;
      title?: string;
      openScore?: number;
      openReason?: string;
      endScore?: number;
      endReason?: string;
      storyArc?: string;
    }>;
  }>(content);

  if (parsed.dramaSummary?.trim() && !dramaSummary) {
    dramaSummary = parsed.dramaSummary.trim();
  }

  const anchorById = new Map(anchors.map((a) => [a.id, a]));
  const usedEndTexts = new Set<string>();
  const openCounts = new Map<string, number>();
  const validPairs: Array<{
    startAnchor: SentenceAnchorDto;
    endAnchor: SentenceAnchorDto;
    title?: string;
    openScore?: number;
    endScore?: number;
    openReason?: string;
    endReason?: string;
    storyArc?: string;
  }> = [];

  for (const item of parsed.clips ?? []) {
    const s = item.startId ? anchorById.get(item.startId) : undefined;
    const e = item.endId ? anchorById.get(item.endId) : undefined;
    if (!s || !e) continue;
    const dur = e.absEndSec + 0.38 - s.absStartSec;
    if (dur < minBody - 2 || dur > maxBody + 2) continue;
    if (usedEndTexts.has(e.text)) continue;
    if ((openCounts.get(s.text) ?? 0) >= (config.maxSameOpening ?? 2)) continue;

    let snappedEnd = e;
    if (e.postSilenceSec < 0.35) {
      const better = anchors.find(
        (cand) =>
          Math.abs(cand.absEndSec - e.absEndSec) <= 4.5 &&
          cand.postSilenceSec >= 0.35 &&
          !usedEndTexts.has(cand.text) &&
          cand.absEndSec + 0.38 - s.absStartSec >= minBody &&
          cand.absEndSec + 0.38 - s.absStartSec <= maxBody,
      );
      if (better) snappedEnd = better;
    }

    usedEndTexts.add(snappedEnd.text);
    openCounts.set(s.text, (openCounts.get(s.text) ?? 0) + 1);
    validPairs.push({
      startAnchor: s,
      endAnchor: snappedEnd,
      title: item.title,
      openScore: item.openScore,
      endScore: item.endScore,
      openReason: item.openReason,
      endReason: item.endReason,
      storyArc: item.storyArc,
    });
    if (validPairs.length >= config.clipCount) break;
  }

  if (validPairs.length < config.clipCount) {
    const localRows = planWithLocalRules({
      episodes,
      outros,
      anchors,
      totalDurationSec,
      config,
    });
    for (const lr of localRows) {
      if (validPairs.length >= config.clipCount) break;
      if (usedEndTexts.has(lr.endText)) continue;
      const sa = lr.startAnchorId ? anchorById.get(lr.startAnchorId) : undefined;
      const ea = lr.endAnchorId ? anchorById.get(lr.endAnchorId) : undefined;
      if (sa && ea) {
        usedEndTexts.add(ea.text);
        validPairs.push({ startAnchor: sa, endAnchor: ea, title: lr.title });
      }
    }
  }

  validPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);
  const rows = validPairs.map((pair, idx) => {
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    return buildRowFromAnchors({
      no: idx + 1,
      title: pair.title,
      openScore: pair.openScore,
      endScore: pair.endScore,
      openReason: pair.openReason,
      endReason: pair.endReason,
      storyArc: pair.storyArc,
      startAnchor: pair.startAnchor,
      endAnchor: pair.endAnchor,
      allAnchors: anchors,
      episodes,
      outro,
    });
  });

  return { rows, aiSummary: dramaSummary };
}
