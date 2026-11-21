import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderConfig } from "../src/main/ai/provider-adapter";

const dnsLookup = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
  default: { lookup: dnsLookup },
}));

vi.mock("../src/main/services/secret-store", () => ({
  getSecret: () => "test-key",
}));

import {
  chatCompletion,
  createPinnedLookup,
  isBlockedAddress,
  listModels,
  resolveAllowedAddresses,
  validateBaseUrl,
} from "../src/main/ai/provider-adapter";

let server: http.Server;
let baseUrl = "";

function config(pathSuffix = "/v1"): ProviderConfig {
  return {
    id: "provider-1",
    displayName: "本地安全测试",
    baseUrl: `${baseUrl}${pathSuffix}`,
    defaultModel: "gpt-secure",
    timeoutMs: 5000,
    maxRetries: 0,
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "secure-ok" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-secure" }, { id: "gpt-secure" }, { id: "gpt-other" }] }));
      return;
    }
    if (url.pathname.startsWith("/redirect/")) {
      res.writeHead(302, { Location: "/v1/chat/completions" });
      res.end();
      return;
    }
    if (url.pathname.startsWith("/invalid/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("not-json");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  vi.useRealTimers();
  dnsLookup.mockReset();
});

describe("provider URL validation", () => {
  it("accepts public HTTPS and local HTTP only", () => {
    expect(validateBaseUrl("https://api.openai.com/v1").ok).toBe(true);
    expect(validateBaseUrl("http://localhost:8080/v1").ok).toBe(true);
    expect(validateBaseUrl("http://127.0.0.1:8080/v1").ok).toBe(true);
    expect(validateBaseUrl("http://[::1]:8080/v1").ok).toBe(true);
    expect(validateBaseUrl("http://api.openai.com/v1").ok).toBe(false);
  });

  it("rejects userinfo, query, fragment and local suffixes", () => {
    expect(validateBaseUrl("https://user:pass@api.openai.com/v1").ok).toBe(false);
    expect(validateBaseUrl("https://api.openai.com/v1?key=1").ok).toBe(false);
    expect(validateBaseUrl("https://api.openai.com/v1#frag").ok).toBe(false);
    expect(validateBaseUrl("https://api.local/v1").ok).toBe(false);
    expect(validateBaseUrl("https://api.internal/v1").ok).toBe(false);
    expect(validateBaseUrl("https://api.lan/v1").ok).toBe(false);
    expect(validateBaseUrl("https://api.local./v1").ok).toBe(false);
  });

  it("rejects private and special IPv4 ranges", () => {
    for (const host of [
      "0.0.0.0", "10.1.2.3", "100.64.1.1", "127.0.0.1", "169.254.169.254",
      "172.16.0.1", "172.31.255.254", "192.0.0.10", "192.0.2.10", "192.168.1.1",
      "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
    ]) {
      expect(isBlockedAddress(host)).toBe(true);
    }
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("1.1.1.1")).toBe(false);
  });

  it("rejects private and special IPv6 ranges, including mapped IPv4", () => {
    for (const host of [
      "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1",
      "2001:db8::1", "2001::1", "2001:1::1", "2001:2::1", "2001:10::1",
      "2001:20::1", "2002:0808:0808::1", "100::1",
      "::ffff:10.0.0.1", "::ffff:127.0.0.1", "64:ff9b::10.0.0.1", "64:ff9b:1::1",
    ]) {
      expect(isBlockedAddress(host)).toBe(true);
    }
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("64:ff9b::8.8.8.8")).toBe(false);
    expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false);
  });
});

describe("DNS resolution and connection pinning", () => {
  it("rejects a public hostname that resolves to a private address", async () => {
    dnsLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    await expect(resolveAllowedAddresses("provider.example.com")).rejects.toThrow(/私有/);
  });

  it("rejects a non-local hostname that resolves to loopback", async () => {
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(resolveAllowedAddresses("provider.example.com")).rejects.toThrow(/私有/);
  });

  it("bounds DNS resolution within the configured request timeout", async () => {
    vi.useFakeTimers();
    dnsLookup.mockImplementation(() => new Promise(() => undefined));
    const pending = chatCompletion(
      { ...config(), timeoutMs: 5_000 },
      [{ role: "user", content: "hello" }]
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toMatchObject({ ok: false, errorCode: "timeout" });
    vi.useRealTimers();
  });

  it("allows localhost only when it resolves to loopback", async () => {
    dnsLookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    await expect(resolveAllowedAddresses("localhost")).resolves.toEqual([{ address: "127.0.0.1", family: 4 }]);

    dnsLookup.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);
    await expect(resolveAllowedAddresses("localhost")).rejects.toThrow(/私有/);
  });

  it("pins the resolved address without another DNS lookup", async () => {
    const lookup = createPinnedLookup([
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    const all = await new Promise<unknown>((resolve, reject) => {
      lookup!("provider.example.com", { all: true }, (error: unknown, addresses: unknown) => {
        if (error) reject(error);
        else resolve(addresses);
      });
    });
    expect(all).toEqual([
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    expect(dnsLookup).not.toHaveBeenCalled();
  });

  it("performs the request against the validated address", async () => {
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const result = await chatCompletion(config(), [{ role: "user", content: "hello" }]);
    expect(result.ok).toBe(true);
    expect(result.content).toBe("secure-ok");
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 2 });
    expect(dnsLookup).toHaveBeenCalledTimes(1);
  });
});

describe("provider network behavior", () => {
  it("lists models against the validated local address", async () => {
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const result = await listModels(config());
    expect(result.ok).toBe(true);
    expect(result.models).toEqual([
      { id: "gpt-secure", name: "gpt-secure" },
      { id: "gpt-other", name: "gpt-other" },
    ]);
  });

  it("rejects redirects instead of forwarding the API key", async () => {
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const result = await chatCompletion(config("/redirect"), [{ role: "user", content: "hello" }]);
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("redirect_blocked");
  });

  it("does not return raw provider bodies for invalid JSON", async () => {
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const result = await chatCompletion(config("/invalid"), [{ role: "user", content: "hello" }]);
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("invalid_response");
    expect(result.errorSummary).not.toContain("not-json");
  });
});
