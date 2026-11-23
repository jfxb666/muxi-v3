import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderConfig } from "../src/main/ai/provider-adapter";

vi.mock("../src/main/services/secret-store", () => ({
  getSecret: () => "test-key",
}));

import { chatCompletion, listModels, parseChatCompletionPayload } from "../src/main/ai/provider-adapter";

let server: http.Server;
let baseUrl = "";

function config(pathSuffix = "/v1"): ProviderConfig {
  return {
    id: "p1",
    displayName: "本地测试",
    baseUrl: `${baseUrl}${pathSuffix}`,
    defaultModel: "gpt-a",
    timeoutMs: 5000,
    maxRetries: 0,
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", baseUrl || "http://localhost");
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-a", name: "GPT A" }, { id: "gpt-b" }, { id: "gpt-a" }] }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/unauth/v1/models") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid api key" }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/bad/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ unexpected: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as {
          model?: string;
          messages?: Array<{ content: string; role?: string }>;
          tools?: unknown[];
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        if (Array.isArray(body.tools)) {
          res.end(JSON.stringify({
            choices: [{ message: { content: null, tool_calls: [{
              id: "call-status-1",
              type: "function",
              function: { name: "get_project_status", arguments: "{}" },
            }] } }],
            usage: { prompt_tokens: 9, completion_tokens: 2 },
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{ message: { content: `model=${body.model};prompt=${body.messages?.[0]?.content ?? ""}` } }],
          usage: { prompt_tokens: 7, completion_tokens: 3 },
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("provider adapter", () => {
  it("lists and de-duplicates OpenAI-compatible models", async () => {
    const result = await listModels(config());
    expect(result.ok).toBe(true);
    expect(result.httpStatus).toBe(200);
    expect(result.models).toEqual([
      { id: "gpt-a", name: "GPT A" },
      { id: "gpt-b", name: "gpt-b" },
    ]);
  });

  it("normalizes auth failures without leaking the API key", async () => {
    const result = await listModels(config("/unauth/v1"));
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("auth_failed");
    expect(result.errorSummary).toContain("401");
    expect(result.errorSummary).not.toContain("test-key");
  });

  it("rejects malformed model list responses", async () => {
    const result = await listModels(config("/bad/v1"));
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("invalid_response");
  });

  it("runs inference with the explicitly selected model", async () => {
    const result = await chatCompletion({ ...config(), defaultModel: "gpt-b" }, [
      { role: "user", content: "hello" },
    ], { maxTokens: 10 });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("model=gpt-b");
    expect(result.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
  });

  it("sends native tool definitions and parses assistant tool calls", async () => {
    const result = await chatCompletion(config(), [
      { role: "system", content: "Use the status tool when needed." },
      { role: "user", content: "Check project status." },
    ], {
      tools: [{
        type: "function",
        function: {
          name: "get_project_status",
          description: "Read safe project counts.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      }],
    });
    expect(result.ok).toBe(true);
    expect(result.content).toBe("");
    expect(result.toolCalls).toEqual([{
      id: "call-status-1",
      type: "function",
      function: { name: "get_project_status", arguments: "{}" },
    }]);
  });

  it("rejects malformed chat JSON and filters malformed tool-call entries", () => {
    expect(parseChatCompletionPayload("{", 200)).toMatchObject({
      ok: false, errorCode: "invalid_response", httpStatus: 200,
    });
    expect(parseChatCompletionPayload("null", 200)).toMatchObject({
      ok: false, errorCode: "invalid_response", httpStatus: 200,
    });
    const parsed = parseChatCompletionPayload(JSON.stringify({
      choices: [{ message: { content: "safe", tool_calls: [
        { id: "ok", type: "function", function: { name: "get_project_status", arguments: "{}" } },
        { id: "bad", type: "other", function: { name: "run_shell", arguments: "{}" } },
        null,
      ] } }],
    }), 200);
    expect(parsed.ok).toBe(true);
    expect(parsed.content).toBe("safe");
    expect(parsed.toolCalls).toHaveLength(1);
    expect(parsed.toolCalls?.[0]?.id).toBe("ok");
  });
});
