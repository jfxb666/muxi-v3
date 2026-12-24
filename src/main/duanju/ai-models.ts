import type {
  AiCapabilityKind,
  AiModelInfoDto,
  FetchAiModelsResultDto,
} from "../../shared/duanju-ipc";
import { aiProbeEndpoint, type AiFetchLike } from "./ai-gateway";

/**
 * 16x16 纯色极简 PNG（约 90 字节），用于低成本实测 API 接口是否真正支持多模态图像/视频帧输入。
 */
const TINY_PROBE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFUlEQVR4nGP4z8BAEmIY1TCqYQQAAAwAA/8h7r2CAAAAAElFTkSuQmCC";

const NON_CHAT_MODEL_RE =
  /(embed|embedding|whisper|tts|audio-transcri|dall-e|imagen|flux|midjourney|rerank|moderation|bge-|text-similarity|speech|sora|veo|wanx-v|cogvideo)/i;

const VIDEO_NATIVE_RE =
  /(gemini-1\.5|gemini-2|gemini-3|gemini-flash|gemini-pro|qwen[\d.]*-?vl|qwen[\d.]*-?omni|doubao[-_]?1[-._]?5[-_]?vision|doubao[-_]?seed|doubao[-_]?vision|glm-4v|glm-4\.5v|internvl|minicpm-v|kimi-vl|step-1\.5v)/i;

const VISION_FRAMES_RE =
  /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|o4-mini|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|kimi-latest|moonshot-v1.*vision|vision|vl\b|step-1v|yi-vision|grok-2-vision|pixtral|llama-3\.2.*vision|llama-4)/i;

const REASONING_RE =
  /(deepseek-reasoner|deepseek-r1|\br1\b|\bo1\b|\bo3\b|\bo4\b|qwq|thinking|reasoner|qwen3-235b|qwen3-32b)/i;

export function classifyAiModel(modelId: string): AiModelInfoDto {
  const id = modelId.trim();
  const isVideoNative = VIDEO_NATIVE_RE.test(id);
  const isVisionFrames = !isVideoNative && VISION_FRAMES_RE.test(id);
  const isReasoning = REASONING_RE.test(id);

  if (isVideoNative) {
    return {
      id,
      capability: "video_native",
      capabilityLabel: "视频/画面直看（免 OCR）",
      supportsVideo: true,
      supportsVision: true,
      supportsReasoning: isReasoning || /gemini-2\.5|gemini-3|seed/i.test(id),
      recommendedReason: "支持直接看分镜画面与烧录字幕，自动跳过本地 OCR，最适合短剧剪辑",
    };
  }

  if (isVisionFrames) {
    return {
      id,
      capability: "vision_frames",
      capabilityLabel: "视觉分镜直看（免 OCR）",
      supportsVideo: false,
      supportsVision: true,
      supportsReasoning: isReasoning,
      recommendedReason: "支持直接看关键帧画面识别动作冲突与烧录台词，无需本地 OCR",
    };
  }

  if (isReasoning) {
    return {
      id,
      capability: "text_reasoning",
      capabilityLabel: "深度推理（OCR+思考链）",
      supportsVideo: false,
      supportsVision: false,
      supportsReasoning: true,
      recommendedReason: "擅长深度拆解人物关系与反转悬念，配合本地 OCR+人声静音精准选点",
    };
  }

  return {
    id,
    capability: "text_chat",
    capabilityLabel: "文本剧情选点（OCR+AI）",
    supportsVideo: false,
    supportsVision: false,
    supportsReasoning: false,
    recommendedReason: "高性价比剧情理解，配合两阶段思考链与本地静音卡点稳定出片",
  };
}

function capabilityPriority(cap: AiCapabilityKind): number {
  switch (cap) {
    case "video_native":
      return 0;
    case "vision_frames":
      return 1;
    case "text_reasoning":
      return 2;
    default:
      return 3;
  }
}

/**
 * 向 OpenAI 兼容接口 GET /models 拉取当前 Key 可用的模型清单，自动按视频理解能力排序。
 */
export async function fetchAvailableAiModels(options: {
  baseUrl: string;
  apiKey: string;
  customHeaders?: Record<string, string>;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<FetchAiModelsResultDto> {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = options.apiKey.trim();
  if (!baseUrl) {
    return { ok: false, models: [], recommendedModelId: null, message: "请先填写接口地址" };
  }
  if (!apiKey) {
    return { ok: false, models: [], recommendedModelId: null, message: "请先粘贴 API Key 再获取模型列表" };
  }

  try {
    const resp = await aiProbeEndpoint({
      url: `${baseUrl}/models`,
      method: "GET",
      headers: {
        ...(options.customHeaders ?? {}),
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      timeoutMs: 20_000,
      maxRetries: 1,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });

    if (!resp.ok) {
      return {
        ok: false,
        models: [],
        recommendedModelId: null,
        message: `拉取模型失败 (HTTP ${resp.status}): ${resp.bodyText.slice(0, 140)}`,
      };
    }

    const raw = JSON.parse(resp.bodyText || "{}") as {
      data?: Array<{ id?: string; name?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };

    const items = raw.data ?? raw.models ?? [];
    const uniqueIds = new Set<string>();
    for (const item of items) {
      const rawId = (item.id || item.name || "").trim().replace(/^models\//, "");
      if (!rawId) continue;
      if (NON_CHAT_MODEL_RE.test(rawId)) continue;
      uniqueIds.add(rawId);
    }

    const models = [...uniqueIds]
      .map((id) => classifyAiModel(id))
      .sort((a, b) => {
        const diff = capabilityPriority(a.capability) - capabilityPriority(b.capability);
        if (diff !== 0) return diff;
        return a.id.localeCompare(b.id);
      });

    if (models.length === 0) {
      return {
        ok: false,
        models: [],
        recommendedModelId: null,
        message: "接口返回为空，请手动输入模型名称",
      };
    }

    const visionCount = models.filter((m) => m.supportsVision).length;
    const recommendedModelId = models[0]?.id ?? null;

    return {
      ok: true,
      models,
      recommendedModelId,
      message:
        visionCount > 0
          ? `已获取 ${models.length} 个模型（其中 ${visionCount} 个支持视觉直看免 OCR，已置顶推荐）`
          : `已获取 ${models.length} 个文本模型（将使用两阶段深度剧情思考 + 本地静音卡点）`,
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      recommendedModelId: null,
      message: `拉取模型异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * 实测当前接口 + 模型是否真正接受多模态图像输入（防止中转站同名模型实际屏蔽视觉参数）。
 */
export async function probeModelVisionSupport(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  customHeaders?: Record<string, string>;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<{ ok: boolean; visionSupported: boolean; latencyMs: number; detail: string }> {
  const endpoint = `${options.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const started = Date.now();
  try {
    const resp = await aiProbeEndpoint({
      url: endpoint,
      method: "POST",
      headers: {
        ...(options.customHeaders ?? {}),
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: options.model.trim(),
        max_tokens: 8,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "回复OK" },
              {
                type: "image_url",
                image_url: { url: `data:image/png;base64,${TINY_PROBE_PNG_BASE64}` },
              },
            ],
          },
        ],
      }),
      timeoutMs: 20_000,
      maxRetries: 0,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
    const latencyMs = resp.latencyMs;
    if (resp.ok) {
      return {
        ok: true,
        visionSupported: true,
        latencyMs,
        detail: "实测支持视频画面直看（可跳过 OCR）",
      };
    }
    // Vision rejected (400/422) is expected for text-only endpoints
    if (resp.status === 400 || resp.status === 422) {
      return {
        ok: true,
        visionSupported: false,
        latencyMs,
        detail: "该接口仅接受文本输入（将走 OCR + 深度思考模式）",
      };
    }
    return {
      ok: false,
      visionSupported: false,
      latencyMs,
      detail: `HTTP ${resp.status}: ${resp.bodyText.slice(0, 120)}`,
    };
  } catch (err) {
    return {
      ok: false,
      visionSupported: false,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
