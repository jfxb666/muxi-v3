/**
 * AiGateway（云端模型统一请求接缝）：
 * 收敛所有 OpenAI 兼容 HTTP 通信（模型列表拉取、视觉能力探测、两阶段文本思考、视觉分镜直看），
 * 统一提供超时保护、429/5xx 指数退避重试、友好中文错误翻译与零全局污染的测试注入接缝。
 */

export type AiFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let defaultFetchOverride: AiFetchLike | null = null;
let defaultRetryDelayOverrideMs: number | null = null;

/**
 * 测试专用接缝：允许 Vitest 注入录制级假响应并跳过退避等待，严禁在生产代码中调用。
 */
export function setAiGatewayTestTransport(
  fetchImpl: AiFetchLike | null,
  retryBaseDelayMs?: number | null,
): void {
  defaultFetchOverride = fetchImpl;
  defaultRetryDelayOverrideMs = retryBaseDelayMs ?? null;
}

export interface AiSessionTokenStats {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

const sessionTokenStats: AiSessionTokenStats = {
  calls: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
};

export function getAiSessionTokenStats(): AiSessionTokenStats {
  return { ...sessionTokenStats };
}

export function resetAiSessionTokenStats(): void {
  sessionTokenStats.calls = 0;
  sessionTokenStats.promptTokens = 0;
  sessionTokenStats.completionTokens = 0;
  sessionTokenStats.totalTokens = 0;
}

export interface AiGatewayRequestOptions {
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function resolveFetch(explicit?: AiFetchLike): AiFetchLike {
  return explicit ?? defaultFetchOverride ?? globalThis.fetch;
}

function buildFriendlyHttpError(status: number, bodySnippet: string): string {
  const detail = bodySnippet.replace(/\s+/g, " ").trim().slice(0, 160);
  if (status === 401) {
    return `API Key 无效或已过期 (HTTP 401)${detail ? `：${detail}` : ""}`;
  }
  if (status === 402) {
    return `账号余额不足或套餐已耗尽 (HTTP 402)${detail ? `：${detail}` : ""}`;
  }
  if (status === 404) {
    return `接口地址或模型名称不存在 (HTTP 404)${detail ? `：${detail}` : ""}`;
  }
  if (status === 429) {
    return `接口触发限流 (HTTP 429，已自动重试仍受限)${detail ? `：${detail}` : ""}`;
  }
  return `AI 接口返回 HTTP ${status}${detail ? `：${detail}` : ""}`;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("TASK_CANCELLED"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("TASK_CANCELLED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
  fetchFn: AiFetchLike,
): Promise<Response> {
  if (callerSignal?.aborted) {
    throw new Error("TASK_CANCELLED");
  }
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (callerSignal?.aborted) {
      throw new Error("TASK_CANCELLED");
    }
    if (timedOut) {
      throw new Error(
        `AI 接口响应超时（已等待 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或切换更快模型`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

export async function aiFetchWithRetry(
  url: string,
  init: RequestInit,
  options: AiGatewayRequestOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseDelayMs =
    options.retryBaseDelayMs ?? defaultRetryDelayOverrideMs ?? 600;
  const fetchFn = resolveFetch(options.fetchImpl);

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetchWithTimeout(url, init, timeoutMs, options.signal, fetchFn);
      if (resp.ok || !RETRYABLE_STATUS.has(resp.status) || attempt === maxRetries) {
        return resp;
      }
      await sleepWithSignal(retryBaseDelayMs * Math.pow(2, attempt), options.signal);
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") {
        throw err;
      }
      lastError = err;
      if (attempt === maxRetries) {
        throw err;
      }
      await sleepWithSignal(retryBaseDelayMs * Math.pow(2, attempt), options.signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("AI 接口请求失败");
}

export async function aiChatCompletionText(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<{ role: "system" | "user"; content: unknown }>;
  temperature?: number;
  maxTokens?: number;
  responseFormatJson?: boolean;
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<string> {
  const endpoint = `${options.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  let extraBody: Record<string, unknown> = {};
  if (options.extraBodyJson?.trim()) {
    try {
      const parsed = JSON.parse(options.extraBodyJson.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        extraBody = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore invalid extraBodyJson
    }
  }
  const buildBody = (withResponseFormat: boolean): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      ...extraBody,
      model: options.model.trim(),
      temperature: options.temperature ?? 0.3,
      messages: options.messages,
    };
    if (options.maxTokens !== undefined) {
      payload.max_tokens = options.maxTokens;
    }
    if (withResponseFormat && options.responseFormatJson && payload.response_format === undefined) {
      payload.response_format = { type: "json_object" };
    }
    return payload;
  };

  const doPost = (withResponseFormat: boolean) =>
    aiFetchWithRetry(
      endpoint,
      {
        method: "POST",
        headers: {
          ...(options.customHeaders ?? {}),
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.apiKey.trim()}`,
        },
        body: JSON.stringify(buildBody(withResponseFormat)),
      },
      {
        timeoutMs: options.timeoutMs ?? 90_000,
        maxRetries: options.maxRetries ?? 2,
        signal: options.signal,
        fetchImpl: options.fetchImpl,
      },
    );

  let resp = await doPost(Boolean(options.responseFormatJson));
  // Some OpenAI-compatible relays reject response_format with HTTP 400; retry cleanly without it!
  if (!resp.ok && resp.status === 400 && options.responseFormatJson) {
    resp = await doPost(false);
  }

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new Error(buildFriendlyHttpError(resp.status, errBody));
  }

  const data = (await resp.json()) as {
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ text?: string }> | null;
        reasoning_content?: string | null;
      };
    }>;
  };
  if (data.usage) {
    const pTok = Number(data.usage.prompt_tokens ?? 0) || 0;
    const cTok = Number(data.usage.completion_tokens ?? 0) || 0;
    const tTok = Number(data.usage.total_tokens ?? pTok + cTok) || 0;
    sessionTokenStats.calls += 1;
    sessionTokenStats.promptTokens += pTok;
    sessionTokenStats.completionTokens += cTok;
    sessionTokenStats.totalTokens += tTok;
  }
  const msg = data.choices?.[0]?.message;
  const rawContent = msg?.content;
  if (typeof rawContent === "string" && rawContent.trim().length > 0) return rawContent;
  if (Array.isArray(rawContent)) {
    const joined = rawContent.map((part) => part?.text ?? "").join("\n");
    if (joined.trim().length > 0) return joined;
  }
  if (msg?.reasoning_content && msg.reasoning_content.trim().length > 0) {
    throw new Error(
      `模型思考内容占满输出上限（finish_reason=${data.choices?.[0]?.finish_reason ?? "length"}），未产出正文 JSON，请提高 maxTokens 或切换非截断模型`,
    );
  }
  return "";
}

export interface AiRouteCandidate {
  providerId: string;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  customHeaders?: Record<string, string>;
  extraBodyJson?: string;
  supportsVision: boolean;
}

export interface AiFallbackResult {
  text: string;
  usedProviderId: string;
  usedProviderName: string;
  usedModel: string;
  failoverLogs: string[];
}

/**
 * 带自动故障转移的多提供商调用（对标 Magpie 通道冗余）：
 * 主通道遇 429/402/5xx/超时时自动切换 fallbackChain 中的下一个可用提供商与模型，
 * 并返回完整切换记录写入 RunLedger。
 */
export async function aiChatCompletionWithFallback(options: {
  candidates: AiRouteCandidate[];
  messages: Array<{ role: "system" | "user"; content: unknown }>;
  temperature?: number;
  maxTokens?: number;
  responseFormatJson?: boolean;
  timeoutMs?: number;
  maxRetriesPerCandidate?: number;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<AiFallbackResult> {
  const { candidates } = options;
  if (candidates.length === 0) {
    throw new Error("未配置可用的 AI 提供商与模型");
  }
  const failoverLogs: string[] = [];
  let lastError: unknown = null;

  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx];
    try {
      const text = await aiChatCompletionText({
        baseUrl: c.baseUrl,
        apiKey: c.apiKey,
        model: c.model,
        messages: options.messages,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        responseFormatJson: options.responseFormatJson,
        customHeaders: c.customHeaders,
        extraBodyJson: c.extraBodyJson,
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetriesPerCandidate ?? (idx === 0 ? 1 : 0),
        signal: options.signal,
        fetchImpl: options.fetchImpl,
      });
      return {
        text,
        usedProviderId: c.providerId,
        usedProviderName: c.providerName,
        usedModel: c.model,
        failoverLogs,
      };
    } catch (err) {
      if (err instanceof Error && err.message === "TASK_CANCELLED") throw err;
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const next = candidates[idx + 1];
      if (next) {
        failoverLogs.push(
          `[${c.providerName}/${c.model}] 请求失败（${msg.slice(0, 90)}），已自动故障转移至 [${next.providerName}/${next.model}]`,
        );
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("全部 AI 通道均请求失败");
}

export async function aiProbeEndpoint(options: {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<{ ok: boolean; status: number; bodyText: string; latencyMs: number }> {
  const started = Date.now();
  const resp = await aiFetchWithRetry(
    options.url,
    {
      method: options.method,
      headers: options.headers,
      body: options.body,
    },
    {
      timeoutMs: options.timeoutMs ?? 20_000,
      maxRetries: options.maxRetries ?? 1,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    },
  );
  const latencyMs = Date.now() - started;
  const bodyText = await resp.text().catch(() => "");
  return { ok: resp.ok, status: resp.status, bodyText, latencyMs };
}

export function extractFirstJsonObject<T>(text: string): T {
  // Strip <think>...</think> or <reasoning>...</reasoning> blocks emitted by reasoning models,
  // including truncated unclosed trailing <think>/<reasoning> blocks!
  const stripped = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .replace(/<reasoning>[\s\S]*$/i, "")
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();

  // Fast path: whole cleaned string is JSON
  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    try {
      return JSON.parse(stripped) as T;
    } catch {
      // fall through to balanced brace scanner
    }
  }

  // Balanced JSON object scanner (respects JSON string escapes) — tries candidates from last to first
  // so trailing final answer JSON wins over any prose snippets!
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          candidates.push(stripped.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(candidates[i]) as T;
    } catch {
      // try previous candidate
    }
  }

  const match = stripped.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error("AI 返回内容不包含可解析的 JSON 对象");
  }
  return JSON.parse(match[0]) as T;
}
