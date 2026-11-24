import { describe, expect, it } from "vitest";
import { AGENT_TOOL_DEFINITIONS, MAX_AGENT_TOOL_CALLS_PER_ROUND, parseAgentToolCall } from "../src/main/ai/agent-tools";

function call(name: string, args = "{}", id = "call-1") {
  return { id, type: "function" as const, function: { name, arguments: args } };
}

describe("agent tool contract", () => {
  it("exposes only the read-only project status tool", () => {
    expect(AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual(["get_project_status"]);
    expect(MAX_AGENT_TOOL_CALLS_PER_ROUND).toBe(4);
  });

  it("accepts the exact empty-argument status request", () => {
    expect(parseAgentToolCall(call("get_project_status"))).toEqual({ ok: true, name: "get_project_status" });
  });

  it("rejects unknown tools and arbitrary arguments", () => {
    expect(parseAgentToolCall(call("run_shell"))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", '{"path":"C:\\\\secret"}'))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "[]"))).toMatchObject({ ok: false });
  });

  it("rejects malformed JSON, oversized arguments and invalid IDs", () => {
    expect(parseAgentToolCall(call("get_project_status", "{"))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "x".repeat(2049)))).toMatchObject({ ok: false });
    expect(parseAgentToolCall(call("get_project_status", "{}", ""))).toMatchObject({ ok: false });
  });
});
