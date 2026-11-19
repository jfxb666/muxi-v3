import { z } from "zod";
import { chatCompletion, type ProviderConfig, type ChatMessage } from "./provider-adapter";
import { analysisResponseSchema } from "./schema";
import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "../services/asset-service";

export interface AnalysisRequest {
  projectId: string;
  assetId: string;
  provider: ProviderConfig;
  userHint?: string;
  targetCount: number;
}

export interface AnalysisResult {
  ok: boolean;
  errorSummary?: string;
  summary?: string;
  candidatesCreated?: number;
  rejectedCount?: number;
  httpStatus?: number;
}

function buildPrompt(durationMs: number | null, userHint: string, targetCount: number): ChatMessage[] {
  const system = [
    "你是一名短剧剪辑分析师。根据用户提供的素材元数据，提出可能有高光价值的片段建议。",
    '你必须只返回 JSON，格式：{"summary": "剧情摘要（不超过200字）", "candidates": [{"startMs": 数字, "endMs": 数字, "reason": "推荐理由", "confidence": "high|medium|low", "riskFlags": ["风险标签"]}]}',
    `候选数量建议 ${targetCount} 条，不超过 20 条。片段时长应在 30-90 秒。`,
    "注意：你无法直接观看视频，只能根据时间线结构和用户提示推测，因此 confidence 应保守标注。",
  ].join("\n");

  const userParts = [
    `素材总时长：${durationMs !== null ? `${Math.round(durationMs / 1000)} 秒` : "未知"}`,
    userHint ? `用户补充说明：${userHint}` : "",
    `请提出 ${targetCount} 个高光候选片段。`,
  ].filter(Boolean);

  return [
    { role: "system", content: system },
    { role: "user", content: userParts.join("\n") },
  ];
}

export async function analyzeAsset(request: AnalysisRequest): Promise<AnalysisResult> {
  const db = getDatabase();
  const asset = getAssetById(request.assetId);
  if (!asset) return { ok: false, errorSummary: "素材不存在" };
  if (asset.project_id !== request.projectId) return { ok: false, errorSummary: "素材不属于该项目" };
  if (asset.availability_status !== "available") return { ok: false, errorSummary: `素材不可用: ${asset.availability_status}` };

  const messages = buildPrompt(asset.duration_ms, request.userHint || "", request.targetCount);
  const result = await chatCompletion(request.provider, messages, { jsonMode: true, temperature: 0.6 });

  if (!result.ok) {
    return { ok: false, errorSummary: result.errorSummary, httpStatus: result.httpStatus };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.content);
  } catch {
    return { ok: false, errorSummary: `模型返回非 JSON 内容: ${result.content.slice(0, 120)}`, httpStatus: result.httpStatus };
  }

  const validated = analysisResponseSchema.safeParse(parsed);
  if (!validated.success) {
    const issues = validated.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { ok: false, errorSummary: `模型输出 Schema 校验失败: ${issues}`, httpStatus: result.httpStatus };
  }

  let created = 0;
  let rejected = 0;
  const durationMs = asset.duration_ms;

  for (const candidate of validated.data.candidates) {
    const boundaryValid =
      candidate.endMs > candidate.startMs &&
      candidate.startMs >= 0 &&
      (durationMs === null || candidate.endMs <= durationMs);

    if (!boundaryValid) {
      rejected++;
      continue;
    }

    db.prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, risk_flags, confidence, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai')"
    ).run(
      randomUUID(),
      request.assetId,
      request.projectId,
      candidate.startMs,
      candidate.endMs,
      candidate.reason,
      JSON.stringify(candidate.riskFlags),
      candidate.confidence
    );
    created++;
  }

  return {
    ok: true,
    summary: validated.data.summary,
    candidatesCreated: created,
    rejectedCount: rejected,
    httpStatus: result.httpStatus,
  };
}

export function buildRequestPreview(provider: ProviderConfig, userHint: string): {
  providerName: string;
  model: string;
  purpose: string;
  fields: Array<{ name: string; included: boolean; note: string }>;
} {
  return {
    providerName: provider.displayName,
    model: provider.defaultModel,
    purpose: "短剧高光片段分析（结构化文本元数据）",
    fields: [
      { name: "素材总时长", included: true, note: "数字（秒）" },
      { name: "用户提示词", included: !!userHint, note: userHint ? `${userHint.length} 字` : "未填写" },
      { name: "视频/音频二进制", included: false, note: "始终不上传" },
      { name: "文件路径", included: false, note: "不上传" },
      { name: "工程文件", included: false, note: "不上传" },
    ],
  };
}
