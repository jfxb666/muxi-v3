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
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  fetchImpl?: AiFetchLike;
}): Promise<string> {
  const endpoint = `${options.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const bodyPayload: Record<string, unknown> = {
    model: options.model.trim(),
    temperature: options.temperature ?? 0.3,
    messages: options.messages,
  };
  if (options.maxTokens !== undefined) {
    bodyPayload.max_tokens = options.maxTokens;
  }

  const resp = await aiFetchWithRetry(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey.trim()}`,
      },
      body: JSON.stringify(bodyPayload),
    },
    {
      timeoutMs: options.timeoutMs ?? 90_000,
      maxRetries: options.maxRetries ?? 2,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    },
  );

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new Error(buildFriendlyHttpError(resp.status, errBody));
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const rawContent = data.choices?.[0]?.message?.content;
  if (typeof rawContent === "string") return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent.map((part) => part?.text ?? "").join("\n");
  }
  return "";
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
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error("AI 返回内容不包含可解析的 JSON 对象");
  }
  return JSON.parse(match[0]) as T;
}
