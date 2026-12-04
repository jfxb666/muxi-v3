import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { chatCompletion, type ProviderConfig, type ChatMessage } from "./provider-adapter";
import { analysisResponseSchema } from "./schema";
import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "../services/asset-service";
import { persistModelStoryGraph } from "../services/story-knowledge-service";
import { getProjectById } from "../services/project-service";
import { ensureSceneEvidence, listEvidenceForAsset, type EvidenceRow } from "../services/evidence-service";
import { classifyCandidateEvidence, type SceneRef } from "./evidence-logic";
import { getProviderById } from "../services/provider-service";
import { computeActualCost, estimateCostRange, estimateRequestTokens, estimateTokensFromChars } from "./cost-estimate";

export interface AnalysisRequest {
  projectId: string;
  assetId: string;
  provider: ProviderConfig;
  userHint?: string;
  targetCount: number;
  workflowRunId?: string;
  workflowSourceFingerprint?: string;
  workflowConfigHash?: string;
  includeVisualEvidence?: boolean;
}

export interface AnalysisResult {
  ok: boolean;
  errorSummary?: string;
  summary?: string;
  candidatesCreated?: number;
  evidencedCount?: number;
  inferredCount?: number;
  sceneCount?: number;
  transcriptCount?: number;
  transcriptTruncated?: boolean;
  rejectedCount?: number;
  warning?: string;
  httpStatus?: number;
  inputTokens?: number;
  outputTokens?: number;
  usageEstimated?: boolean;
  estimatedCostUsd?: number;
  analysisRunId?: string;
  visualFrameCount?: number;
  storyGraphCounts?: { entities: number; events: number; relations: number; eventLinks: number; threads: number };
}

const PROMPT_VERSION = "analysis-v4-story-graph-multimodal";
const MAX_VISUAL_FRAMES = 8;
const MAX_VISUAL_FRAME_BYTES = 512 * 1024;
const MAX_VISUAL_TOTAL_BYTES = 3 * 1024 * 1024;
const MAX_PROMPT_SCENES = 120;
const MAX_PROMPT_TRANSCRIPTS = 160;
const MAX_TRANSCRIPT_CHARS = 16_000;

interface TranscriptRef {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
}

interface VisualFrameAttachment {
  sceneIndex: number;
  startMs: number;
  endMs: number;
  dataUrl: string;
  label: string;
}

async function loadVisualFrames(
  projectId: string,
  assetId: string,
  rows: EvidenceRow[]
): Promise<{ frames: VisualFrameAttachment[]; warning?: string }> {
  const project = getProjectById(projectId);
  if (!project) throw new Error("项目不存在，无法读取本地关键帧");
  const frameRoot = path.resolve(project.root_path, "analysis", "frames", assetId);
  let realFrameRoot: string;
  try { realFrameRoot = await fs.promises.realpath(frameRoot); }
  catch { return { frames: [], warning: "本地关键帧目录不存在，请先完成场景切分" }; }
  const availableFrames = rows.filter((row) => row.frame_path);
  const selectedIndices = availableFrames.length <= MAX_VISUAL_FRAMES
    ? availableFrames.map((_, index) => index)
    : Array.from({ length: MAX_VISUAL_FRAMES }, (_, index) => Math.round(index * (availableFrames.length - 1) / (MAX_VISUAL_FRAMES - 1)));
  const candidates = selectedIndices.map((index) => availableFrames[index]);
  const frames: VisualFrameAttachment[] = [];
  let totalBytes = 0;
  let skipped = 0;
  for (let index = 0; index < candidates.length; index++) {
    const row = candidates[index];
    let framePath: string;
    try { framePath = await fs.promises.realpath(path.resolve(row.frame_path!)); }
    catch { skipped++; continue; }
    const relative = path.relative(realFrameRoot, framePath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      skipped++;
      continue;
    }
    try {
      const stat = await fs.promises.stat(framePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VISUAL_FRAME_BYTES ||
          totalBytes + stat.size > MAX_VISUAL_TOTAL_BYTES) {
        skipped++;
        continue;
      }
      const bytes = await fs.promises.readFile(framePath);
      const extension = path.extname(framePath).toLowerCase();
      if (![".jpg", ".jpeg", ".png", ".webp"].includes(extension)) { skipped++; continue; }
      const mime = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
      totalBytes += bytes.byteLength;
      frames.push({
        sceneIndex: rows.findIndex((item) => item.id === row.id) + 1,
        startMs: row.start_ms,
        endMs: row.end_ms,
        dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
        label: `关键帧：场景 ${rows.findIndex((item) => item.id === row.id) + 1}，${toTimecode(row.start_ms)}–${toTimecode(row.end_ms)}`,
      });
    } catch {
      skipped++;
    }
  }
  return {
    frames,
    warning: skipped > 0 ? `有 ${skipped} 张关键帧因文件缺失、路径校验或大小限制未发送` : undefined,
  };
}

function toTimecode(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  return `${seconds.toFixed(1)}s`;
}

function buildPrompt(
  durationMs: number | null,
  userHint: string,
  targetCount: number,
  scenes: SceneRef[],
  transcripts: TranscriptRef[],
  visualFrames: VisualFrameAttachment[] = []
): { messages: ChatMessage[]; transcriptTruncated: boolean } {
  const step = Math.max(1, Math.ceil(scenes.length / MAX_PROMPT_SCENES));
  const promptScenes = scenes.filter((_, index) => index % step === 0);
  const sceneLines = promptScenes.map(
    (scene) =>
      `场景 ${scene.index} | ${(scene.startMs / 1000).toFixed(1)}s - ${(scene.endMs / 1000).toFixed(1)}s`
  );
  const transcriptLines: string[] = [];
  let transcriptChars = 0;
  let transcriptTruncated = false;
  for (const transcript of transcripts) {
    if (transcriptLines.length >= MAX_PROMPT_TRANSCRIPTS || transcriptChars >= MAX_TRANSCRIPT_CHARS) {
      transcriptTruncated = true;
      break;
    }
    const line = `对白 ${toTimecode(transcript.startMs)} - ${toTimecode(transcript.endMs)} | ${transcript.text}`;
    transcriptLines.push(line);
    transcriptChars += line.length;
  }

  const system = [
    "你是一名短剧剪辑分析师。根据本地场景切分、ASR 对白、用户提示以及本次明确授权提供的视觉关键帧，提出有证据支持的高光片段建议。",
    '你必须只返回 JSON，包含 summary、candidates、storyGraph 三个字段。storyGraph 包含 entities（key/entityType/name/aliases/description/confidence/sceneIds）、relations（subjectKey/objectKey/relationType/description/confidence/sceneIds）、events（key/title/eventType/description/startMs/endMs/participantKeys/confidence/sceneIds）、eventLinks（fromKey/toKey/linkType/description/confidence/sceneIds）、threads（threadType/title/description/eventKeys/confidence/sceneIds）。字段必须符合当前 Schema。',
    "只输出当前素材有证据支持的内容；不要跨集猜测人物关系或因果。实体 key 和事件 key 在本次响应内唯一。事件时间码必须覆盖原片事件范围，并引用场景编号；事件按原片时间顺序组织。因果/先后关系只能从更早事件指向更晚事件。证据不足时省略，不得编造。",
    `候选数量建议 ${targetCount} 条，不超过 20 条。片段时长应在 30-90 秒。`,
    "每条候选必须引用至少一个与其时间范围重叠的场景编号（sceneIds，整数数组）。无法确定时返回空数组，系统会把它标记为“模型推断”，且禁止进入自动批量生产。",
    visualFrames.length > 0 ? "你会收到按原片时间码标注的本地关键帧图片。请结合画面中的人物、地点、动作、道具、屏幕文字与对白理解剧情；只描述图片真实可见内容，不推断身份或画外事件。" : "你无法直接观看画面；场景切分只提供镜头边界，本地 ASR 可能有错字、漏字或说话人合并，不能把转写当成绝对事实。",
    "不要编造 sceneIds 或对白；所有候选时间码必须落在素材范围内，confidence 应保守标注。",
  ].join("\n");

  const userParts = [
    `素材总时长：${durationMs !== null ? `${Math.round(durationMs / 1000)} 秒` : "未知"}`,
    sceneLines.length > 0
      ? `本地场景切分（只列出镜头边界，不含画面内容）：\n${sceneLines.join("\n")}`
      : "本地场景切分：无（该素材未获得场景证据，所有候选将被标记为模型推断）",
    transcriptLines.length > 0
      ? `本地 ASR 对白（可能包含识别误差，仅供理解剧情；不要上传音频）：\n${transcriptLines.join("\n")}${transcriptTruncated ? "\n（对白过多，已截断）" : ""}`
      : "本地 ASR 对白：无（尚未运行本地转写）",
    visualFrames.length > 0 ? `本次附带 ${visualFrames.length} 张按场景和时间码标注的关键帧图片，请逐张结合画面理解人物、动作、场景和可见文字。` : "本次没有附带图片。",
    userHint ? `用户补充说明：${userHint}` : "",
    `请提出 ${targetCount} 个高光候选片段，并尽可能提取本素材可验证的 storyGraph。候选和剧情事件的时间码必须对应原片。`,
  ].filter(Boolean);

  return {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userParts.join("\n") },
    ],
    transcriptTruncated,
  };
}

export async function analyzeAsset(request: AnalysisRequest): Promise<AnalysisResult> {
  const db = getDatabase();
  const asset = getAssetById(request.assetId);
  if (!asset) return { ok: false, errorSummary: "素材不存在" };
  if (asset.project_id !== request.projectId) return { ok: false, errorSummary: "素材不属于该项目" };
  if (asset.availability_status !== "available") return { ok: false, errorSummary: `素材不可用: ${asset.availability_status}` };

  let sceneWarning: string | undefined;
  try {
    const ensured = await ensureSceneEvidence(request.assetId);
    sceneWarning = ensured.warning;
  } catch (err) {
    sceneWarning = `场景检测失败: ${err instanceof Error ? err.message : String(err)}`;
  }

  const evidenceRows = listEvidenceForAsset(request.assetId, "scene");
  const scenes: SceneRef[] = evidenceRows.map((row: EvidenceRow, index) => ({
    index: index + 1,
    id: row.id,
    startMs: row.start_ms,
    endMs: row.end_ms,
  }));
  const transcripts: TranscriptRef[] = listEvidenceForAsset(request.assetId, "transcript").map((row) => ({
    id: row.id,
    startMs: row.start_ms,
    endMs: row.end_ms,
    text: row.text,
  }));

  if (request.workflowRunId) {
    if (!request.workflowSourceFingerprint || !/^[a-f0-9]{64}$/.test(request.workflowSourceFingerprint) ||
        !request.workflowConfigHash || !/^[a-f0-9]{64}$/.test(request.workflowConfigHash)) {
      return { ok: false, errorSummary: "工作流分析缺少有效的素材来源或配置指纹" };
    }
    const workflow = db.prepare("SELECT project_id FROM workflow_runs WHERE id=?").get(request.workflowRunId) as { project_id: string } | undefined;
    if (!workflow || workflow.project_id !== request.projectId) {
      return { ok: false, errorSummary: "工作流分析记录与当前项目不匹配" };
    }
    const cached = db.prepare(
      `SELECT id,summary,input_tokens,output_tokens,estimated_cost_usd
         FROM analysis_runs
        WHERE workflow_run_id=? AND project_id=? AND asset_id=?
          AND workflow_source_fingerprint=? AND workflow_config_hash=?
          AND provider_id=? AND model=? AND prompt_version=? AND status='completed'
        ORDER BY created_at DESC LIMIT 1`
    ).get(request.workflowRunId,request.projectId,request.assetId,request.workflowSourceFingerprint,request.workflowConfigHash,request.provider.id,request.provider.defaultModel,PROMPT_VERSION) as
      {id:string;summary:string|null;input_tokens:number|null;output_tokens:number|null;estimated_cost_usd:number|null}|undefined;
    if (cached) {
      const candidates = db.prepare("SELECT evidence_status FROM candidates WHERE analysis_run_id=? ORDER BY created_at ASC").all(cached.id) as Array<{evidence_status:string}>;
      if (candidates.length > 0) {
        const countEvidenceOwners = (ownerType: string) => {
          const row = db.prepare(`SELECT COUNT(DISTINCT l.owner_id) AS count
            FROM story_evidence_links l JOIN evidence e ON e.id = l.evidence_id
            WHERE l.project_id = ? AND l.owner_type = ? AND e.asset_id = ?`).get(request.projectId, ownerType, request.assetId) as { count: number };
          return row.count;
        };
        const storyGraphCounts = {
          entities: countEvidenceOwners("entity"),
          events: Number((db.prepare("SELECT COUNT(*) AS count FROM story_events WHERE project_id = ? AND source_asset_id = ?").get(request.projectId, request.assetId) as { count: number }).count),
          relations: countEvidenceOwners("relation"),
          eventLinks: countEvidenceOwners("event_link"),
          threads: countEvidenceOwners("thread"),
        };
        return {
          ok: true,
          analysisRunId: cached.id,
          summary: cached.summary || "",
          candidatesCreated: candidates.length,
          evidencedCount: candidates.filter((candidate) => candidate.evidence_status === "verified").length,
          inferredCount: candidates.filter((candidate) => candidate.evidence_status !== "verified").length,
          sceneCount: scenes.length,
          transcriptCount: transcripts.length,
          visualFrameCount: request.includeVisualEvidence ? Math.min(MAX_VISUAL_FRAMES, evidenceRows.filter((row) => !!row.frame_path).length) : 0,
          storyGraphCounts,
          warning: sceneWarning,
          inputTokens: cached.input_tokens ?? undefined,
          outputTokens: cached.output_tokens ?? undefined,
          estimatedCostUsd: cached.estimated_cost_usd ?? undefined,
        };
      }
    }
  }

  const analysisRunId = randomUUID();
  db.prepare(
    `INSERT INTO analysis_runs
       (id, project_id, asset_id, provider_id, model, prompt_version, status, workflow_run_id, workflow_source_fingerprint, workflow_config_hash)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`
  ).run(
    analysisRunId,request.projectId,request.assetId,request.provider.id,request.provider.defaultModel,PROMPT_VERSION,
    request.workflowRunId ?? null,request.workflowSourceFingerprint ?? null,request.workflowConfigHash ?? null
  );

  let transactionOpen = false;
  try {
    const visualResult = request.includeVisualEvidence
      ? await loadVisualFrames(request.projectId, request.assetId, evidenceRows)
      : { frames: [] as VisualFrameAttachment[] };
    const prompt = buildPrompt(asset.duration_ms, request.userHint || "", request.targetCount, scenes, transcripts, visualResult.frames);
    const messages = prompt.messages;
    const result = await chatCompletion(request.provider, messages, {
      jsonMode: true, temperature: 0.6,
      ...(visualResult.frames.length > 0 ? { images: visualResult.frames.map((frame) => ({ dataUrl: frame.dataUrl, label: frame.label, detail: "low" as const })) } : {}),
    });

    if (!result.ok) {
      db.prepare(
        "UPDATE analysis_runs SET status = 'failed', error_message = ? WHERE id = ? AND status IN ('queued','running')"
      ).run(result.errorSummary ?? "请求失败", analysisRunId);
      return { ok: false, errorSummary: result.errorSummary, httpStatus: result.httpStatus };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.content);
    } catch {
      db.prepare(
        "UPDATE analysis_runs SET status = 'failed', raw_response_excerpt = ?, error_message = '模型返回非 JSON 内容' WHERE id = ? AND status IN ('queued','running')"
      ).run(result.content.slice(0, 2000), analysisRunId);
      return { ok: false, errorSummary: `模型返回非 JSON 内容: ${result.content.slice(0, 120)}`, httpStatus: result.httpStatus };
    }

    const validated = analysisResponseSchema.safeParse(parsed);
    if (!validated.success) {
      const issues = validated.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      db.prepare(
        "UPDATE analysis_runs SET status = 'failed', raw_response_excerpt = ?, error_message = ? WHERE id = ? AND status IN ('queued','running')"
      ).run(result.content.slice(0, 2000), `Schema 校验失败: ${issues}`, analysisRunId);
      return { ok: false, errorSummary: `模型输出 Schema 校验失败: ${issues}`, httpStatus: result.httpStatus };
    }

    let created = 0;
    let rejected = 0;
    let evidenced = 0;
    let inferred = 0;
    const durationMs = asset.duration_ms;

    db.exec("BEGIN IMMEDIATE");
    transactionOpen = true;
    for (const candidate of validated.data.candidates) {
      const boundaryValid =
        candidate.endMs > candidate.startMs &&
        candidate.startMs >= 0 &&
        (durationMs === null || candidate.endMs <= durationMs);

      if (!boundaryValid) {
        rejected++;
        continue;
      }

      const classification = classifyCandidateEvidence(
        candidate.sceneIds,
        scenes,
        candidate.startMs,
        candidate.endMs
      );
      const overlappingTranscriptIds = transcripts
        .filter((transcript) =>
          Math.min(candidate.endMs, transcript.endMs) - Math.max(candidate.startMs, transcript.startMs) >= 200
        )
        .map((transcript) => transcript.id);
      const evidenceIds = Array.from(new Set([
        ...classification.evidenceIds,
        ...overlappingTranscriptIds,
      ]));
      const riskFlags = Array.from(new Set([...candidate.riskFlags, ...classification.issues]));
      if (classification.status === "verified") evidenced++;
      else inferred++;

      db.prepare(
        `INSERT INTO candidates
         (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, evidence_status, analysis_run_id, risk_flags, confidence, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai')`
      ).run(
        randomUUID(),
        request.assetId,
        request.projectId,
        candidate.startMs,
        candidate.endMs,
        candidate.reason,
        JSON.stringify(evidenceIds),
        classification.status,
        analysisRunId,
        JSON.stringify(riskFlags),
        candidate.confidence
      );
      created++;
    }

    const providerRow = getProviderById(request.provider.id);
    const prices = {
      inputPricePerMillion: providerRow?.input_price_per_million ?? null,
      outputPricePerMillion: providerRow?.output_price_per_million ?? null,
    };
    const inputTokens = result.usage?.promptTokens
      ?? (visualResult.frames.length > 0 ? undefined : estimateTokensFromChars(messages.reduce((sum, message) => sum + message.content.length, 0)));
    const outputTokens = result.usage?.completionTokens ?? estimateTokensFromChars(result.content.length);
    const usageEstimated = result.usage?.promptTokens === undefined || result.usage?.completionTokens === undefined;
    const usage = {
      inputTokens,
      outputTokens,
      costUsd: inputTokens === undefined ? null : computeActualCost(inputTokens, outputTokens, prices),
    };

    db.prepare(
      `UPDATE analysis_runs
          SET status = 'completed', summary = ?, raw_response_excerpt = ?,
              input_tokens = ?, output_tokens = ?, estimated_cost_usd = ?
        WHERE id = ? AND status IN ('queued','running')`
    ).run(
      validated.data.summary,
      result.content.slice(0, 2000),
      usage.inputTokens ?? null,
      usage.outputTokens,
      usage.costUsd,
      analysisRunId
    );
    db.exec("COMMIT");
    transactionOpen = false;

    let storyGraphCounts: AnalysisResult["storyGraphCounts"];
    let storyGraphWarning: string | undefined;
    try {
      const graph = validated.data.storyGraph;
      const graphIsEmpty = graph.entities.length + graph.relations.length + graph.events.length +
        graph.eventLinks.length + graph.threads.length === 0;
      if (graphIsEmpty) {
        storyGraphWarning = "模型本次未返回可验证的剧情知识结构；仅生成高光候选，建议补充视觉关键帧或对白证据后重试。";
      }
      const persisted = persistModelStoryGraph({
        projectId: request.projectId,
        sourceAssetId: request.assetId,
        entities: validated.data.storyGraph.entities,
        relations: validated.data.storyGraph.relations,
        events: validated.data.storyGraph.events,
        eventLinks: validated.data.storyGraph.eventLinks,
        threads: validated.data.storyGraph.threads,
        scenes: scenes.map((scene) => ({ index: scene.index, id: scene.id, startMs: scene.startMs, endMs: scene.endMs })),
        transcripts: transcripts.map((transcript) => ({ id: transcript.id, startMs: transcript.startMs, endMs: transcript.endMs })),
      });
      storyGraphCounts = {
        entities: persisted.entitiesCreated,
        events: persisted.eventsCreated,
        relations: persisted.relationsCreated,
        eventLinks: persisted.eventLinksCreated,
        threads: persisted.threadsCreated,
      };
    } catch (error) {
      storyGraphWarning = `剧情知识结构保存失败：${error instanceof Error ? error.message : String(error)}`;
    }

    return {
      ok: true,
      analysisRunId,
      summary: validated.data.summary,
      candidatesCreated: created,
      evidencedCount: evidenced,
      inferredCount: inferred,
      sceneCount: scenes.length,
      transcriptCount: transcripts.length,
      transcriptTruncated: prompt.transcriptTruncated,
      rejectedCount: rejected,
      warning: [sceneWarning, visualResult.warning, storyGraphWarning].filter(Boolean).join("；") || undefined,
      storyGraphCounts,
      visualFrameCount: visualResult.frames.length,
      httpStatus: result.httpStatus,
      inputTokens: usage.inputTokens ?? undefined,
      outputTokens: usage.outputTokens ?? undefined,
      usageEstimated,
      estimatedCostUsd: usage.costUsd ?? undefined,
    };
  } catch (err) {
    if (transactionOpen) {
      try { db.exec("ROLLBACK"); } catch { /* transaction may already be closed */ }
    }
    const message = err instanceof Error ? err.message : String(err);
    try {
      db.prepare(
        "UPDATE analysis_runs SET status = 'failed', error_message = ? WHERE id = ? AND status IN ('queued','running')"
      ).run(message.slice(0, 500), analysisRunId);
    } catch { /* preserve the original failure for the caller */ }
    return { ok: false, errorSummary: message };
  }
}

export function recoverInterruptedAnalysisRuns(): number {
  const result = getDatabase().prepare(
    `UPDATE analysis_runs
        SET status = 'failed', error_message = '应用重启时识别任务中断，可重新识别'
      WHERE status = 'running'`
  ).run();
  return Number(result.changes);
}

export function buildRequestPreview(provider: ProviderConfig, userHint: string, sceneCount = 0, options: {
  targetCount?: number;
  transcriptCount?: number;
  transcriptChars?: number;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
  includeVisualEvidence?: boolean;
  visualFrameCount?: number;
} = {}): {
  providerName: string;
  model: string;
  purpose: string;
  fields: Array<{ name: string; included: boolean; note: string }>;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsdMin: number | null;
  estimatedCostUsdMax: number | null;
  costNote: string;
  visualFrameCount: number;
} {
  const transcriptCount = options.transcriptCount ?? 0;
  const promptChars = 600
    + sceneCount * 45
    + userHint.length
    + (options.targetCount ?? 5) * 40
    + (options.transcriptChars ?? transcriptCount * 60);
  const tokens = estimateRequestTokens(promptChars, options.targetCount ?? 5);
  const cost = estimateCostRange(tokens, {
    inputPricePerMillion: options.inputPricePerMillion ?? null,
    outputPricePerMillion: options.outputPricePerMillion ?? null,
  });
  const visualEnabled = options.includeVisualEvidence === true;
  return {
    providerName: provider.displayName,
    model: provider.defaultModel,
    visualFrameCount: visualEnabled ? Math.min(MAX_VISUAL_FRAMES, options.visualFrameCount ?? 0) : 0,
    purpose: visualEnabled ? "短剧高光分析（文本与本地关键帧图片）" : "短剧高光片段分析（结构化文本元数据）",
    fields: [
      { name: "素材总时长", included: true, note: "数字（秒）" },
      { name: "本地场景切分结果", included: sceneCount > 0, note: sceneCount > 0 ? `${sceneCount} 个场景的时间码` : "暂无场景证据" },
      { name: "本地 ASR 对白", included: transcriptCount > 0, note: transcriptCount > 0 ? `${transcriptCount} 段带时间码文本` : "尚未运行本地转写" },
      { name: "本地关键帧图片", included: visualEnabled && (options.visualFrameCount ?? 0) > 0, note: visualEnabled ? (options.visualFrameCount ? `${Math.min(MAX_VISUAL_FRAMES, options.visualFrameCount)} 张关键帧；仅上传压缩图片，不上传原视频` : "没有可用关键帧；不会发送图片") : "未授权发送图片" },
      { name: "用户提示词", included: !!userHint, note: userHint ? `${userHint.length} 字` : "未填写" },
      { name: "原始视频/音频", included: false, note: "始终不上传" },
      { name: "文件路径", included: false, note: "不上传" },
      { name: "工程文件", included: false, note: "不上传" },
    ],
    estimatedInputTokens: tokens.inputTokens,
    estimatedOutputTokens: tokens.outputTokens,
    estimatedCostUsdMin: visualEnabled ? null : cost?.minUsd ?? null,
    estimatedCostUsdMax: visualEnabled ? null : cost?.maxUsd ?? null,
    costNote: visualEnabled
      ? "图片输入计费取决于模型的视觉 Token 规则；预览不估算图片成本，以 Provider 返回的实际用量为准。"
      : cost
        ? `按已配置单价粗估${cost.missingPrices.length > 0 ? `（${cost.missingPrices.join("、")}，金额偏低）` : ""}，误差约 ±30%`
        : "未设置输入/输出单价，仅估算 token，不显示金额",
  };
}
