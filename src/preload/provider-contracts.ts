/**
 * Provider 类 IPC 的**入参**契约（纯类型、无 import，理由见 `ipc-contracts.ts`）。
 *
 * 这些形状此前以匿名 `z.object({...})` 写在 `register-ipc.ts` 的 handler 里，界面各写一份内联类型。
 * 这一组的风险不是排版：`apiKey` 是密钥，`role` 决定哪家模型处理哪类工作，字段错位不会报错，
 * 只会把密钥或模型送到错的地方（§25.164）。
 */

export type AgentModelRole =
  | "story_analysis"
  | "variant_planning"
  | "quality_review"
  | "agent_production_primary"
  | "agent_production_vision"
  | "agent_production_fast"
  | "agent_developer_primary"
  | "agent_developer_code"
  | "agent_developer_fast";

export interface ProviderCreateInput {
  displayName: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  timeoutMs?: number;
  maxRetries?: number;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
}

/** 部分更新：不传的字段保持原值；`apiKey` 只在换密钥时出现（空字符串会被拒）。 */
export interface ProviderUpdateInput {
  providerId: string;
  displayName?: string;
  baseUrl?: string;
  apiKey?: string;
  defaultModel?: string;
  timeoutMs?: number;
  maxRetries?: number;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
}

export interface ProviderIdInput {
  providerId: string;
}

export interface ProviderModelsInput {
  providerId: string;
  refresh?: boolean;
}

export interface ProviderAddModelInput {
  providerId: string;
  modelId: string;
  displayName?: string;
}

export interface ProviderTestModelInput {
  providerId: string;
  modelId?: string;
  jsonMode?: boolean;
  prompt?: string;
}

export interface ProviderSetRoleInput {
  role: AgentModelRole;
  providerId: string;
  model: string;
}

/** 读角色也要求枚举值：拼错的角色名应当报参数错误，而不是返回「未配置」。 */
export interface ProviderGetRoleInput {
  role: AgentModelRole;
}
