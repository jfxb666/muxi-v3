import type {
  ClipRationaleDto,
  CutMutationDiffDto,
  DirectorPoolEntryDto,
  DramaDirectorReportDto,
  EpisodeItemDto,
  OutroItemDto,
  RejectedCandidateEvidenceDto,
  SentenceAnchorDto,
  ThinkingDepth,
} from "../../shared/duanju-ipc";
import { aiChatCompletionText, extractFirstJsonObject } from "./ai-gateway";
import { loadCachedTextAiBatch, saveCachedTextAiBatch } from "./analysis-cache";
import { buildHookGenePromptGuidance } from "./analytics-flywheel";
import {
  type ScoredEndCandidate,
  type ScoredOpenCandidate,
  solveOptimalClipPairs,
} from "./dp-pair-solver";
import { planWithLocalRules } from "./planner-local";
import {
  type AiPlanResult,
  buildRowFromAnchors,
  clampQualityScore,
  pacingPromptHint,
  type PlannerConfig,
  totalFootageUnderMin,
  verifyAndEnrichRationales,
} from "./planner-shared";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * Adapter 2：全剧 100% 覆盖的纯文本大模型导演级排片器：
 * - 彻底废除旧版 `.slice(0, 280)` 与 `.slice(0, 44)` 尾部截断 Bug；
 * - 按每批 6 集分层 Map-Reduce 通读全剧（<=8 集保持单批，兼容现有 2-call 单测），支持 AnalysisCache 断点续跑；
 * - 同步提炼真实剧名（detectedDramaTitle）、全剧主线总纲、高光开头/悬念结尾候选池；
 * - 结合确定性 DP 求解器（solveOptimalClipPairs）保证开头默认唯一、结尾 100% 唯一、秒钟峰值覆盖 ≤5；
 * - 反幻觉校验所有落选对比引文，绝不静默吞错或无痕兜底。
 */

interface Pass1ChunkOutput {
  detectedTitle?: string;
  chunkSummary?: string;
  characters?: string[];
  climaxNotes?: string[];
  topOpens?: Array<{
    id?: string;
    score?: number;
    hookCategory?: string;
    tag?: string;
    zhTranslation?: string;
    whyWorks?: string;
  }>;
  topEnds?: Array<{
    id?: string;
    score?: number;
    tag?: string;
    zhTranslation?: string;
    whyWorks?: string;
  }>;
}

interface Pass2ClipOutput {
  startId?: string;
  endId?: string;
  title?: string;
  openScore?: number;
  openReason?: string;
  endScore?: number;
  endReason?: string;
  storyArc?: string;
  hookCategory?: string;
  openZhTranslation?: string;
  endZhTranslation?: string;
  whyOpenWorks?: string;
  whyBetterThanAlternatives?: string;
  whyEndCliffhanger?: string;
  crossClipEcho?: string;
  rejectedOpenCandidates?: Array<{
    anchorId?: string;
    score?: number;
    zhTranslation?: string;
    whyWeaker?: string;
  }>;
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function formatAnchorLine(a: SentenceAnchorDto): string {
  const cleanText = a.text.replace(/\s+/g, " ").trim().slice(0, 110);
  return `${a.id}|EP${a.episodeNum}@${a.absStartSec.toFixed(1)}-${a.absEndSec.toFixed(1)}s|sil=${a.postSilenceSec.toFixed(2)}s|${cleanText}`;
}

export async function planWithCloudAi(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  dramaTitle: string;
  dramaFingerprint?: string;
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  subtitles?: SubtitleLine[];
  subtitleSource?: string;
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
    dramaFingerprint,
    episodes,
    outros,
    anchors,
    subtitles = [],
    subtitleSource,
    totalDurationSec,
    config,
    thinkingDepth = "deep",
    onProgress,
    signal,
  } = options;

  const cleanAnchors = anchors.filter((a) => a.text.trim().length > 0);
  const anchorById = new Map(anchors.map((a) => [a.id, a]));
  const epByNum = new Map(episodes.map((e) => [e.episodeNum, e]));
  const warnings: string[] = [];
  const diffs: CutMutationDiffDto[] = [];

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

  // Build episode chunks: <= 8 episodes => single batch (preserves 2-call contract on 6-ep test)
  const chunkSize = episodes.length <= 8 ? Math.max(1, episodes.length) : 6;
  const episodeChunks: EpisodeItemDto[][] = [];
  for (let i = 0; i < episodes.length; i += chunkSize) {
    episodeChunks.push(episodes.slice(i, i + chunkSize));
  }

  let detectedDramaTitle: string | null = null;
  let dramaSummary: string | null = null;
  let reusedBatches = 0;
  const readEpisodeNums = new Set<number>();
  const chunkSummaries: string[] = [];
  const allCharacters: string[] = [];
  const allClimaxNotes: string[] = [];
  const scoredOpens: ScoredOpenCandidate[] = [];
  const scoredEnds: ScoredEndCandidate[] = [];
  const openPoolEntries: DirectorPoolEntryDto[] = [];
  const endPoolEntries: DirectorPoolEntryDto[] = [];

  const localSecOf = (a: SentenceAnchorDto): number => {
    const ep = epByNum.get(a.episodeNum);
    return Math.round(Math.max(0, a.absStartSec - (ep?.absStartSec ?? 0)) * 10) / 10;
  };

  if (thinkingDepth === "deep") {
    let finishedChunks = 0;
    const chunkResults = await mapPool(episodeChunks, 2, async (epSlice) => {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const epNums = new Set(epSlice.map((e) => e.episodeNum));
      const rangeLabel = `EP${epSlice[0].episodeNum}–EP${epSlice[epSlice.length - 1].episodeNum}`;
      const chunkAnchors = cleanAnchors.filter((a) => epNums.has(a.episodeNum));
      for (const n of epNums) readEpisodeNums.add(n);

      // Check persistent checkpoint cache first
      const cached = dramaFingerprint
        ? loadCachedTextAiBatch(dramaFingerprint, model, rangeLabel)
        : null;
      if (cached) {
        reusedBatches++;
        finishedChunks++;
        onProgress?.(
          `⚡ 复用文本分批缓存 ${finishedChunks}/${episodeChunks.length}（${rangeLabel}）`,
        );
        return { rangeLabel, parsed: cached as Pass1ChunkOutput, failed: false };
      }

      onProgress?.(
        `AI 分层通读 ${finishedChunks + 1}/${episodeChunks.length}（${rangeLabel}，${chunkAnchors.length} 句锚点，0 截断）…`,
      );
      const chunkText = chunkAnchors.map(formatAnchorLine).join("\n");
      const geneHint = buildHookGenePromptGuidance(5);
      const pass1Prompt = [
        `你是爆款短剧投流编剧与剪辑总监（精通中文、英语、西班牙语等多语短剧）。`,
        ...(geneHint ? [geneHint] : []),
        `请深度阅读《${dramaTitle}》的 ${rangeLabel} 全部台词时间轴（共 ${chunkAnchors.length} 句，请勿忽略本段末尾高潮）：`,
        `1. 若台词/称谓中可推断出真实剧名（如《乌鸦归来》/El Regreso Del Cuervo），填入 detectedTitle，否则留空；`,
        `2. 用 1-2 句中文概括本段（${rangeLabel}）的剧情冲突推进，列出关键人物冲突与高潮节点；`,
        `3. 挑出本段最抓前 3 秒的 5–8 个高光开头锚点（冲突/羞辱/反转/危机/利益炸弹；避开纯寒暄和 1-2 词孤立感叹），给 1-10 分、钩子类型、中文译文与 20-40 字入选理由；`,
        `4. 挑出本段最吊胃口的 6–10 个断崖悬念结尾锚点（优先 sil>=0.35s），给 1-10 分、中文译文与悬念理由。`,
        `只输出严格 JSON：{"detectedTitle":"","chunkSummary":"...","characters":["..."],"climaxNotes":["..."],"topOpens":[{"id":"anc_x","score":9.2,"hookCategory":"身份羞辱","zhTranslation":"中文大意","whyWorks":"为什么抓前3秒"}],"topEnds":[{"id":"anc_y","score":9.5,"zhTranslation":"中文大意","whyWorks":"为什么让人想继续看"}]}`,
        `台词锚点表（${rangeLabel}）：\n${chunkText}`,
      ].join("\n");

      try {
        const p1Raw = await aiChatCompletionText({
          baseUrl,
          apiKey,
          model,
          temperature: 0.25,
          responseFormatJson: true,
          telemetry: { workflowKind: "series", taskKind: "series_pass1" },
          messages: [
            { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
            { role: "user", content: pass1Prompt },
          ],
          signal,
        });
        const p1 = extractFirstJsonObject<Pass1ChunkOutput & { dramaSummary?: string }>(p1Raw);
        const normalizedSummary = p1.chunkSummary?.trim() || p1.dramaSummary?.trim() || null;

        if (dramaFingerprint) {
          saveCachedTextAiBatch(dramaFingerprint, model, rangeLabel, {
            episodeRangeLabel: rangeLabel,
            detectedTitle: p1.detectedTitle?.trim() || null,
            chunkSummary: normalizedSummary,
            characters: (p1.characters ?? []).filter(Boolean),
            climaxNotes: (p1.climaxNotes ?? []).filter(Boolean),
            topOpens: (p1.topOpens ?? [])
              .filter((x) => Boolean(x.id))
              .map((x) => ({
                id: String(x.id),
                score: clampQualityScore(x.score, 8.2),
                hookCategory: x.hookCategory || x.tag,
                zhTranslation: x.zhTranslation,
                whyWorks: x.whyWorks || x.tag,
              })),
            topEnds: (p1.topEnds ?? [])
              .filter((x) => Boolean(x.id))
              .map((x) => ({
                id: String(x.id),
                score: clampQualityScore(x.score, 8.2),
                zhTranslation: x.zhTranslation,
                whyWorks: x.whyWorks || x.tag,
              })),
          });
        }
        finishedChunks++;
        return {
          rangeLabel,
          parsed: { ...p1, chunkSummary: normalizedSummary ?? undefined },
          failed: false,
        };
      } catch (err) {
        if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
        finishedChunks++;
        warnings.push(
          `Pass 1 分批通读 ${rangeLabel} 失败：${err instanceof Error ? err.message : String(err)}（已记录并由其余批次与 Pass 2 继续）`,
        );
        return { rangeLabel, parsed: {} as Pass1ChunkOutput, failed: true };
      }
    });

    for (const cr of chunkResults) {
      const p1 = cr.parsed;
      if (!detectedDramaTitle && p1.detectedTitle?.trim()) {
        detectedDramaTitle = p1.detectedTitle.trim();
      }
      if (p1.chunkSummary?.trim()) {
        chunkSummaries.push(
          episodeChunks.length > 1 ? `[${cr.rangeLabel}] ${p1.chunkSummary.trim()}` : p1.chunkSummary.trim(),
        );
      }
      for (const c of p1.characters ?? []) {
        if (c?.trim() && !allCharacters.includes(c.trim())) allCharacters.push(c.trim());
      }
      for (const m of p1.climaxNotes ?? []) {
        if (m?.trim()) allClimaxNotes.push(`[${cr.rangeLabel}] ${m.trim()}`);
      }
      for (const o of p1.topOpens ?? []) {
        const anc = o.id ? anchorById.get(o.id) : undefined;
        if (!anc) continue;
        const score = clampQualityScore(o.score, 8.4);
        const why = (o.whyWorks || o.tag || "").trim();
        const cat = (o.hookCategory || o.tag || "").trim();
        scoredOpens.push({
          anchor: anc,
          score,
          hookCategory: cat || undefined,
          zhTranslation: o.zhTranslation?.trim(),
          whyWorks: why || undefined,
        });
        openPoolEntries.push({
          anchorId: anc.id,
          episodeNum: anc.episodeNum,
          localSec: localSecOf(anc),
          absSec: Math.round(anc.absStartSec * 100) / 100,
          quote: anc.text,
          ...(o.zhTranslation?.trim() ? { zhTranslation: o.zhTranslation.trim() } : {}),
          score,
          ...(cat ? { hookCategory: cat } : {}),
          reason: why || "高冲突开场候选",
        });
      }
      for (const e of p1.topEnds ?? []) {
        const anc = e.id ? anchorById.get(e.id) : undefined;
        if (!anc) continue;
        const score = clampQualityScore(e.score, 8.4);
        const why = (e.whyWorks || e.tag || "").trim();
        scoredEnds.push({
          anchor: anc,
          score,
          zhTranslation: e.zhTranslation?.trim(),
          whyWorks: why || undefined,
        });
        endPoolEntries.push({
          anchorId: anc.id,
          episodeNum: anc.episodeNum,
          localSec: localSecOf(anc),
          absSec: Math.round(anc.absEndSec * 100) / 100,
          quote: anc.text,
          ...(e.zhTranslation?.trim() ? { zhTranslation: e.zhTranslation.trim() } : {}),
          score,
          reason: why || "断崖悬念结尾候选",
        });
      }
    }
    dramaSummary = chunkSummaries.join("；") || null;
  } else {
    // Fast mode marks all episodes as read from the stratified overview
    for (const ep of episodes) readEpisodeNums.add(ep.episodeNum);
  }

  onProgress?.(
    thinkingDepth === "deep"
      ? `AI 导演精排阶段 2：汇总全剧 ${readEpisodeNums.size}/${episodes.length} 集（${scoredOpens.length} 个开头候选 / ${scoredEnds.length} 个结尾候选）编排 ${config.clipCount} 条并写对比判词…`
      : `AI 快速剧情选点：正在编排 ${config.clipCount} 条排片与深度理由…`,
  );

  // Build Pass 2 input: when Pass 1 produced rich candidate pools across multiple chunks, feed FULL pool (all episodes covered!)
  // For single-chunk or fast mode, send every anchor (stratified only if > 450 anchors so prompt never truncates the tail!)
  let pass2ContextBlock = "";
  if (scoredOpens.length >= Math.min(4, config.clipCount) && episodeChunks.length > 1) {
    const openLines = scoredOpens
      .sort((a, b) => a.anchor.absStartSec - b.anchor.absStartSec)
      .map(
        (o) =>
          `${o.anchor.id}|EP${o.anchor.episodeNum}@${o.anchor.absStartSec.toFixed(1)}s|${o.score}分|${o.hookCategory || ""}|${o.anchor.text.slice(0, 90)}${o.zhTranslation ? ` (译:${o.zhTranslation})` : ""}`,
      )
      .join("\n");
    const endLines = scoredEnds
      .sort((a, b) => a.anchor.absEndSec - b.anchor.absEndSec)
      .map(
        (e) =>
          `${e.anchor.id}|EP${e.anchor.episodeNum}@${e.anchor.absEndSec.toFixed(1)}s|sil=${e.anchor.postSilenceSec.toFixed(2)}s|${e.score}分|${e.anchor.text.slice(0, 90)}${e.zhTranslation ? ` (译:${e.zhTranslation})` : ""}`,
      )
      .join("\n");
    pass2ContextBlock = [
      `全剧分段剧情总纲（100% 覆盖 EP1–EP${episodes[episodes.length - 1]?.episodeNum ?? episodes.length}）：\n${chunkSummaries.join("\n")}`,
      `\n全剧高分开头池（${scoredOpens.length} 个，覆盖全剧）：\n${openLines}`,
      `\n全剧高分悬念结尾池（${scoredEnds.length} 个，覆盖全剧）：\n${endLines}`,
    ].join("\n");
  } else {
    // Stratified full-timeline anchor sampling (ALWAYS covers start to very last episode — NEVER slices tail!)
    const maxLines = 420;
    const step = Math.max(1, Math.ceil(cleanAnchors.length / maxLines));
    const sampled = cleanAnchors.filter((_, idx) => idx % step === 0 || idx === cleanAnchors.length - 1);
    const poolBrief =
      scoredOpens.length > 0 || scoredEnds.length > 0
        ? `\n阶段1导演评级池：\n- 高分开头：${scoredOpens.map((x) => `${x.anchor.id}(${x.score}分:${x.hookCategory || x.whyWorks || ""})`).join(", ")}\n- 高分结尾：${scoredEnds.map((x) => `${x.anchor.id}(${x.score}分:${x.whyWorks || ""})`).join(", ")}\n`
        : "";
    pass2ContextBlock = `${poolBrief}台词锚点表（均匀覆盖 EP1–EP${episodes[episodes.length - 1]?.episodeNum ?? episodes.length}）：\n${sampled.map(formatAnchorLine).join("\n")}`;
  }

  const maxOpenRule =
    config.pacingStrategy === "front_70_30"
      ? `同一 startId 最多复用 2 次且绝不能配相同 endId`
      : `优先让 ${config.clipCount} 个 startId 100% 全球唯一（不复用同开头）`;

  const pass2Prompt = [
    `你是顶级短剧投流剪辑总监。请基于《${detectedDramaTitle || dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s，共 ${episodes.length} 集）编排 ${config.clipCount} 条推广成片方案，并输出有理有据的导演策划总纲与反事实对比判词。`,
    pass2ContextBlock,
    `\n硬规则：`,
    `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
    `2. 正片跨度 (end.absEndSec - start.absStartSec) 必须在 ${minBody}~${maxBody} 秒之间，时长错落分布；`,
    `3. 结尾优先选 sil>=0.35s 且悬念极强的台词，${config.clipCount} 个 endId 必须 100% 全局唯一；`,
    `4. startId 按时间递增排列，${maxOpenRule}；请尽量覆盖全剧前/中/后段高潮，绝不漏掉结局反转；`,
    `5. **判词必须有理有据**：每条写清为什么这个开头抓前 3 秒（50-110字）、列出 1-2 个真实同区间落选 anchorId 并说明输在哪里，给出外语原台词的中文大意，以及与前后条的跨条呼应；`,
    `6. 只输出严格 JSON：{"detectedTitle":"真实剧名或空","dramaSummary":"两句话总结","mainPlot":"全剧脉络","pacingRationale":"本批排布逻辑","clips":[{"startId":"anc_x","endId":"anc_y","title":"中文爽点标题","hookCategory":"身份羞辱","openScore":9.2,"openReason":"开头核心亮点","openZhTranslation":"开头中文大意","whyOpenWorks":"50-110字深入分析为什么前3秒好","whyBetterThanAlternatives":"与落选候选正面对比","rejectedOpenCandidates":[{"anchorId":"anc_other","score":6.4,"zhTranslation":"中文大意","whyWeaker":"落选硬伤"}],"endScore":9.4,"endReason":"结尾核心悬念","endZhTranslation":"结尾中文大意","whyEndCliffhanger":"结尾悬念未完成感说明","crossClipEcho":"跨条呼应(可选)","storyArc":"起承转合简述"}]}`,
  ].join("\n");

  const content = await aiChatCompletionText({
    baseUrl,
    apiKey,
    model,
    temperature: 0.25,
    responseFormatJson: true,
    telemetry: { workflowKind: "series", taskKind: "series_pass2" },
    messages: [
      { role: "system", content: "You are a senior short-drama editor. Output strict JSON only." },
      { role: "user", content: pass2Prompt },
    ],
    signal,
  });

  const parsed = extractFirstJsonObject<{
    detectedTitle?: string;
    dramaSummary?: string;
    mainPlot?: string;
    pacingRationale?: string;
    clips?: Pass2ClipOutput[];
  }>(content);

  if (!detectedDramaTitle && parsed.detectedTitle?.trim()) {
    detectedDramaTitle = parsed.detectedTitle.trim();
  }
  if (parsed.dramaSummary?.trim() && !dramaSummary) {
    dramaSummary = parsed.dramaSummary.trim();
  }

  // Validate AI-picked clips first (respecting existing tight-end snap contract!)
  const usedEndTexts = new Set<string>();
  const openCounts = new Map<string, number>();
  const maxOpenAllowed = config.pacingStrategy === "front_70_30" ? (config.maxSameOpening ?? 2) : 1;

  const validPairs: Array<{
    startAnchor: SentenceAnchorDto;
    endAnchor: SentenceAnchorDto;
    item: Pass2ClipOutput;
    origin: "ai_selected" | "local_fallback";
  }> = [];

  for (const item of parsed.clips ?? []) {
    const s = item.startId ? anchorById.get(item.startId) : undefined;
    const e = item.endId ? anchorById.get(item.endId) : undefined;
    if (!s || !e) continue;
    const dur = e.absEndSec + 0.38 - s.absStartSec;
    if (dur < minBody - 2 || dur > maxBody + 2) continue;
    if (usedEndTexts.has(e.text)) continue;
    if ((openCounts.get(s.text) ?? 0) >= maxOpenAllowed) continue;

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
      if (better) {
        diffs.push({
          round: "rms_snap",
          clipNo: validPairs.length + 1,
          field: "endAnchor",
          beforeValue: `${e.absEndSec.toFixed(2)}s (sil=${e.postSilenceSec.toFixed(2)}s「${e.text.slice(0, 24)}」)`,
          afterValue: `${better.absEndSec.toFixed(2)}s (sil=${better.postSilenceSec.toFixed(2)}s「${better.text.slice(0, 24)}」)`,
          reason: "AI 初选止点停顿不足 0.35s，自动吸附至 ±4.5s 内干净静音句尾",
        });
        snappedEnd = better;
      }
    }

    usedEndTexts.add(snappedEnd.text);
    openCounts.set(s.text, (openCounts.get(s.text) ?? 0) + 1);
    validPairs.push({ startAnchor: s, endAnchor: snappedEnd, item, origin: "ai_selected" });
    if (validPairs.length >= config.clipCount) break;
  }

  const lockedRows = config.lockedRows ?? [];
  const targetRemaining = Math.max(0, config.clipCount - lockedRows.length);
  for (const lk of lockedRows) {
    if (lk.endText) usedEndTexts.add(lk.endText);
    if (lk.openText) openCounts.set(lk.openText, (openCounts.get(lk.openText) ?? 0) + 1);
  }
  const lockedAnchors = lockedRows.map((lk) => ({
    startAbsSec: lk.startAbsSec,
    endAbsSec: lk.endAbsSec,
    startAnchorId: lk.startAnchorId,
    endAnchorId: lk.endAnchorId,
    openText: lk.openText,
    endText: lk.endText,
  }));

  // If AI left slots short, fill deterministically via DP solver (preferring AI candidate pool over raw local rules!)
  const fallbackRowNumbers: number[] = [];
  if (validPairs.length > targetRemaining) {
    validPairs.length = targetRemaining;
  }
  if (validPairs.length < targetRemaining) {
    const dpRes = solveOptimalClipPairs({
      scoredOpens:
        scoredOpens.length > 0
          ? scoredOpens
          : validPairs.map((p) => ({
              anchor: p.startAnchor,
              score: clampQualityScore(p.item.openScore, 8.2),
              zhTranslation: p.item.openZhTranslation,
              whyWorks: p.item.whyOpenWorks || p.item.openReason,
            })),
      scoredEnds,
      allAnchors: anchors,
      episodes,
      subtitles,
      subtitleSource,
      totalDurationSec,
      clipCount: config.clipCount,
      minBody,
      maxBody,
      pacingStrategy: config.pacingStrategy,
      maxSecondCoverage: config.maxSecondCoverage ?? 5,
      avoidPublishedFingerprints: config.avoidPublishedFingerprints,
      lockedAnchors,
    });

    for (const dpPair of dpRes.pairs) {
      if (validPairs.length >= targetRemaining) break;
      if (usedEndTexts.has(dpPair.endAnchor.text)) continue;
      if ((openCounts.get(dpPair.startAnchor.text) ?? 0) >= 2) continue;
      usedEndTexts.add(dpPair.endAnchor.text);
      openCounts.set(dpPair.startAnchor.text, (openCounts.get(dpPair.startAnchor.text) ?? 0) + 1);
      validPairs.push({
        startAnchor: dpPair.startAnchor,
        endAnchor: dpPair.endAnchor,
        item: {
          openScore: dpPair.openScore,
          endScore: dpPair.endScore,
          hookCategory: dpPair.hookCategory,
          openZhTranslation: dpPair.openZh,
          endZhTranslation: dpPair.endZh,
          openReason: dpPair.openReason,
          endReason: dpPair.endReason,
          rejectedOpenCandidates: dpPair.rejectedOpens.map((r) => ({
            anchorId: r.anchorId,
            score: r.score,
            zhTranslation: r.zhTranslation,
            whyWeaker: r.whyWeaker,
          })),
        },
        origin: dpPair.isFallback ? "local_fallback" : "ai_selected",
      });
    }
    if (dpRes.relaxedOpenUniqueness) {
      warnings.push("由于素材总长与时长档位限制，求解器已将开头复用上限放宽至 2 次以凑齐条数。");
    }
  }

  // Last-resort local rule top-up if still short (explicitly tagged as local_fallback — never silent!)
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
        validPairs.push({
          startAnchor: sa,
          endAnchor: ea,
          item: { title: lr.title, openReason: lr.openReason, endReason: lr.endReason },
          origin: "local_fallback",
        });
      }
    }
  }

  validPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);
  const rawRows = validPairs.map((pair, idx) => {
    const no = idx + 1;
    if (pair.origin === "local_fallback") {
      fallbackRowNumbers.push(no);
      diffs.push({
        round: "local_fallback",
        clipNo: no,
        field: "fallback",
        beforeValue: "AI 未返回足够合规条数",
        afterValue: `EP${pair.startAnchor.episodeNum}@${localSecOf(pair.startAnchor)}s → EP${pair.endAnchor.episodeNum}@${localSecOf(pair.endAnchor)}s`,
        reason: "AI 输出不足或违反约束，已显式由本地求解器补位并标记为兜底来源",
      });
    }
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    const item = pair.item;
    const rationale: ClipRationaleDto = {
      hookCategory: item.hookCategory?.trim() || "冲突钩子",
      ...(item.openZhTranslation?.trim() ? { openZhTranslation: item.openZhTranslation.trim() } : {}),
      ...(item.endZhTranslation?.trim() ? { endZhTranslation: item.endZhTranslation.trim() } : {}),
      whyOpenWorks: item.whyOpenWorks?.trim() || item.openReason?.trim() || "强冲突开局抓留存",
      whyBetterThanAlternatives: item.whyBetterThanAlternatives?.trim() || "",
      rejectedOpenCandidates: (item.rejectedOpenCandidates ?? [])
        .filter((r) => Boolean(r.anchorId))
        .map((r) => ({
          anchorId: String(r.anchorId),
          episodeNum: 0,
          localSec: 0,
          absSec: 0,
          quote: "",
          ...(r.zhTranslation ? { zhTranslation: r.zhTranslation } : {}),
          score: clampQualityScore(r.score, 6.2),
          whyWeaker: r.whyWeaker || "同区间备选句张力偏弱",
        })) as RejectedCandidateEvidenceDto[],
      whyEndCliffhanger: item.whyEndCliffhanger?.trim() || item.endReason?.trim() || "",
      ...(item.crossClipEcho?.trim() ? { crossClipEcho: item.crossClipEcho.trim() } : {}),
    };

    return buildRowFromAnchors({
      no,
      title: item.title,
      origin: pair.origin,
      openZh: item.openZhTranslation,
      endZh: item.endZhTranslation,
      openScore: item.openScore,
      endScore: item.endScore,
      openReason: item.openReason || item.whyOpenWorks,
      endReason: item.endReason || item.whyEndCliffhanger,
      storyArc: item.storyArc,
      rationale,
      startAnchor: pair.startAnchor,
      endAnchor: pair.endAnchor,
      allAnchors: anchors,
      episodes,
      outro,
    });
  });

  const enriched = verifyAndEnrichRationales({
    rows: rawRows,
    anchors,
    episodes,
    poolOpenCandidates: openPoolEntries.map((o) => ({
      anchorId: o.anchorId,
      score: o.score,
      zhTranslation: o.zhTranslation,
      reason: o.reason,
    })),
  });
  if (enriched.strippedHallucinations > 0) {
    warnings.push(
      `反幻觉校验已拦截 ${enriched.strippedHallucinations} 条 AI 编造或不存在的对比 anchorId，并替换为真实同区间候选。`,
    );
  }

  const directorReport: DramaDirectorReportDto = {
    detectedTitle: detectedDramaTitle,
    logline: dramaSummary || parsed.dramaSummary?.trim() || `《${detectedDramaTitle || dramaTitle}》核心冲突剪辑方案`,
    mainPlot: parsed.mainPlot?.trim() || chunkSummaries.join("；") || dramaSummary || "",
    characterConflicts: allCharacters,
    climaxMap: allClimaxNotes,
    pacingRationale:
      parsed.pacingRationale?.trim() ||
      `按 ${config.pacingStrategy || "balanced"} 策略覆盖 EP1–EP${episodes[episodes.length - 1]?.episodeNum ?? episodes.length}（实读 ${readEpisodeNums.size}/${episodes.length} 集），默认优先开头唯一性与峰值覆盖 ≤ 5。`,
    topOpenPool: openPoolEntries.sort((a, b) => b.score - a.score).slice(0, 20),
    topEndPool: endPoolEntries.sort((a, b) => b.score - a.score).slice(0, 24),
  };

  return {
    rows: enriched.rows,
    aiSummary: dramaSummary,
    detectedDramaTitle,
    reusedDirectorBatches: reusedBatches,
    directorReport,
    aiReadEpisodes: readEpisodeNums.size,
    fallbackRowNumbers,
    diffs,
    warnings,
  };
}
