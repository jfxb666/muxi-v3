import { getSecret } from "../services/secret-store";

export interface ProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  defaultModel: string;
  timeoutMs: number;
  maxRetries: number;
}

export function validateBaseUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: `无效的 URL: ${rawUrl}` };
  }
  if (url.protocol !== "https:") {
    const isLocalhost = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (!(url.protocol === "http:" && isLocalhost)) {
      return { ok: false, error: "非本地 endpoint 必须使用 HTTPS" };
    }
  }
  const host = url.hostname;
  const privatePatterns = [/^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^169\.254\./, /^0\./];
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".local");
  if (!isLocal && privatePatterns.some((p) => p.test(host))) {
    return { ok: false, error: `禁止使用内网地址: ${host}` };
  }
  return { ok: true, url };
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface ChatResult {
  ok: boolean;
  content: string;
  httpStatus: number;
  errorCode?: string;
  errorSummary?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface ProviderModelInfo {
  id: string;
  name: string;
}

export interface ListModelsResult {
  ok: boolean;
  models: ProviderModelInfo[];
  httpStatus: number;
  latencyMs: number;
  modelsSupported: boolean;
  errorCode?: string;
  errorSummary?: string;
}

export function classifyHttpError(status: number, body: string): { code: string; summary: string } {
  const excerpt = body.slice(0, 300);
  if (status === 401 || status === 403) return { code: "auth_failed", summary: `鉴权失败（HTTP ${status}）：${excerpt}` };
  if (status === 404) return { code: "endpoint_unsupported", summary: `endpoint 不支持（HTTP 404）：${excerpt}` };
  if (status === 429) return { code: "rate_limited", summary: `请求被限流（HTTP 429）：${excerpt}` };
  if (status >= 500) return { code: "upstream_error", summary: `上游服务错误（HTTP ${status}）：${excerpt}` };
  return { code: "http_error", summary: `请求失败（HTTP ${status}）：${excerpt}` };
}

function authHeaders(apiKey: string): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
}

export async function listModels(provider: ProviderConfig): Promise<ListModelsResult> {
  const started = Date.now();
  const urlCheck = validateBaseUrl(provider.baseUrl);
  if (!urlCheck.ok) {
    return { ok: false, models: [], httpStatus: 0, latencyMs: 0, modelsSupported: false, errorCode: "invalid_url", errorSummary: urlCheck.error };
  }
  const apiKey = getSecret(provider.id);
  if (!apiKey) {
    return { ok: false, models: [], httpStatus: 0, latencyMs: 0, modelsSupported: false, errorCode: "missing_key", errorSummary: `Provider ${provider.displayName} 未配置 API Key` };
  }

  const endpoint = urlCheck.url.pathname.replace(/\/+$/, "") + "/models";
  const requestUrl = urlCheck.url.origin + endpoint;
  let lastError = "";
  for (let attempt = 0; attempt <= Math.min(provider.maxRetries, 2); attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), provider.timeoutMs);
    try {
      const response = await fetch(requestUrl, { method: "GET", headers: authHeaders(apiKey), signal: controller.signal });
      clearTimeout(timer);
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const classified = classifyHttpError(response.status, text);
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return {
            ok: false, models: [], httpStatus: response.status, latencyMs,
            modelsSupported: response.status !== 404, errorCode: classified.code, errorSummary: classified.summary,
          };
        }
        lastError = classified.summary;
        continue;
      }
      const data = (await response.json().catch(() => null)) as
        | { data?: Array<{ id?: string; name?: string }>; models?: Array<{ id?: string; name?: string }> }
        | null;
      const rawModels = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : null;
      if (!rawModels) {
        return {
          ok: false, models: [], httpStatus: response.status, latencyMs, modelsSupported: true,
          errorCode: "invalid_response", errorSummary: "模型列表响应结构不符合 OpenAI /models 约定",
        };
      }
      const seen = new Set<string>();
      const models: ProviderModelInfo[] = [];
      for (const item of rawModels) {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({ id, name: (item.name || id).trim() });
      }
      return { ok: true, models, httpStatus: response.status, latencyMs, modelsSupported: true };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err.message : String(err);
      if (lastError === "This operation was aborted") lastError = `请求超时 (${provider.timeoutMs}ms)`;
    }
  }
  return { ok: false, models: [], httpStatus: 0, latencyMs: Date.now() - started, modelsSupported: false, errorCode: "network_error", errorSummary: lastError };
}

export async function chatCompletion(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: { temperature?: number; maxTokens?: number; jsonMode?: boolean } = {}
): Promise<ChatResult> {
  const urlCheck = validateBaseUrl(provider.baseUrl);
  if (!urlCheck.ok) {
    return { ok: false, content: "", httpStatus: 0, errorSummary: urlCheck.error };
  }

  const apiKey = getSecret(provider.id);
  if (!apiKey) {
    return { ok: false, content: "", httpStatus: 0, errorSummary: `Provider ${provider.displayName} 未配置 API Key` };
  }

  const endpoint = urlCheck.url.pathname.replace(/\/+$/, "") + "/chat/completions";
  const requestUrl = urlCheck.url.origin + endpoint;

  const body: Record<string, unknown> = {
    model: provider.defaultModel,
    messages,
    temperature: options.temperature ?? 0.7,
  };
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (options.jsonMode) body.response_format = { type: "json_object" };

  let lastError = "";
  let lastErrorCode = "network_error";
  for (let attempt = 0; attempt <= provider.maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), provider.timeoutMs);
    try {
      const response = await fetch(requestUrl, {
        method: "POST",
        headers: authHeaders(apiKey),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        lastError = `HTTP ${response.status}: ${text.slice(0, 200)}`;
        lastErrorCode = classifyHttpError(response.status, text).code;
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return { ok: false, content: "", httpStatus: response.status, errorCode: lastErrorCode, errorSummary: lastError };
        }
        continue;
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content ?? "";
      return {
        ok: true,
        content,
        httpStatus: response.status,
        usage: {
          promptTokens: data.usage?.prompt_tokens,
          completionTokens: data.usage?.completion_tokens,
        },
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err.message : String(err);
      if (lastError === "This operation was aborted") lastError = `请求超时 (${provider.timeoutMs}ms)`;
    }
  }

  return { ok: false, content: "", httpStatus: 0, errorCode: lastErrorCode, errorSummary: lastError };
}
