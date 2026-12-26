import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  aiChatCompletionText,
  aiChatCompletionWithFallback,
  extractFirstJsonObject,
  extractFirstJsonObjectWithMeta,
  setAiGatewayTestTransport,
} from "../src/main/duanju/ai-gateway";
import {
  beginAiTelemetryRun,
  classifyAiErrorCategory,
  finishAiTelemetryRun,
  getAiTelemetrySummary,
  resetAiTelemetry,
  runWithAiTelemetry,
} from "../src/main/duanju/ai-telemetry";
import { closeAppStore, setStoreDataDirForTests } from "../src/main/storage/app-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setAiGatewayTestTransport(null, null);
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v2.1 Stage C: AI Call Telemetry & Structured JSON Schema Fallback", () => {
  it("falls back cleanly across 3 tiers (json_schema -> json_object -> plain) on HTTP 400 and persists telemetry", async () => {
    const tmp = makeTempDir("muxi-telemetry-3tier-");
    setStoreDataDirForTests(tmp);

    const seenResponseFormats: Array<string> = [];
    setAiGatewayTestTransport(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as {
        response_format?: { type?: string };
      };
      const rfType = body.response_format?.type ?? "none";
      seenResponseFormats.push(rfType);
      if (rfType === "json_schema" || rfType === "json_object") {
        return new Response(JSON.stringify({ error: "unsupported response_format" }), {
          status: 400,
        });
      }
      return new Response(
        JSON.stringify({
          usage: { prompt_tokens: 420, completion_tokens: 180, total_tokens: 600 },
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"logline":"十六亿遗产争夺战"}' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }, 0);

    const runToken = beginAiTelemetryRun();
    const raw = await aiChatCompletionText({
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-secret-do-not-leak-12345678",
      model: "gemini-3.1-flash",
      messages: [{ role: "user", content: "plan" }],
      responseFormatJson: true,
      jsonSchema: {
        name: "test_schema",
        schema: { type: "object", properties: { logline: { type: "string" } } },
      },
      telemetry: { workflowKind: "mashup", taskKind: "screenwriter", providerName: "RelayA" },
    });
    const runStats = finishAiTelemetryRun(runToken);

    expect(seenResponseFormats).toEqual(["json_schema", "json_object", "none"]);
    expect(JSON.parse(raw).logline).toBe("十六亿遗产争夺战");
    expect(runStats.calls).toBe(1);
    expect(runStats.succeeded).toBe(1);
    expect(runStats.successRatePct).toBe(100);
    expect(runStats.totalTokens).toBe(600);

    const persisted = getAiTelemetrySummary({ sinceDays: 7 });
    expect(persisted.totalCalls).toBe(1);
    expect(persisted.succeededCalls).toBe(1);
    expect(persisted.promptTokens).toBe(420);
    expect(persisted.completionTokens).toBe(180);
    expect(persisted.byTaskKind[0]?.taskKind).toBe("screenwriter");
    expect(persisted.byModel[0]?.model).toBe("gemini-3.1-flash");
  });

  it("tracks finish_reason=length, jsonRepaired self-healing, failover, secret redaction, and resetAiTelemetry", async () => {
    const tmp = makeTempDir("muxi-telemetry-failover-");
    setStoreDataDirForTests(tmp);

    let callIdx = 0;
    setAiGatewayTestTransport(async () => {
      callIdx++;
      if (callIdx === 1) {
        // Primary provider fails with HTTP 401 containing an API key snippet (must be redacted!)
        return new Response("Invalid key sk-1234567890abcdef123456", { status: 401 });
      }
      // Fallback provider returns truncated JSON with finish_reason=length
      return new Response(
        JSON.stringify({
          usage: { prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200 },
          choices: [
            {
              finish_reason: "length",
              message: { content: '{"logline":"反转不断","clips":[{"clipNo":1,"title":"开场暴击"' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }, 0);

    const runToken = beginAiTelemetryRun();
    const res = await aiChatCompletionWithFallback({
      candidates: [
        {
          providerId: "p1",
          providerName: "PrimaryRelay",
          baseUrl: "https://p1.example.com/v1",
          apiKey: "sk-1234567890abcdef123456",
          model: "bad-model",
          supportsVision: false,
        },
        {
          providerId: "p2",
          providerName: "BackupRelay",
          baseUrl: "https://p2.example.com/v1",
          apiKey: "sk-backup-99999999999999",
          model: "good-model",
          supportsVision: false,
        },
      ],
      messages: [{ role: "user", content: "review" }],
      maxTokens: 16384, // already at max escalation cap so truncated JSON returns directly
      responseFormatJson: true,
      telemetry: { workflowKind: "mashup", taskKind: "critic" },
    });

    const parsed = extractFirstJsonObjectWithMeta<{ logline: string; clips: Array<{ clipNo: number }> }>(res.text);
    const runStats = finishAiTelemetryRun(runToken);

    expect(parsed.repaired).toBe(true);
    expect(parsed.data.logline).toBe("反转不断");
    expect(runStats.calls).toBe(2);
    expect(runStats.succeeded).toBe(1);
    expect(runStats.failed).toBe(1);
    expect(runStats.fallbackCount).toBe(1);
    expect(runStats.finishLengthCount).toBe(1);
    expect(runStats.jsonRepairedCount).toBe(1);

    const summary = getAiTelemetrySummary();
    expect(summary.totalCalls).toBe(2);
    expect(summary.failedCalls).toBe(1);
    expect(summary.jsonRepairedCount).toBe(1);
    expect(summary.recentFailures.length).toBe(1);
    expect(summary.recentFailures[0].errorMessage).not.toContain("sk-1234567890abcdef123456");

    const cleared = resetAiTelemetry();
    expect(cleared.cleared).toBe(2);
    expect(getAiTelemetrySummary().totalCalls).toBe(0);
  });

  it("isolates concurrent runWithAiTelemetry jobs, classifies HTTP JSON errors accurately, and guards SQLite json_repaired row updates", async () => {
    const tmp = makeTempDir("muxi-telemetry-concurrent-");
    setStoreDataDirForTests(tmp);

    // 1. Error category precedence: HTTP 4xx/5xx mentioning "json" must NOT be misclassified as json_parse
    expect(
      classifyAiErrorCategory('AI 接口返回 HTTP 400：{"error":"invalid json payload"}', ""),
    ).toBe("http_4xx");
    expect(
      classifyAiErrorCategory("AI 接口返回 HTTP 502：bad gateway (application/json)", ""),
    ).toBe("http_5xx");
    expect(classifyAiErrorCategory("AI 返回内容不包含可解析的 JSON 对象", "")).toBe("json_parse");

    // 2. Concurrent AsyncLocalStorage isolation across interleaved jobs
    setAiGatewayTestTransport(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
      const isJobA = body.model === "job-a-model";
      await new Promise((r) => setTimeout(r, isJobA ? 15 : 5));
      return new Response(
        JSON.stringify({
          usage: isJobA
            ? { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
            : { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
          choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }, 0);

    const [jobA, jobB] = await Promise.all([
      runWithAiTelemetry(async () => {
        await aiChatCompletionText({
          baseUrl: "https://relay.example.com/v1",
          apiKey: "sk-test-a",
          model: "job-a-model",
          messages: [{ role: "user", content: "1" }],
          telemetry: { workflowKind: "mashup", taskKind: "screenwriter" },
        });
        await aiChatCompletionText({
          baseUrl: "https://relay.example.com/v1",
          apiKey: "sk-test-a",
          model: "job-a-model",
          messages: [{ role: "user", content: "2" }],
          telemetry: { workflowKind: "mashup", taskKind: "critic" },
        });
        return "A";
      }),
      runWithAiTelemetry(async () => {
        await aiChatCompletionText({
          baseUrl: "https://relay.example.com/v1",
          apiKey: "sk-test-b",
          model: "job-b-model",
          messages: [{ role: "user", content: "1" }],
          telemetry: { workflowKind: "series", taskKind: "series_pass1" },
        });
        return "B";
      }),
    ]);

    expect(jobA.telemetry.calls).toBe(2);
    expect(jobA.telemetry.totalTokens).toBe(300);
    expect(jobB.telemetry.calls).toBe(1);
    expect(jobB.telemetry.totalTokens).toBe(1500);

    // 3. Standalone truncated JSON parse in an isolated scope with 0 AI calls must NOT mutate prior SQLite rows
    const standalone = await runWithAiTelemetry(async () =>
      extractFirstJsonObject<{ hello: string }>('{"hello":"world"'),
    );
    expect(standalone.result.hello).toBe("world");
    expect(standalone.telemetry.jsonRepairedCount).toBe(1);
    expect(getAiTelemetrySummary().jsonRepairedCount).toBe(0);
  });
});
