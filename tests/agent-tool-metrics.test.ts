import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import { getAgentToolMetrics, pruneAgentToolMetrics, recordAgentToolCall } from "../src/main/ai/agent-metrics";

function db() {
  return state.db as DatabaseSync;
}

describe("agent tool metrics", () => {
  beforeEach(() => {
    const database = new DatabaseSync(":memory:");
    state.db = database;
    runMigrations(database);
  });

  it("aggregates calls, outcomes and latency per tool", () => {
    recordAgentToolCall({ scope: "production_project", contextId: "project-a", tool: "get_project_status", outcome: "ok", durationMs: 10 });
    recordAgentToolCall({ scope: "production_project", contextId: "project-a", tool: "get_project_status", outcome: "ok", durationMs: 30 });
    recordAgentToolCall({ scope: "production_project", contextId: "project-a", tool: "list_pending_candidates", outcome: "error", errorCode: "TOOL_UNAVAILABLE", durationMs: 5 });
    recordAgentToolCall({ scope: "production_project", contextId: "project-a", tool: "run_shell", outcome: "rejected", errorCode: "TOOL_NOT_ALLOWED", durationMs: 0 });

    const summary = getAgentToolMetrics(30);
    expect(summary).toMatchObject({
      calls: 4, okCalls: 2, errorCalls: 1, rejectedCalls: 1, avgDurationMs: 11,
    });
    const statusTool = summary.byTool.find((item) => item.tool === "get_project_status");
    expect(statusTool).toMatchObject({ calls: 2, okCalls: 2, avgDurationMs: 20 });
    expect(summary.byTool[0].tool).toBe("get_project_status");
  });

  it("stores only a hash of the project context", () => {
    recordAgentToolCall({ scope: "production_project", contextId: "C:/private/project", tool: "get_env_health", outcome: "ok", durationMs: 3 });
    const row = db().prepare("SELECT context_hash FROM agent_tool_metrics").get() as { context_hash: string };
    expect(row.context_hash).toHaveLength(64);
    expect(row.context_hash).not.toContain("private");
  });

  it("clamps the reporting window and drops out-of-range durations", () => {
    recordAgentToolCall({ scope: "production_project", contextId: "p", tool: "get_env_health", outcome: "ok", durationMs: -5 });
    expect(getAgentToolMetrics(0).days).toBe(1);
    expect(getAgentToolMetrics(999).days).toBe(365);
    expect(getAgentToolMetrics(30).avgDurationMs).toBe(0);
  });

  it("prunes metrics older than the retention window", () => {
    recordAgentToolCall({ scope: "production_project", contextId: "p", tool: "get_env_health", outcome: "ok", durationMs: 1 });
    const later = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000);
    expect(pruneAgentToolMetrics(90, later).deleted).toBe(1);
    expect(getAgentToolMetrics(365).calls).toBe(0);
  });

  it("rejects empty tool names instead of writing bogus rows", () => {
    expect(() => recordAgentToolCall({ scope: "production_project", contextId: "p", tool: "  ", outcome: "ok", durationMs: 1 })).toThrow();
  });
});
