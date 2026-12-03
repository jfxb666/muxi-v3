import { z } from "zod";
import type { ChatToolCall } from "./provider-adapter";

export const MAX_AGENT_TOOL_CALLS_PER_ROUND = 4;

export type AgentReadToolName =
  | "get_project_status"
  | "list_pending_candidates"
  | "get_story_threads"
  | "get_batch_plan"
  | "get_recent_tasks"
  | "get_env_health";

export interface AgentToolArguments {
  limit?: number;
  filter?: "all" | "active" | "failed" | "done";
}

export type ParsedAgentToolCall =
  | { ok: true; name: AgentReadToolName; args: AgentToolArguments }
  | { ok: false; error: string };

const emptyArgs = z.object({}).strict();
const limitArgs = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict();
const recentTasksArgs = z.object({
  limit: z.number().int().min(1).max(20).optional(),
  filter: z.enum(["all", "active", "failed", "done"]).optional(),
}).strict();

const TOOL_SCHEMAS: Record<AgentReadToolName, z.ZodTypeAny> = {
  get_project_status: emptyArgs,
  list_pending_candidates: limitArgs,
  get_story_threads: limitArgs,
  get_batch_plan: limitArgs,
  get_recent_tasks: recentTasksArgs,
  get_env_health: emptyArgs,
};

const LIMIT_PARAMETER = {
  type: "object",
  properties: {
    limit: { type: "integer", minimum: 1, maximum: 20, description: "最多返回几条，默认 8" },
  },
  additionalProperties: false,
};

/**
 * 生产 Agent 的只读工具白名单。
 * 写操作（扫描、场景切分、转写）不在这里：它们只能由用户在主进程确认后触发。
 */
export const AGENT_TOOL_DEFINITIONS: Array<{
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> = [
  {
    type: "function",
    function: {
      name: "get_project_status",
      description: "读取当前项目最新统计：素材、场景证据、转写、候选、渲染与导出数量，以及最近一次扫描结果。只读，不返回路径、文件名或媒体内容。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "list_pending_candidates",
      description: "读取当前项目待人工审核的高光候选：数量、时长、置信度、证据状态和简短理由。只读，不返回原视频路径或文件名。",
      parameters: LIMIT_PARAMETER,
    },
  },
  {
    type: "function",
    function: {
      name: "get_story_threads",
      description: "读取当前项目已建立的剧情知识：人物/事件/关系/剧情线数量，以及每条剧情线的类型、标题、审核状态和关联事件数。只读。",
      parameters: LIMIT_PARAMETER,
    },
  },
  {
    type: "function",
    function: {
      name: "get_batch_plan",
      description: "读取当前项目的批次与编排方案：批次状态、目标条数、时长区间、已生成方案数量和方案校验状态。只读。",
      parameters: LIMIT_PARAMETER,
    },
  },
  {
    type: "function",
    function: {
      name: "get_recent_tasks",
      description: "读取当前项目最近的渲染任务：状态、进度、QA 结论、人工批准结论和失败原因。只读，不返回成片路径。",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 20, description: "最多返回几条，默认 8" },
          filter: { type: "string", enum: ["all", "active", "failed", "done"], description: "任务筛选，默认 all" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_env_health",
      description: "读取本机运行环境自检结果：FFmpeg、FFprobe、本地 ASR、剪映草稿库是否可用。只读，不返回本机绝对路径。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
];

export function isAgentReadToolName(name: string): name is AgentReadToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, name);
}

export function parseAgentToolCall(call: ChatToolCall): ParsedAgentToolCall {
  if (!call.id || call.id.length > 128) return { ok: false, error: "INVALID_TOOL_CALL：工具调用 ID 无效" };
  const name = call.function.name;
  if (!isAgentReadToolName(name)) {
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
  const validated = TOOL_SCHEMAS[name].safeParse(parsed);
  if (!validated.success) {
    return { ok: false, error: "INVALID_ARGUMENTS：工具参数不符合该工具的约定" };
  }
  return { ok: true, name, args: validated.data as AgentToolArguments };
}
