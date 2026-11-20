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

function normalizeHostname(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1).toLowerCase() : hostname.toLowerCase();
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19));
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase();
  if (value === "::" || value === "::1") return true;
  if (value.startsWith("fc") || value.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(value)) return true;
  if (value.startsWith("ff")) return true;
  if (value.startsWith("::ffff:")) {
    const mapped = value.slice("::ffff:".length);
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
    const hex = mapped.split(":");
    if (hex.length === 2) {
      const high = Number.parseInt(hex[0], 16);
      const low = Number.parseInt(hex[1], 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        return isPrivateIpv4([high >> 8, high & 255, low >> 8, low & 255].join("."));
      }
    }
  }
  return false;
}

function isLocalhost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function validateBaseUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try { url = new URL(rawUrl); }
  catch { return { ok: false, error: "无效的 Provider URL" }; }

  if (url.username || url.password) return { ok: false, error: "Provider URL 不允许包含用户名或密码" };
  if (url.search || url.hash) return { ok: false, error: "Provider URL 不允许包含 Query 或 Fragment" };

  const host = normalizeHostname(url.hostname);
  const local = isLocalhost(host);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, error: "远程 Provider 必须使用 HTTPS；HTTP 仅允许 localhost" };
  }
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) {
    return { ok: false, error: "Provider URL 不允许指向本地域名" };
  }
  const ipVersion = isIP(host);
  if (!local && ((ipVersion === 4 && isPrivateIpv4(host)) || (ipVersion === 6 && isPrivateIpv6(host)))) {
    return { ok: false, error: "Provider URL 不允许指向私有、回环或链路本地 IP 地址" };
  }
  return { ok: true, url };
}

export interface ChatMessage { role: "system" | "user"; content: string; }
export interface ChatResult {
  ok: boolean;
  content: string;
  httpStatus: number;
  errorSummary?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export async function chatCompletion(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: { temperature?: number; maxTokens?: number; jsonMode?: boolean } = {}
): Promise<ChatResult> {
  const urlCheck = validateBaseUrl(provider.baseUrl);
  if (!urlCheck.ok) return { ok: false, content: "", httpStatus: 0, errorSummary: urlCheck.error };

  const apiKey = getSecret(provider.id);
  if (!apiKey) return { ok: false, content: "", httpStatus: 0, errorSummary: `Provider ${provider.displayName} 未配置 API Key` };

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
  const maxRetries = Math.max(0, Math.min(5, Math.floor(provider.maxRetries)));
  const timeoutMs = Math.max(5000, Math.min(300000, provider.timeoutMs));
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(requestUrl, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* best-effort cleanup */ }
        lastError = `Provider 请求失败（HTTP ${response.status}）`;
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return { ok: false, content: "", httpStatus: response.status, errorSummary: lastError };
        }
        continue;
      }
      const data = await response.json() as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        ok: true,
        content: data.choices?.[0]?.message?.content ?? "",
        httpStatus: response.status,
        usage: { promptTokens: data.usage?.prompt_tokens, completionTokens: data.usage?.completion_tokens },
      };
    } catch (error) {
      lastError = error instanceof Error && error.name === "AbortError"
        ? `请求超时（${timeoutMs}ms）`
        : "Provider 网络请求失败；请检查网络、证书和服务地址";
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, content: "", httpStatus: 0, errorSummary: lastError || "Provider 请求失败" };
}
