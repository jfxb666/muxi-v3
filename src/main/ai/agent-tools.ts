import { z } from "zod";
import type { ChatToolCall } from "./provider-adapter";

const emptyArgsSchema = z.object({}).strict();

export const MAX_AGENT_TOOL_CALLS_PER_ROUND = 4;

export const AGENT_TOOL_DEFINITIONS: Array<{
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> = [{
  type: "function",
  function: {
    name: "get_project_status",
    description: "读取当前项目最新的安全统计。只读，不会启动任务，也不会读取文件路径、文件名或媒体内容。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
}];

export function parseAgentToolCall(call: ChatToolCall):
  | { ok: true; name: "get_project_status" }
  | { ok: false; error: string } {
  if (!call.id || call.id.length > 128) return { ok: false, error: "INVALID_TOOL_CALL：工具调用 ID 无效" };
  if (call.function.name !== "get_project_status") {
    return { ok: false, error: "TOOL_NOT_ALLOWED：该工具不在当前会话的只读白名单中" };
  }
  if (call.function.arguments.length > 2048) {
    return { ok: false, error: "INVALID_ARGUMENTS：工具参数过长" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.function.arguments);
  } catch {
    return { ok: false, error: "INVALID_ARGUMENTS：工具参数不是有效 JSON" };
  }
  if (!emptyArgsSchema.safeParse(parsed).success) {
    return { ok: false, error: "INVALID_ARGUMENTS：该只读工具不接受任何参数" };
  }
  return { ok: true, name: "get_project_status" };
}
