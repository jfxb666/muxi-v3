import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { getSecret } from "../services/secret-store";

export interface ProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  defaultModel: string;
  timeoutMs: number;
  maxRetries: number;
}

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
}

export interface ChatImageAttachment {
  dataUrl: string;
  label: string;
  detail?: "low" | "high" | "auto";
}

/** Converts optional local keyframes to the OpenAI-compatible image_url message format. */
export function buildProviderMessages(messages: ChatMessage[], images: ChatImageAttachment[] = []): Array<Record<string, unknown>> {
  const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
  return messages.map((message, index) => {
    if (images.length === 0 || index !== lastUserIndex) return { ...message };
    return {
      ...message,
      content: [
        { type: "text", text: message.content },
        ...images.flatMap((image) => [
          { type: "text", text: image.label },
          { type: "image_url", image_url: { url: image.dataUrl, detail: image.detail ?? "low" } },
        ]),
      ],
    };
  });
}

export interface ChatResult {
  ok: boolean;
  content: string;
  httpStatus: number;
  errorCode?: string;
  errorSummary?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  toolCalls?: ChatToolCall[];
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

interface ResolvedAddress {
  address: string;
  family: number;
}

type ProviderError = Error & { code?: string };

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_RETRIES = 5;
const MAX_TOTAL_REQUEST_MS = 300_000;

function providerError(code: string, message: string): ProviderError {
  const error = new Error(message) as ProviderError;
  error.code = code;
  return error;
}

function normalizeHostname(hostname: string): string {
  let value = hostname.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const zoneIndex = value.indexOf("%");
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

function isLoopbackAddress(host: string): boolean {
  const normalized = normalizeHostname(host);
  if (normalized === "::1" || normalized === "127.0.0.1") return true;
  if (isIP(normalized) === 4) return normalized.startsWith("127.");
  return false;
}

function isLocalhostName(host: string): boolean {
  return host === "localhost" || isLoopbackAddress(host);
}

function parseIpv6(input: string): number[] | null {
  let value = input.toLowerCase();
  const zoneIndex = value.indexOf("%");
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);

  let ipv4Tail: number[] = [];
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split(".").map(Number);
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    value = value.slice(0, lastColon + 1);
  }

  const sections = value.split("::");
  if (sections.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(":").filter((item) => item.length > 0);
    const parsed = groups.map((item) => (/^[0-9a-f]{1,4}$/.test(item) ? Number.parseInt(item, 16) : NaN));
    return parsed.some((item) => !Number.isInteger(item) || item < 0 || item > 0xffff) ? null : parsed;
  };
  const head = parseGroups(sections[0] ?? "");
  if (!head) return null;
  const rest = sections.length === 2 ? parseGroups(sections[1] ?? "") : [];
  if (!rest) return null;

  if (sections.length === 2) {
    const total = head.length + rest.length + ipv4Tail.length;
    if (total > 7) return null;
    return [...head, ...new Array(8 - total).fill(0), ...rest, ...ipv4Tail];
  }
  if (head.length + ipv4Tail.length !== 8) return null;
  return [...head, ...ipv4Tail];
}

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113);
}

function isBlockedIpv6(host: string): boolean {
  const normalized = normalizeHostname(host);
  const groups = parseIpv6(normalized);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  if (groups.every((item) => item === 0)) return true;
  if (groups.slice(0, 7).every((item) => item === 0) && g7 === 1) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x2001 && g1 <= 0x01ff) return true;
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true;
  if (g0 === 0x2002) return true;

  const mappedV4 = (high: number, low: number): string => `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isBlockedIpv4(mappedV4(g6, g7));
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isBlockedIpv4(mappedV4(g6, g7));
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isBlockedIpv4(mappedV4(g6, g7));
  }
  return false;
}

export function isBlockedAddress(host: string): boolean {
  const normalized = normalizeHostname(host);
  const version = isIP(normalized);
  if (version === 4) return isBlockedIpv4(normalized);
  if (version === 6) return isBlockedIpv6(normalized);
  return false;
}

function blockedAddressError(): ProviderError {
  return providerError("blocked_address", "Provider 域名解析到私有、回环或本地地址，已拒绝请求");
}

function normalizeTimeout(value: number): number {
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Number.isFinite(value) ? value : 60_000));
}

function normalizeRetries(value: number): number {
  return Math.max(0, Math.min(MAX_RETRIES, Number.isFinite(value) ? Math.floor(value) : 0));
}

function blockedHostSuffix(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") ||
    host.endsWith(".local") || host.endsWith(".internal") ||
    host.endsWith(".lan") || host.endsWith(".home.arpa") ||
    host.endsWith(".localdomain");
}

export function validateBaseUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: "无效的 Provider URL" };
  }

  if (url.username || url.password) return { ok: false, error: "Provider URL 不允许包含用户名或密码" };
  if (url.search || url.hash) return { ok: false, error: "Provider URL 不允许包含 Query 或 Fragment" };

  const host = normalizeHostname(url.hostname);
  const local = isLocalhostName(host);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, error: "远程 Provider 必须使用 HTTPS；HTTP 仅允许 localhost" };
  }
  if (blockedHostSuffix(host) && !local) {
    return { ok: false, error: "Provider URL 不允许指向本地域名" };
  }
  const version = isIP(host);
  if (version > 0 && isBlockedAddress(host) && !isLoopbackAddress(host)) {
    return { ok: false, error: "Provider URL 不允许指向私有、回环或链路本地 IP 地址" };
  }
  return { ok: true, url };
}

export async function resolveAllowedAddresses(host: string): Promise<ResolvedAddress[]> {
  const local = isLocalhostName(host);
  const literalVersion = isIP(host);
  if (literalVersion > 0) {
    if (local ? !isLoopbackAddress(host) : isBlockedAddress(host)) throw blockedAddressError();
    return [{ address: host, family: literalVersion }];
  }

  let resolved: ResolvedAddress[];
  try {
    resolved = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw providerError("dns_failed", "Provider 域名无法解析");
  }
  if (resolved.length === 0) throw providerError("dns_failed", "Provider 域名没有可用地址");

  for (const entry of resolved) {
    if (local) {
      if (!isLoopbackAddress(entry.address)) throw blockedAddressError();
    } else if (isBlockedAddress(entry.address)) {
      throw blockedAddressError();
    }
  }
  return resolved;
}

export function createPinnedLookup(addresses: ResolvedAddress[]): https.RequestOptions["lookup"] {
  return ((hostname: string, options: number | { family?: number; all?: boolean }, callback: (...args: any[]) => void) => {
    const family = typeof options === "number" ? options : options.family;
    const all = typeof options === "object" && options.all === true;
    const candidates = family === 4 || family === 6
      ? addresses.filter((entry) => entry.family === family)
      : addresses;
    if (candidates.length === 0) {
      callback(providerError("dns_failed", "Provider 域名没有匹配的可用地址"));
      return;
    }
    if (all) callback(null, candidates);
    else callback(null, candidates[0].address, candidates[0].family);
  }) as unknown as https.RequestOptions["lookup"];
}

interface RawResponse {
  status: number;
  body: string;
}

async function requestText(input: {
  url: URL;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}): Promise<RawResponse> {
  const startedAt = Date.now();
  const deadline = startedAt + input.timeoutMs;
  const host = normalizeHostname(input.url.hostname);
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  let addresses: ResolvedAddress[];
  try {
    addresses = await Promise.race([
      resolveAllowedAddresses(host),
      new Promise<ResolvedAddress[]>((_, reject) => {
        dnsTimer = setTimeout(() => reject(providerError("timeout", `请求超时（${input.timeoutMs}ms）`)), input.timeoutMs);
      }),
    ]);
  } finally {
    if (dnsTimer) clearTimeout(dnsTimer);
  }
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) throw providerError("timeout", `请求超时（${input.timeoutMs}ms）`);
  const transport = input.url.protocol === "https:" ? https : http;

  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    const finish = (action: "resolve" | "reject", value: RawResponse | unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (action === "resolve") resolve(value as RawResponse);
      else reject(value);
    };

    const request = transport.request({
      protocol: input.url.protocol,
      hostname: host,
      port: input.url.port || undefined,
      path: `${input.url.pathname}${input.url.search}`,
      method: input.method,
      headers: input.headers,
      lookup: createPinnedLookup(addresses),
      signal: controller.signal,
      servername: input.url.protocol === "https:" ? host : undefined,
    }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.resume();
        finish("reject", providerError("redirect_blocked", "Provider 返回重定向，已拒绝跟随"));
        return;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        response.on("end", () => finish("resolve", { status, body: "" }));
        response.on("error", (error) => finish("reject", error));
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          request.destroy(providerError("response_too_large", "Provider 响应体过大"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => finish("resolve", { status, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", (error) => finish("reject", error));
    });

    request.on("error", (error) => finish("reject", error));
    request.setTimeout(remainingMs, () => {
      request.destroy(providerError("timeout", `请求超时（${input.timeoutMs}ms）`));
    });
    if (input.body) request.write(input.body);
    request.end();
  });
}

function failureMessage(error: unknown, timeoutMs: number): { code: string; summary: string } {
  if (error instanceof Error) {
    const code = (error as ProviderError).code;
    if (code === "blocked_address" || code === "redirect_blocked" ||
      code === "dns_failed" || code === "response_too_large" || code === "timeout") {
      return { code, summary: error.message };
    }
    if (error.name === "AbortError") {
      return { code: "timeout", summary: `请求超时（${timeoutMs}ms）` };
    }
  }
  return { code: "network_error", summary: "Provider 网络请求失败；请检查网络、证书和服务地址" };
}

export function classifyHttpError(status: number, _body = ""): { code: string; summary: string } {
  if (status === 401 || status === 403) return { code: "auth_failed", summary: `鉴权失败（HTTP ${status}）` };
  if (status === 404) return { code: "endpoint_unsupported", summary: "endpoint 不支持（HTTP 404）" };
  if (status === 429) return { code: "rate_limited", summary: "请求被限流（HTTP 429）" };
  if (status >= 500) return { code: "upstream_error", summary: `上游服务错误（HTTP ${status}）` };
  return { code: "http_error", summary: `请求失败（HTTP ${status}）` };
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
  const requestUrl = new URL(urlCheck.url.origin + endpoint);
  const timeoutMs = normalizeTimeout(provider.timeoutMs);
  const maxRetries = normalizeRetries(provider.maxRetries);
  const deadline = started + Math.min(timeoutMs * (maxRetries + 1), MAX_TOTAL_REQUEST_MS);
  let lastFailure = { code: "network_error", summary: "Provider 网络请求失败" };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      lastFailure = { code: "timeout", summary: `Provider 请求总耗时超过上限（${MAX_TOTAL_REQUEST_MS}ms）` };
      break;
    }
    try {
      const response = await requestText({
        url: requestUrl,
        method: "GET",
        headers: authHeaders(apiKey),
        timeoutMs: Math.min(timeoutMs, remainingMs),
      });
      const latencyMs = Date.now() - started;
      if (response.status < 200 || response.status >= 300) {
        const classified = classifyHttpError(response.status);
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return {
            ok: false, models: [], httpStatus: response.status, latencyMs,
            modelsSupported: response.status !== 404, errorCode: classified.code, errorSummary: classified.summary,
          };
        }
        lastFailure = classified;
        continue;
      }

      let data: { data?: Array<{ id?: string; name?: string }>; models?: Array<{ id?: string; name?: string }> } | null;
      try {
        data = JSON.parse(response.body) as typeof data;
      } catch {
        return {
          ok: false, models: [], httpStatus: response.status, latencyMs, modelsSupported: true,
          errorCode: "invalid_response", errorSummary: "模型列表响应不是有效 JSON",
        };
      }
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
    } catch (error) {
      lastFailure = failureMessage(error, timeoutMs);
      if (lastFailure.code === "blocked_address" || lastFailure.code === "redirect_blocked" ||
        lastFailure.code === "invalid_url" || lastFailure.code === "dns_failed" ||
        lastFailure.code === "response_too_large") {
        break;
      }
    }
  }
  return {
    ok: false, models: [], httpStatus: 0, latencyMs: Date.now() - started,
    modelsSupported: false, errorCode: lastFailure.code, errorSummary: lastFailure.summary,
  };
}

export function parseChatCompletionPayload(body: string, httpStatus: number): ChatResult {
  let data: {
    choices?: Array<{ message?: { content?: string; tool_calls?: ChatToolCall[] } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    data = JSON.parse(body) as typeof data;
  } catch {
    return { ok: false, content: "", httpStatus, errorCode: "invalid_response", errorSummary: "Provider 响应不是有效 JSON" };
  }
  if (!data || typeof data !== "object") {
    return { ok: false, content: "", httpStatus, errorCode: "invalid_response", errorSummary: "Provider 响应结构无效" };
  }
  const message = data.choices?.[0]?.message;
  const rawToolCalls: unknown = message?.tool_calls;
  const toolCalls: ChatToolCall[] = Array.isArray(rawToolCalls)
    ? rawToolCalls.filter((item): item is ChatToolCall => {
        if (!item || typeof item !== "object") return false;
        const call = item as Record<string, unknown>;
        const fn = call.function;
        return typeof call.id === "string" && call.type === "function" &&
          Boolean(fn) && typeof fn === "object" &&
          typeof (fn as Record<string, unknown>).name === "string" &&
          typeof (fn as Record<string, unknown>).arguments === "string";
      })
    : [];
  return {
    ok: true,
    content: typeof message?.content === "string" ? message.content : "",
    toolCalls,
    httpStatus,
    usage: { promptTokens: data.usage?.prompt_tokens, completionTokens: data.usage?.completion_tokens },
  };
}

export async function chatCompletion(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: {
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    images?: ChatImageAttachment[];
    tools?: Array<{
      type: "function";
      function: { name: string; description: string; parameters: Record<string, unknown> };
    }>;
  } = {}
): Promise<ChatResult> {
  const urlCheck = validateBaseUrl(provider.baseUrl);
  if (!urlCheck.ok) return { ok: false, content: "", httpStatus: 0, errorCode: "invalid_url", errorSummary: urlCheck.error };

  const apiKey = getSecret(provider.id);
  if (!apiKey) return { ok: false, content: "", httpStatus: 0, errorCode: "missing_key", errorSummary: `Provider ${provider.displayName} 未配置 API Key` };

  const endpoint = urlCheck.url.pathname.replace(/\/+$/, "") + "/chat/completions";
  const requestUrl = new URL(urlCheck.url.origin + endpoint);
  const body: Record<string, unknown> = {
    model: provider.defaultModel,
    messages: buildProviderMessages(messages, options.images),
    temperature: options.temperature ?? 0.7,
  };
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (options.tools?.length) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  } else if (options.jsonMode) {
    body.response_format = { type: "json_object" };
  }

  const timeoutMs = normalizeTimeout(provider.timeoutMs);
  const maxRetries = normalizeRetries(provider.maxRetries);
  const started = Date.now();
  const deadline = started + Math.min(timeoutMs * (maxRetries + 1), MAX_TOTAL_REQUEST_MS);
  let lastFailure = { code: "network_error", summary: "Provider 网络请求失败" };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      lastFailure = { code: "timeout", summary: `Provider 请求总耗时超过上限（${MAX_TOTAL_REQUEST_MS}ms）` };
      break;
    }
    try {
      const response = await requestText({
        url: requestUrl,
        method: "POST",
        headers: authHeaders(apiKey),
        body: JSON.stringify(body),
        timeoutMs: Math.min(timeoutMs, remainingMs),
      });
      if (response.status < 200 || response.status >= 300) {
        const classified = classifyHttpError(response.status);
        lastFailure = classified;
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return { ok: false, content: "", httpStatus: response.status, errorCode: classified.code, errorSummary: classified.summary };
        }
        continue;
      }

      return parseChatCompletionPayload(response.body, response.status);
    } catch (error) {
      lastFailure = failureMessage(error, timeoutMs);
      if (lastFailure.code === "blocked_address" || lastFailure.code === "redirect_blocked" ||
        lastFailure.code === "invalid_url" || lastFailure.code === "dns_failed" ||
        lastFailure.code === "response_too_large") {
        break;
      }
    }
  }

  return { ok: false, content: "", httpStatus: 0, errorCode: lastFailure.code, errorSummary: lastFailure.summary };
}
