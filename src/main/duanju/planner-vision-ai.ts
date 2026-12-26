import type {
  EpisodeItemDto,
  OutroItemDto,
  SentenceAnchorDto,
  VisionQualityMode,
} from "../../shared/duanju-ipc";
import { aiChatCompletionText, extractFirstJsonObject } from "./ai-gateway";
import {
  loadCachedDirectorBatch,
  saveCachedDirectorBatch,
} from "./analysis-cache";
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
import {
  buildCutPointVerifyGrids,
  buildDirectorEpisodeBatches,
  buildVisionStoryboards,
} from "./vision-storyboard";

/**
 * Adapter 3：多模态视觉直看双档引擎（跳过本地 OCR！支持中英/外语全剧种 + 分批断点续跑缓存）：
 * - `fast`（省流快速看片）：1–4 张全剧分镜故事板，单次 API 极速出片；
 * - `director`（导演高清精看）：
 *     Stage 1 分批高清看片（每批 6 集、每集 6–8 帧 320p，已读批次自动落盘缓存，中途失败续跑 0 浪费 Token）
 *     Stage 2 汇总全剧高光钩子池 → 结合投流策略求解并吸附本地 20ms RMS 真静音
 *     Stage 3 切点二次抽帧复核网格 → 视觉实核最终 N 个入点/出点烧录原台词与画面冲击力！
 */
function parseFlexSec(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (typeof val !== "string") return NaN;
  const s = val.trim().replace(/[s秒]+$/i, "").trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(":").map((p) => Number(p));
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  const m = s.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : NaN;
}

function isMeaningfulSubtitleText(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return false;
  if (/^(无字幕|画面无字幕|无|暂无|\.{2,}|…+)$/.test(t)) return false;
  return true;
}

function sampleAnchorsEvenly(list: SentenceAnchorDto[], limit: number): SentenceAnchorDto[] {
  if (list.length <= limit) return list;
  const out: SentenceAnchorDto[] = [];
  const step = (list.length - 1) / Math.max(1, limit - 1);
  for (let i = 0; i < limit; i++) {
    out.push(list[Math.min(list.length - 1, Math.round(i * step))]);
  }
  return out;
}

export async function planWithVisionVideoAi(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  dramaTitle: string;
  dramaFingerprint?: string;
  episodes: EpisodeItemDto[];
  outros: OutroItemDto[];
  anchors: SentenceAnchorDto[];
  totalDurationSec: number;
  config: PlannerConfig;
  visionQuality?: VisionQualityMode;
  onProgress?: (percent: number, detail: string) => void;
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
    totalDurationSec,
    config,
    visionQuality = "director",
    onProgress,
    signal,
  } = options;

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

  const cleanSilencePool = anchors.filter((a) => a.postSilenceSec >= 0.35);
  const cleanSilenceAnchors = sampleAnchorsEvenly(cleanSilencePool, 140)
    .map((a) => `EP${a.episodeNum}@${a.absEndSec.toFixed(1)}s(sil=${a.postSilenceSec.toFixed(2)}s)`)
    .join(", ");

  let detectedDramaTitle: string | null = null;
  let dramaSummary: string | null = null;
  let reusedDirectorBatches = 0;
  let parsedClips: Array<{
    startAbsSec?: number;
    endAbsSec?: number;
    title?: string;
    openText?: string;
    endText?: string;
    openScore?: number;
    openReason?: string;
    endScore?: number;
    endReason?: string;
    storyArc?: string;
  }> = [];

  if (visionQuality === "director" && episodes.length >= 6) {
    // ===== Stage 1: 分批高清全剧看片（逐批命中缓存则直接跳过抽帧与 LLM 调用） =====
    const epsPerBatch = 6;
    const framesPerEpisode = episodes.length <= 18 ? 8 : 6;
    const totalBatches = Math.ceil(episodes.length / epsPerBatch);

    const batchSummaries: string[] = [];
    const batchHooks: string[] = [];

    for (let i = 0; i < totalBatches; i++) {
      if (signal?.aborted) throw new Error("TASK_CANCELLED");
      const epSlice = episodes.slice(i * epsPerBatch, (i + 1) * epsPerBatch);
      const rangeLabel = `EP${epSlice[0].episodeNum}–EP${epSlice[epSlice.length - 1].episodeNum}`;

      // Check per-batch checkpoint cache first!
      const cached = dramaFingerprint
        ? loadCachedDirectorBatch(dramaFingerprint, model, rangeLabel)
        : null;
      if (cached) {
        reusedDirectorBatches++;
        if (!detectedDramaTitle && cached.detectedTitle) {
          detectedDramaTitle = cached.detectedTitle;
        }
        if (cached.summary) {
          batchSummaries.push(`[${rangeLabel}] ${cached.summary}`);
        }
        batchHooks.push(...cached.hooks);
        onProgress?.(
          Math.round(((i + 1) / totalBatches) * 66),
          `⚡ 断点缓存复用 ${i + 1}/${totalBatches}（${rangeLabel}，免重抽帧与 0 Token）`,
        );
        continue;
      }

      const [b] = await buildDirectorEpisodeBatches({
        episodes: epSlice,
        episodesPerBatch: epsPerBatch,
        framesPerEpisode,
        signal,
        onProgress: (pct, detail) =>
          onProgress?.(
            Math.round(((i + (pct / 100) * 0.5) / totalBatches) * 66),
            `${detail}（批次 ${i + 1}/${totalBatches}）`,
          ),
      });

      onProgress?.(
        Math.round(((i + 0.6) / totalBatches) * 66),
        `导演高清看片 ${i + 1}/${totalBatches}（${rangeLabel}）…`,
      );

      const batchPrompt = [
        `你是资深短剧导演（精通中文与英文短剧）。请观看 ${b.episodeRangeLabel} 的高清 4×3 分镜故事板，直接读出画面烧录字幕与人物动作冲突：`,
        `网格时间对照：${b.frameTableText}`,
        `只输出严格 JSON：`,
        `{"detectedTitle":"若画面水印/片头可见真实剧名则填写否则空串","summary":"40字内中文概括本段剧情冲突","opens":[{"absSec":18.5,"quote":"画面烧录原台词","score":9.2,"reason":"10字内中文冲突理由"}],"ends":[{"absSec":192.4,"quote":"画面烧录原台词","score":9.4,"reason":"10字内中文悬念理由"}]}`,
        `每段挑出最强的 4-5 个 opens 和 4-5 个 ends，原台词务必按画面真实可见语言逐字摘录，绝不编造。`,
      ].join("\n");

      try {
        const raw = await aiChatCompletionText({
          baseUrl,
          apiKey,
          model,
          temperature: 0.2,
          maxTokens: 10000,
          responseFormatJson: true,
          telemetry: { workflowKind: "series", taskKind: "vision_storyboard" },
          messages: [
            { role: "system", content: "You are a multimodal short-drama analyst. Output compact strict JSON only, no long reasoning." },
            {
              role: "user",
              content: [
                { type: "text", text: batchPrompt },
                ...b.sheets.map((s) => ({
                  type: "image_url",
                  image_url: { url: s.dataUrl },
                })),
              ],
            },
          ],
          signal,
        });
        const bp = extractFirstJsonObject<{
          detectedTitle?: string;
          summary?: string;
          opens?: Array<{ absSec?: number; quote?: string; score?: number; reason?: string }>;
          ends?: Array<{ absSec?: number; quote?: string; score?: number; reason?: string }>;
        }>(raw);

        const thisDetected = bp.detectedTitle?.trim() || null;
        const thisSummary = bp.summary?.trim() || null;
        const thisHooks: string[] = [];

        if (!detectedDramaTitle && thisDetected) {
          detectedDramaTitle = thisDetected;
        }
        if (thisSummary) {
          batchSummaries.push(`[${rangeLabel}] ${thisSummary}`);
        }
        for (const o of bp.opens ?? []) {
          const sec = parseFlexSec(o.absSec);
          if (Number.isFinite(sec)) {
            thisHooks.push(
              `OPEN@${sec.toFixed(1)}s(${o.score ?? 8.5}分): "${(o.quote ?? "").slice(0, 46)}" | ${o.reason ?? ""}`,
            );
          }
        }
        for (const e of bp.ends ?? []) {
          const sec = parseFlexSec(e.absSec);
          if (Number.isFinite(sec)) {
            thisHooks.push(
              `END@${sec.toFixed(1)}s(${e.score ?? 8.5}分): "${(e.quote ?? "").slice(0, 46)}" | ${e.reason ?? ""}`,
            );
          }
        }
        batchHooks.push(...thisHooks);

        if (dramaFingerprint) {
          saveCachedDirectorBatch(dramaFingerprint, model, rangeLabel, {
            episodeRangeLabel: rangeLabel,
            detectedTitle: thisDetected,
            summary: thisSummary,
            hooks: thisHooks,
          });
        }
      } catch (err) {
        if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
        // Propagate hard failure if zero batches succeeded; otherwise allow partial progress to fail fast cleanly
        throw err;
      }
    }

    // ===== Stage 2: 汇总全剧钩子池做全局导演排片 =====
    onProgress?.(70, `汇总全剧 ${batchHooks.length} 个视觉高光钩子，编排 ${config.clipCount} 条方案…`);
    const synthPrompt = [
      `你是顶级短剧投流剪辑总监。已完成《${detectedDramaTitle || dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）全部 ${episodes.length} 集的高清视觉精读：`,
      `分段剧情：\n${batchSummaries.join("\n")}`,
      `全剧视觉高光与悬念钩子池：\n${batchHooks.join("\n")}`,
      `本地人声真静音断口参考（结尾请优先落到 sil>=0.35s 附近）：\n${cleanSilenceAnchors}`,
      `请编排 ${config.clipCount} 条推广成片方案，严格满足：`,
      `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
      `2. 每条正片跨度 (endAbsSec - startAbsSec) 必须在 ${minBody}~${maxBody} 秒之间，时长错落分布、起点按时间递增；`,
      `3. 结尾钩子 100% 唯一，同开头最多复用 2 次且绝不绑定相同结尾；`,
      `4. 只输出严格 JSON：{"dramaSummary":"两句话中文总结全剧主线与本次排片策略","clips":[{"startAbsSec":17.5,"endAbsSec":202.0,"title":"8字内中文标题","openText":"画面烧录原台词","endText":"画面烧录原台词","openScore":9.2,"openReason":"12字内中文理由","endScore":9.4,"endReason":"12字内中文理由","storyArc":"14字内中文起承转合"}]}`,
    ].join("\n");

    const synthRaw = await aiChatCompletionText({
      baseUrl,
      apiKey,
      model,
      temperature: 0.25,
      maxTokens: 12000,
      responseFormatJson: true,
      telemetry: { workflowKind: "series", taskKind: "vision_storyboard" },
      messages: [
        { role: "system", content: "You are a senior short-drama director. Output compact strict JSON only, no long reasoning." },
        { role: "user", content: synthPrompt },
      ],
      signal,
    });
    const synthParsed = extractFirstJsonObject<{
      dramaSummary?: string;
      clips?: typeof parsedClips;
    }>(synthRaw);
    dramaSummary = synthParsed.dramaSummary?.trim() || batchSummaries.slice(0, 2).join("；");
    parsedClips = synthParsed.clips ?? [];
  } else {
    // ===== Fast 省流模式：1-4 张概览分镜图单轮直出 =====
    const storyboard = await buildVisionStoryboards({
      episodes,
      totalDurationSec,
      maxSheets: 4,
      signal,
      onProgress: (pct, detail) => onProgress?.(Math.round(pct * 0.55), detail),
    });

    onProgress?.(65, `省流快速模式：已将 ${storyboard.sheets.length} 张全剧分镜发送给 ${model}…`);

    const promptText = [
      `你是顶级短剧视觉剪辑总监（精通中英文短剧）。你正在直接观看《${dramaTitle}》（总长 ${totalDurationSec.toFixed(0)}s）的全剧 4×3 分镜故事板（已跳过 OCR，请直接看画面冲突动作与烧录字幕）。`,
      `分镜网格绝对时间对照表：\n${storyboard.frameTableText}`,
      `本地人声真静音断口参考：\n${cleanSilenceAnchors || "按绝对秒推荐"}`,
      `请挑选 ${config.clipCount} 条推广成片方案：`,
      `1. ${pacingPromptHint(config.pacingStrategy, config.clipCount)}`,
      `2. 正片跨度 (endAbsSec - startAbsSec) 必须在 ${minBody}~${maxBody} 秒之间，错落分布、起点递增；`,
      `3. 结尾 100% 唯一，同开头最多复用 2 次且绝不绑定相同结尾；`,
      `4. 若画面水印/片头可见真实剧名，请写入 detectedTitle；`,
      `5. 只输出严格 JSON：{"detectedTitle":"真实剧名或空串","dramaSummary":"两句话中文总结","clips":[{"startAbsSec":12.5,"endAbsSec":230.4,"title":"8字内中文标题","openText":"画面烧录原台词","endText":"画面烧录原台词","openScore":9.1,"openReason":"12字内中文理由","endScore":9.4,"endReason":"12字内中文理由","storyArc":"14字内中文起承转合"}]}`,
    ].join("\n");

    const runFastVisionCall = async (extraDirective = "") => {
      const rawResp = await aiChatCompletionText({
        baseUrl,
        apiKey,
        model,
        temperature: 0.25,
        maxTokens: 12000,
        responseFormatJson: true,
        telemetry: { workflowKind: "series", taskKind: "vision_storyboard" },
        messages: [
          {
            role: "system",
            content:
              "You are a multimodal short-drama director. Output compact strict JSON only. Every clip MUST use plain numeric seconds for startAbsSec and endAbsSec, and clips array MUST contain the full requested count.",
          },
          {
            role: "user",
            content: [
              { type: "text", text: extraDirective ? `${promptText}\n\n${extraDirective}` : promptText },
              ...storyboard.sheets.map((s) => ({
                type: "image_url",
                image_url: { url: s.dataUrl },
              })),
            ],
          },
        ],
        signal,
      });
      return extractFirstJsonObject<{
        detectedTitle?: string;
        dramaSummary?: string;
        clips?: typeof parsedClips;
      }>(rawResp);
    };

    const parsed = await runFastVisionCall();
    detectedDramaTitle = parsed.detectedTitle?.trim() || null;
    dramaSummary = parsed.dramaSummary?.trim() || null;
    parsedClips = parsed.clips ?? [];

    // If fast mode returned far fewer clips than requested, retry once with strict full-count reminder!
    if (parsedClips.length < Math.ceil(config.clipCount * 0.7)) {
      try {
        const retryParsed = await runFastVisionCall(
          `【重要补全】：上一次只返回了 ${parsedClips.length} 条，本次 clips 数组必须严格输出满 ${config.clipCount} 条不同区间（从全剧前段到后段均匀覆盖，startAbsSec 和 endAbsSec 必须为纯数字秒数，且 endAbsSec - startAbsSec 严格在 ${minBody} 到 ${maxBody} 之间）。`,
        );
        if ((retryParsed.clips?.length ?? 0) > parsedClips.length) {
          parsedClips = retryParsed.clips ?? parsedClips;
          if (!detectedDramaTitle && retryParsed.detectedTitle?.trim()) {
            detectedDramaTitle = retryParsed.detectedTitle.trim();
          }
          if (retryParsed.dramaSummary?.trim()) {
            dramaSummary = retryParsed.dramaSummary.trim();
          }
        }
      } catch {
        // keep initial parsedClips
      }
    }
  }

  // ===== 本地 20ms RMS 人声静音强吸附 =====
  onProgress?.(82, "正在将视觉切点精准吸附至本地 20ms RMS 人声静音边界…");

  const findNearestStartAnchor = (sec: number): SentenceAnchorDto => {
    let best = anchors[0];
    let bestDist = Infinity;
    for (const a of anchors) {
      const d = Math.abs(a.absStartSec - sec);
      if (d < bestDist) {
        bestDist = d;
        best = a;
      }
    }
    return best;
  };

  const findNearestCleanEndAnchor = (
    sec: number,
    startSec: number,
    usedEndIds: Set<string>,
  ): SentenceAnchorDto | null => {
    const inRange = anchors.filter((a) => {
      const dur = a.absEndSec + 0.38 - startSec;
      return dur >= minBody - 2 && dur <= maxBody + 2 && !usedEndIds.has(a.id);
    });
    if (inRange.length === 0) return null;
    inRange.sort((a, b) => {
      const cleanPenaltyA = a.postSilenceSec >= 0.35 ? 0 : 12;
      const cleanPenaltyB = b.postSilenceSec >= 0.35 ? 0 : 12;
      return (
        Math.abs(a.absEndSec - sec) + cleanPenaltyA - (Math.abs(b.absEndSec - sec) + cleanPenaltyB)
      );
    });
    return inRange[0];
  };

  const usedEndIds = new Set<string>();
  const usedEndTexts = new Set<string>();
  const openCounts = new Map<string, number>();

  const validPairs: Array<{
    startAnchor: SentenceAnchorDto;
    endAnchor: SentenceAnchorDto;
    title?: string;
    openTextOverride?: string;
    endTextOverride?: string;
    openScore?: number;
    endScore?: number;
    openReason?: string;
    endReason?: string;
    storyArc?: string;
  }> = [];

  for (const item of parsedClips) {
    const rawStart = parseFlexSec(item.startAbsSec);
    const rawEnd = parseFlexSec(item.endAbsSec);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart + 5) continue;

    const startAnchor = findNearestStartAnchor(rawStart);
    const endAnchor = findNearestCleanEndAnchor(rawEnd, startAnchor.absStartSec, usedEndIds);
    if (!endAnchor) continue;

    const rawOpenTxt = item.openText?.trim() || "";
    const rawEndTxt = item.endText?.trim() || "";
    const openTxt = isMeaningfulSubtitleText(rawOpenTxt) ? rawOpenTxt : startAnchor.text;
    const endTxt = isMeaningfulSubtitleText(rawEndTxt) ? rawEndTxt : endAnchor.text;
    if (isMeaningfulSubtitleText(rawEndTxt) && usedEndTexts.has(endTxt)) continue;
    if ((openCounts.get(openTxt) ?? 0) >= (config.maxSameOpening ?? 2)) continue;

    usedEndIds.add(endAnchor.id);
    if (isMeaningfulSubtitleText(rawEndTxt)) usedEndTexts.add(endTxt);
    openCounts.set(openTxt, (openCounts.get(openTxt) ?? 0) + 1);
    validPairs.push({
      startAnchor,
      endAnchor,
      title: item.title,
      openTextOverride: openTxt,
      endTextOverride: endTxt,
      openScore: item.openScore,
      endScore: item.endScore,
      openReason: item.openReason,
      endReason: item.endReason,
      storyArc: item.storyArc,
    });
    if (validPairs.length >= config.clipCount) break;
  }

  if (validPairs.length < config.clipCount) {
    const anchorById = new Map(anchors.map((a) => [a.id, a]));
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
      if (sa && ea && !usedEndIds.has(ea.id)) {
        usedEndIds.add(ea.id);
        usedEndTexts.add(ea.text);
        validPairs.push({ startAnchor: sa, endAnchor: ea, title: lr.title });
      }
    }
  }

  validPairs.sort((a, b) => a.startAnchor.absStartSec - b.startAnchor.absStartSec);
  const fallbackRowNumbers: number[] = [];
  const rows = validPairs.map((pair, idx) => {
    const outro = outros.length > 0 ? outros[idx % outros.length] : null;
    const isFallback = !pair.openScore && !pair.openReason && !pair.storyArc;
    if (isFallback) fallbackRowNumbers.push(idx + 1);
    return buildRowFromAnchors({
      no: idx + 1,
      title: pair.title,
      origin: isFallback ? "local_fallback" : "ai_selected",
      openTextOverride: pair.openTextOverride,
      endTextOverride: pair.endTextOverride,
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

  // ===== Stage 3（仅导演精看模式）：对最终 N 个入点/出点做二次抽帧视觉复核 =====
  if (visionQuality === "director" && rows.length > 0) {
    try {
      onProgress?.(90, "导演精看复核：正在对最终入点/出点画面做二次抽帧质检…");
      const grids = await buildCutPointVerifyGrids({
        episodes,
        points: rows.map((r) => ({ no: r.no, openAbsSec: r.startAbsSec, endAbsSec: r.endAbsSec })),
        signal,
      });
      const verifyPrompt = [
        `你正在审核 ${rows.length} 条最终切点的实拍画面（第1张图是全部开头帧，第2张图是全部结尾帧；网格位置：${grids.layoutText}）。`,
        `请逐格真实读出每条开头与结尾画面上的烧录原台词（若画面无字请简要描述画面冲突），并给出客观 1-10 分质检评分与一句中文点评。`,
        `只输出严格 JSON：{"items":[{"no":1,"openQuote":"原字幕","endQuote":"原字幕","openScore":8.8,"endScore":9.1,"endNote":"10字内中文复核评价"}]}`,
      ].join("\n");

      const vRaw = await aiChatCompletionText({
        baseUrl,
        apiKey,
        model,
        temperature: 0.15,
        maxTokens: 10000,
        responseFormatJson: true,
        telemetry: { workflowKind: "series", taskKind: "vision_verify" },
        messages: [
          { role: "system", content: "You verify exact subtitles and visual hooks from contact sheets. Output compact strict JSON only." },
          {
            role: "user",
            content: [
              { type: "text", text: verifyPrompt },
              { type: "image_url", image_url: { url: grids.openGridDataUrl } },
              { type: "image_url", image_url: { url: grids.endGridDataUrl } },
            ],
          },
        ],
        signal,
      });
      const vParsed = extractFirstJsonObject<{
        items?: Array<{
          no?: number;
          openQuote?: string;
          endQuote?: string;
          openScore?: number;
          endScore?: number;
          endNote?: string;
        }>;
      }>(vRaw);

      const usedVerifiedEnds = new Set<string>();
      for (const it of vParsed.items ?? []) {
        const row = rows.find((r) => r.no === it.no);
        if (!row) continue;
        if (it.openQuote?.trim() && it.openQuote.trim().length >= 3) {
          row.openText = it.openQuote.trim();
        }
        if (
          it.endQuote?.trim() &&
          it.endQuote.trim().length >= 3 &&
          !usedVerifiedEnds.has(it.endQuote.trim())
        ) {
          row.endText = it.endQuote.trim();
          usedVerifiedEnds.add(row.endText);
        }
        if (it.openScore !== undefined) {
          row.openScore = clampQualityScore(it.openScore, row.openScore ?? 7.5);
        }
        if (it.endScore !== undefined) {
          row.endScore = clampQualityScore(it.endScore, row.endScore ?? 7.5);
        }
        if (it.endNote?.trim()) {
          row.endReason = `二次视觉复核：${it.endNote.trim()}`;
        }
      }
    } catch {
      // Secondary visual re-verify is best-effort and never blocks delivery
    }
  }

  const enriched = verifyAndEnrichRationales({ rows, anchors, episodes });

  return {
    rows: enriched.rows,
    detectedDramaTitle,
    reusedDirectorBatches,
    aiReadEpisodes: episodes.length,
    fallbackRowNumbers,
    directorReport: {
      detectedTitle: detectedDramaTitle,
      logline: dramaSummary || `《${detectedDramaTitle || dramaTitle}》视觉直看排片总纲`,
      mainPlot: dramaSummary || "",
      characterConflicts: [],
      climaxMap: [],
      pacingRationale: `视觉直看（${visionQuality === "director" ? "导演高清分批精看 + 二次切点复核" : "省流快速"}）已通读 ${episodes.length}/${episodes.length} 集。`,
      topOpenPool: [],
      topEndPool: [],
    },
    aiSummary:
      dramaSummary ||
      `已通过视觉模型 ${model}（${visionQuality === "director" ? "导演高清分批精看 + 二次切点复核" : "省流快速看片"}）完成选点`,
  };
}
