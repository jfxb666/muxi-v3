import { describe, expect, it } from "vitest";
import { AGENT_TOOL_DEFINITIONS, MAX_AGENT_TOOL_CALLS_PER_ROUND, parseAgentToolCall } from "../src/main/ai/agent-tools";

function call(name: string, args = "{}", id = "call-1") {
  return { id, type: "function" as const, function: { name, arguments: args } };
}

describe("agent tool contract", () => {
  it("exposes only the declared read-only production tools", () => {
    expect(AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual([
      "get_project_status",
      "list_pending_candidates",
      "get_story_threads",
      "get_batch_plan",
      "get_recent_tasks",
      "get_env_health",
    ]);
    expect(MAX_AGENT_TOOL_CALLS_PER_ROUND).toBe(4);
  });

  it("accepts the exact empty-argument status request", () => {
    expect(parseAgentToolCall(call("get_project_status"))).toEqual({ ok: true, name: "get_project_status", args: {} });
  });

  it("accepts bounded list arguments and rejects out-of-range limits", () => {
    expect(parseAgentToolCall(call("list_pending_candidates", '{"limit":5}'))).toEqual({
      ok: true, name: "list_pending_candidates", args: { limit: 5 },
    });
    expect(parseAgentToolCall(call("get_story_threads"))).toEqual({ ok: true, name: "get_story_threads", args: {} });
    expect(parseAgentToolCall(call("get_recent_tasks", '{"limit":3,"filter":"failed"}'))).toEqual({
      ok: true, name: "get_recent_tasks", args: { limit: 3, filter: "failed" },
    });
    expect(parseAgentToolCall(call("list_pending_candidates", '{"limit":99}'))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_recent_tasks", '{"filter":"archived"}'))).toMatchObject({ ok: false });
  });

  it("rejects unknown tools and arbitrary arguments", () => {
    expect(parseAgentToolCall(call("run_shell"))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", '{"path":"C:\\\\secret"}'))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "[]"))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_env_health", '{"path":"C:\\\\secret"}'))).toMatchObject({ ok: false });
  });

  it("rejects malformed JSON, oversized arguments and invalid IDs", () => {
    expect(parseAgentToolCall(call("get_project_status", "{"))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "x".repeat(2049)))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "{}", ""))).toMatchObject({ ok: false });
  });
});
