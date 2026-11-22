import { describe, expect, it } from "vitest";
import electronLog from "electron-log";
import { log, sanitizeLogArgs, sanitizeLogMessage, sanitizeLogValue } from "../src/main/services/logger";

// C-04：日志脱敏测试。全部使用合成 token 样本，不得使用真实凭据。
const SYNTHETIC_OPENAI_KEY = "sk-synthetic-abcdef1234567890";
const SYNTHETIC_GITHUB_PAT = "github_pat_synthetic1234567890abcdefABCDEFGHIJ";
const SYNTHETIC_GITHUB_CLASSIC = "ghp_syntheticTokenAbcdefGhijklMnopqrstuvwx12";

describe("sanitizeLogMessage", () => {
  it("redacts synthetic OpenAI-style keys", () => {
    const out = sanitizeLogMessage(`请求失败：${SYNTHETIC_OPENAI_KEY}`);
    expect(out).not.toContain(SYNTHETIC_OPENAI_KEY);
    expect(out).toContain("sk-***REDACTED***");
  });

  it("redacts synthetic GitHub tokens (fine-grained and classic)", () => {
    const out = sanitizeLogMessage(`pat=${SYNTHETIC_GITHUB_PAT} tok=${SYNTHETIC_GITHUB_CLASSIC}`);
    expect(out).not.toContain(SYNTHETIC_GITHUB_PAT);
    expect(out).not.toContain(SYNTHETIC_GITHUB_CLASSIC);
  });

  it("redacts Bearer headers and api_key query/form fields", () => {
    const out = sanitizeLogMessage("Authorization: Bearer abcdef123456&api_key=abcd1234");
    expect(out).not.toContain("abcdef123456");
    expect(out).not.toContain("abcd1234");
  });

  it("redacts named sensitive fields (access_token/password/client_secret)", () => {
    const out = sanitizeLogMessage('{"access_token":"tok1234567890","password":"pw1234567890","client_secret":"cs1234567890"}');
    expect(out).not.toContain("tok1234567890");
    expect(out).not.toContain("pw1234567890");
    expect(out).not.toContain("cs1234567890");
  });

  it("keeps Bearer semantics for Authorization headers (diagnostics compatibility)", () => {
    const out = sanitizeLogMessage("Authorization: Bearer abcdefghijklmnopqrstuvwxyz");
    expect(out).toContain("Bearer ***REDACTED***");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("redacts non-Bearer authorization values", () => {
    const out = sanitizeLogMessage("authorization=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.more");
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
  });

  it("leaves normal business text untouched", () => {
    const text = "渲染任务 7788 已排队：输出 C:/tmp/out.mp4";
    expect(sanitizeLogMessage(text)).toBe(text);
  });
});

describe("sanitizeLogValue", () => {
  it("redacts strings", () => {
    expect(sanitizeLogValue(SYNTHETIC_OPENAI_KEY)).toBe("sk-***REDACTED***");
  });

  it("keeps Error shape while redacting message and stack", () => {
    const error = new Error(`调用 Provider 失败：${SYNTHETIC_OPENAI_KEY}`);
    error.name = "ProviderError";
    const out = sanitizeLogValue(error) as Error;
    expect(out instanceof Error).toBe(true);
    expect(out.name).toBe("ProviderError");
    expect(out.message).not.toContain(SYNTHETIC_OPENAI_KEY);
    expect(out.stack).not.toContain(SYNTHETIC_OPENAI_KEY);
    expect(out.stack).toContain("ProviderError");
  });

  it("redacts nested objects and arrays via JSON round-trip", () => {
    const out = sanitizeLogValue({ headers: { authorization: "Bearer abcdef123456" }, list: [1, 2] }) as {
      headers: { authorization: string };
      list: number[];
    };
    expect(out.headers.authorization).not.toContain("abcdef123456");
    expect(out.list).toEqual([1, 2]);
  });

  it("serializes BigInt values as strings instead of crashing", () => {
    const out = sanitizeLogValue({ value: BigInt(42) }) as { value: string };
    expect(out.value).toBe("42n");
  });

  it("falls back to a sanitized string for cyclic structures without crashing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const out = sanitizeLogValue(cyclic);
    expect(typeof out).toBe("string");
  });

  it("passes through primitives without inventing content", () => {
    expect(sanitizeLogValue(42)).toBe(42);
    expect(sanitizeLogValue(null)).toBe(null);
    expect(sanitizeLogValue(undefined)).toBe(undefined);
    expect(sanitizeLogValue(true)).toBe(true);
  });
});

describe("sanitizeLogArgs", () => {
  it("redacts mixed multi-argument logs", () => {
    const out = sanitizeLogArgs(["前缀", new Error(`内部 ${SYNTHETIC_GITHUB_CLASSIC}`), { apiKey: "abcd1234567890" }, 7]);
    expect(out[0]).toBe("前缀");
    expect(out[1] instanceof Error).toBe(true);
    expect(String((out[1] as Error).message)).not.toContain(SYNTHETIC_GITHUB_CLASSIC);
    expect(JSON.stringify(out[2])).not.toContain("abcd1234567890");
    expect(out[3]).toBe(7);
  });
});

describe("global redact hook", () => {
  it("is installed once on the electron-log hook chain", () => {
    const hooks = electronLog.hooks as unknown as Array<{ muiRedact?: boolean }>;
    const installed = hooks.filter((hook) => hook.muiRedact);
    expect(installed.length).toBe(1);
  });

  it("redacts message data before transports write it out", () => {
    const hooks = electronLog.hooks as unknown as Array<{ muiRedact?: boolean }>;
    const redactHook = hooks.find((hook) => hook.muiRedact) as unknown as
      (message: { data: unknown[] }) => { data: unknown[] };
    const message = { data: ["检查更新失败", `token=${SYNTHETIC_GITHUB_PAT}`] };
    const result = redactHook(message);
    expect(result.data[1]).not.toContain(SYNTHETIC_GITHUB_PAT);
  });

  it("exposes the shared logger reference (all call sites keep working)", () => {
    expect(log).toBe(electronLog);
  });
});
