import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type {
  AiRunTelemetryDto,
  AiTelemetryErrorCategory,
  AiTelemetryFailureItemDto,
  AiTelemetrySummaryDto,
  AiTelemetryTaskKind,
} from "../../shared/duanju-ipc";
import { getAppStoreDb } from "../storage/app-store";
import { redactSensitiveText } from "../storage/diagnostic-log";

/**
 * AI 调用成功率与 Token 遥测深模块（AiTelemetry）：
 * - 持久化每一次云端大模型调用（成功/失败、finish_reason、JSON 自愈、故障转移、延迟、Token 消耗）到 SQLite；
 * - 支持单次排片会话的隔离累计（beginAiTelemetryRun / finishAiTelemetryRun），写入 RunLedger 与 Step 2；
 * - 全部错误信息落盘前 100% 经过 `redactSensitiveText` 脱敏。
 */

export interface AiCallTelemetryRecordInput {
  sessionId?: string | null;
  workflowKind?: "series" | "mashup" | "system";
  taskKind: AiTelemetryTaskKind;
  providerName: string;
  model: string;
  ok: boolean;
  finishReason?: string | null;
  errorCategory?: AiTelemetryErrorCategory;
  errorMessage?: string | null;
  jsonRepaired?: boolean;
  retriedCompact?: boolean;
  fallbackUsed?: boolean;
  latencyMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

interface ActiveRunCollector {
  id: string;
  calls: number;
  succeeded: number;
  failed: number;
  jsonRepairedCount: number;
  finishLengthCount: number;
  fallbackCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencySumMs: number;
  degradedReasons: string[];
  lastRowId: string | null;
}

const activeRuns = new Map<string, ActiveRunCollector>();
const runStorage = new AsyncLocalStorage<ActiveRunCollector>();
let lastManualTelemetryRow: { id: string; atMs: number } | null = null;

function createCollector(id: string): ActiveRunCollector {
  return {
    id,
    calls: 0,
    succeeded: 0,
    failed: 0,
    jsonRepairedCount: 0,
    finishLengthCount: 0,
    fallbackCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    latencySumMs: 0,
    degradedReasons: [],
    lastRowId: null,
  };
}

function collectorToDto(run?: ActiveRunCollector): AiRunTelemetryDto {
  if (!run) {
    return {
      calls: 0,
      succeeded: 0,
      failed: 0,
      successRatePct: 0,
      jsonRepairedCount: 0,
      finishLengthCount: 0,
      fallbackCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      avgLatencyMs: 0,
      degradedReasons: [],
    };
  }
  return {
    calls: run.calls,
    succeeded: run.succeeded,
    failed: run.failed,
    successRatePct: run.calls > 0 ? Math.round((run.succeeded / run.calls) * 1000) / 10 : 0,
    jsonRepairedCount: run.jsonRepairedCount,
    finishLengthCount: run.finishLengthCount,
    fallbackCount: run.fallbackCount,
    promptTokens: run.promptTokens,
    completionTokens: run.completionTokens,
    totalTokens: run.totalTokens,
    avgLatencyMs: run.calls > 0 ? Math.round(run.latencySumMs / run.calls) : 0,
    degradedReasons: run.degradedReasons.slice(0, 6),
  };
}

export function classifyAiErrorCategory(
  errMessage?: string | null,
  finishReason?: string | null,
): AiTelemetryErrorCategory {
  const msg = (errMessage || "").toLowerCase();
  const fr = (finishReason || "").toLowerCase();
  if (!msg && fr !== "length") return "none";
  if (msg.includes("task_cancelled") || msg.includes("已取消")) return "cancelled";
  if (fr === "length" || msg.includes("finish_reason=length") || msg.includes("占满输出上限")) {
    return "finish_length";
  }
  if (msg.includes("超时") || msg.includes("timeout") || msg.includes("aborted")) return "timeout";
  if (/http\s*4\d\d|\b(400|401|402|403|404|408|409|422|429)\b/.test(msg)) return "http_4xx";
  if (/http\s*5\d\d|\b(500|502|503|504)\b/.test(msg)) return "http_5xx";
  if (
    msg.includes("不包含可解析的 json") ||
    msg.includes("unexpected end of json") ||
    msg.includes("unexpected token") ||
    msg.includes("json.parse")
  ) {
    return "json_parse";
  }
  if (msg.includes("fetch") || msg.includes("econn") || msg.includes("socket") || msg.includes("network")) {
    return "network";
  }
  return msg ? "other" : "none";
}

/**
 * 并发安全的任务级遥测隔离作用域（基于 AsyncLocalStorage）：
 * 多部短剧并发执行时互不串账，抛错/取消自动释放，零内存泄漏。
 */
export async function runWithAiTelemetry<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; telemetry: AiRunTelemetryDto }> {
  const collector = createCollector(`als_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`);
  const result = await runStorage.run(collector, fn);
  return { result, telemetry: collectorToDto(collector) };
}

export function beginAiTelemetryRun(): string {
  const token = `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  activeRuns.set(token, createCollector(token));
  return token;
}

export function finishAiTelemetryRun(token: string): AiRunTelemetryDto {
  const run = activeRuns.get(token);
  activeRuns.delete(token);
  return collectorToDto(run);
}

export function markActiveRunJsonRepaired(): void {
  const scoped = runStorage.getStore();
  const rowIdsToMark = new Set<string>();
  if (scoped) {
    scoped.jsonRepairedCount += 1;
    if (scoped.lastRowId) rowIdsToMark.add(scoped.lastRowId);
  } else if (activeRuns.size > 0) {
    for (const run of activeRuns.values()) {
      run.jsonRepairedCount += 1;
      if (run.lastRowId) rowIdsToMark.add(run.lastRowId);
    }
  } else if (lastManualTelemetryRow && Date.now() - lastManualTelemetryRow.atMs <= 5000) {
    rowIdsToMark.add(lastManualTelemetryRow.id);
  }

  if (rowIdsToMark.size === 0) return;
  try {
    const db = getAppStoreDb();
    const stmt = db.prepare(`UPDATE ai_call_telemetry SET json_repaired = 1 WHERE id = ?`);
    for (const rowId of rowIdsToMark) {
      stmt.run(rowId);
    }
  } catch {
    // non-fatal telemetry update
  }
}

export function recordAiCallTelemetry(entry: AiCallTelemetryRecordInput): void {
  const ok = Boolean(entry.ok);
  const finishReason = entry.finishReason?.trim() || "";
  const rawErr = entry.errorMessage ? redactSensitiveText(entry.errorMessage).slice(0, 260) : "";
  const errorCategory: AiTelemetryErrorCategory =
    entry.errorCategory ?? (ok ? "none" : classifyAiErrorCategory(rawErr, finishReason));
  const promptTokens = Math.max(0, Math.round(Number(entry.promptTokens ?? 0) || 0));
  const completionTokens = Math.max(0, Math.round(Number(entry.completionTokens ?? 0) || 0));
  const totalTokens = Math.max(
    promptTokens + completionTokens,
    Math.round(Number(entry.totalTokens ?? 0) || 0),
  );
  const latencyMs = Math.max(0, Math.round(Number(entry.latencyMs ?? 0) || 0));
  const jsonRepaired = Boolean(entry.jsonRepaired);
  const retriedCompact = Boolean(entry.retriedCompact);
  const fallbackUsed = Boolean(entry.fallbackUsed);

  const id = `ait_${Date.now().toString(36)}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;

  // Update isolated per-run collector (AsyncLocalStorage takes strict precedence over legacy global activeRuns)
  const scoped = runStorage.getStore();
  const targets = scoped ? [scoped] : [...activeRuns.values()];
  for (const run of targets) {
    run.calls += 1;
    if (ok) run.succeeded += 1;
    else {
      run.failed += 1;
      if (rawErr) run.degradedReasons.push(`${entry.taskKind}: ${rawErr.slice(0, 120)}`);
    }
    if (jsonRepaired) run.jsonRepairedCount += 1;
    if (finishReason === "length" || errorCategory === "finish_length") {
      run.finishLengthCount += 1;
    }
    if (fallbackUsed) run.fallbackCount += 1;
    run.promptTokens += promptTokens;
    run.completionTokens += completionTokens;
    run.totalTokens += totalTokens;
    run.latencySumMs += latencyMs;
    run.lastRowId = id;
  }
  if (!scoped) {
    lastManualTelemetryRow = { id, atMs: Date.now() };
  }

  try {
    const db = getAppStoreDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ai_call_telemetry (
        id, session_id, workflow_kind, task_kind, provider_name, model,
        ok, finish_reason, error_category, error_message,
        json_repaired, retried_compact, fallback_used, latency_ms,
        prompt_tokens, completion_tokens, total_tokens, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      entry.sessionId ?? null,
      entry.workflowKind ?? "system",
      entry.taskKind,
      redactSensitiveText(entry.providerName || "unknown").slice(0, 80),
      redactSensitiveText(entry.model || "unknown").slice(0, 120),
      ok ? 1 : 0,
      finishReason,
      errorCategory,
      rawErr,
      jsonRepaired ? 1 : 0,
      retriedCompact ? 1 : 0,
      fallbackUsed ? 1 : 0,
      latencyMs,
      promptTokens,
      completionTokens,
      totalTokens,
      now,
    );

    // Keep latest 2000 telemetry rows to bound SQLite growth
    db.prepare(
      `DELETE FROM ai_call_telemetry
       WHERE id NOT IN (
         SELECT id FROM ai_call_telemetry ORDER BY created_at DESC LIMIT 2000
       )`,
    ).run();
  } catch {
    // Telemetry persistence must never crash AI workflows
  }
}

export function getAiTelemetrySummary(options?: {
  sinceDays?: number;
  sessionId?: string;
}): AiTelemetrySummaryDto {
  const db = getAppStoreDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options?.sessionId) {
    clauses.push("session_id = ?");
    params.push(options.sessionId);
  }
  if (options?.sinceDays && Number.isFinite(options.sinceDays)) {
    const sinceIso = new Date(Date.now() - options.sinceDays * 86_400_000).toISOString();
    clauses.push("created_at >= ?");
    params.push(sinceIso);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const rows = db
    .prepare(
      `SELECT task_kind, provider_name, model, ok, finish_reason, error_category, error_message,
              json_repaired, fallback_used, latency_ms, prompt_tokens, completion_tokens, total_tokens, created_at
       FROM ai_call_telemetry ${where}
       ORDER BY created_at DESC`,
    )
    .all(...params) as Array<{
    task_kind: AiTelemetryTaskKind;
    provider_name: string;
    model: string;
    ok: number;
    finish_reason: string | null;
    error_category: AiTelemetryErrorCategory;
    error_message: string | null;
    json_repaired: number;
    fallback_used: number;
    latency_ms: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    created_at: string;
  }>;

  let succeededCalls = 0;
  let failedCalls = 0;
  let finishLengthCount = 0;
  let jsonParseFailCount = 0;
  let jsonRepairedCount = 0;
  let fallbackCount = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let latencySum = 0;

  const taskAgg = new Map<AiTelemetryTaskKind, { calls: number; succeeded: number; totalTokens: number }>();
  const modelAgg = new Map<
    string,
    { model: string; providerName: string; calls: number; succeeded: number; latencySum: number; totalTokens: number }
  >();
  const recentFailures: AiTelemetryFailureItemDto[] = [];

  for (const r of rows) {
    if (r.ok === 1) succeededCalls++;
    else {
      failedCalls++;
      if (recentFailures.length < 10) {
        recentFailures.push({
          taskKind: r.task_kind,
          providerName: r.provider_name,
          model: r.model,
          errorCategory: r.error_category,
          errorMessage: r.error_message || r.error_category,
          createdAt: r.created_at,
        });
      }
    }
    if (r.finish_reason === "length" || r.error_category === "finish_length") finishLengthCount++;
    if (r.error_category === "json_parse") jsonParseFailCount++;
    if (r.json_repaired === 1) jsonRepairedCount++;
    if (r.fallback_used === 1) fallbackCount++;
    promptTokens += r.prompt_tokens || 0;
    completionTokens += r.completion_tokens || 0;
    totalTokens += r.total_tokens || 0;
    latencySum += r.latency_ms || 0;

    const tk = taskAgg.get(r.task_kind) ?? { calls: 0, succeeded: 0, totalTokens: 0 };
    tk.calls++;
    if (r.ok === 1) tk.succeeded++;
    tk.totalTokens += r.total_tokens || 0;
    taskAgg.set(r.task_kind, tk);

    const mk = `${r.provider_name}::${r.model}`;
    const ma = modelAgg.get(mk) ?? {
      model: r.model,
      providerName: r.provider_name,
      calls: 0,
      succeeded: 0,
      latencySum: 0,
      totalTokens: 0,
    };
    ma.calls++;
    if (r.ok === 1) ma.succeeded++;
    ma.latencySum += r.latency_ms || 0;
    ma.totalTokens += r.total_tokens || 0;
    modelAgg.set(mk, ma);
  }

  const totalCalls = rows.length;
  return {
    totalCalls,
    succeededCalls,
    failedCalls,
    successRatePct: totalCalls > 0 ? Math.round((succeededCalls / totalCalls) * 1000) / 10 : 0,
    finishLengthCount,
    jsonParseFailCount,
    jsonRepairedCount,
    fallbackCount,
    promptTokens,
    completionTokens,
    totalTokens,
    avgLatencyMs: totalCalls > 0 ? Math.round(latencySum / totalCalls) : 0,
    byTaskKind: [...taskAgg.entries()].map(([taskKind, v]) => ({
      taskKind,
      calls: v.calls,
      succeeded: v.succeeded,
      successRatePct: v.calls > 0 ? Math.round((v.succeeded / v.calls) * 1000) / 10 : 0,
      totalTokens: v.totalTokens,
    })),
    byModel: [...modelAgg.values()]
      .sort((a, b) => b.calls - a.calls)
      .map((m) => ({
        model: m.model,
        providerName: m.providerName,
        calls: m.calls,
        succeeded: m.succeeded,
        successRatePct: m.calls > 0 ? Math.round((m.succeeded / m.calls) * 1000) / 10 : 0,
        avgLatencyMs: m.calls > 0 ? Math.round(m.latencySum / m.calls) : 0,
        totalTokens: m.totalTokens,
      })),
    recentFailures,
  };
}

export function resetAiTelemetry(): { cleared: number } {
  lastManualTelemetryRow = null;
  const db = getAppStoreDb();
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM ai_call_telemetry").get() as
    | { cnt?: number }
    | undefined;
  const cleared = Number(row?.cnt ?? 0);
  db.prepare("DELETE FROM ai_call_telemetry").run();
  return { cleared };
}

export function renderAiTelemetryMarkdownLines(telemetry?: AiRunTelemetryDto): string[] {
  if (!telemetry || telemetry.calls === 0) return [];
  const lines = [
    "## AI 调用成功率与 Token 实测统计",
    "",
    "| 指标 | 实测值 |",
    "|---|---|",
    `| 调用总数 / 成功 / 失败 | **${telemetry.calls}** 次（成功 **${telemetry.succeeded}** · 失败 **${telemetry.failed}** · 成功率 **${telemetry.successRatePct.toFixed(1)}%**） |`,
    `| 输出稳定性 | \`finish_reason=length\` 截断 **${telemetry.finishLengthCount}** 次 · JSON 自愈 **${telemetry.jsonRepairedCount}** 次 · 通道故障转移 **${telemetry.fallbackCount}** 次 |`,
    `| Token 消耗 | Prompt **${telemetry.promptTokens.toLocaleString()}** + Completion **${telemetry.completionTokens.toLocaleString()}** = 合计 **${telemetry.totalTokens.toLocaleString()}** tokens |`,
    `| 平均响应耗时 | **${(telemetry.avgLatencyMs / 1000).toFixed(2)}s** |`,
    "",
  ];
  if (telemetry.degradedReasons.length > 0) {
    lines.push("- **失败/降级明细**：" + telemetry.degradedReasons.join("；"));
    lines.push("");
  }
  return lines;
}
