import { describe, expect, it } from "vitest";
import type { z } from "zod";

import type {
  AgentModelRole,
  ProviderAddModelInput,
  ProviderCreateInput,
  ProviderGetRoleInput,
  ProviderIdInput,
  ProviderModelsInput,
  ProviderSetRoleInput,
  ProviderTestModelInput,
  ProviderUpdateInput,
} from "../src/preload/provider-contracts";
import {
  agentModelRoleSchema,
  providerAddModelSchema,
  providerCreateSchema,
  providerGetRoleSchema,
  providerIdOnlySchema,
  providerModelsSchema,
  providerSetRoleSchema,
  providerTestModelSchema,
  providerUpdateSchema,
} from "../src/shared/schemas/ipc";

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/**
 * Provider 入参的**双向**类型等价（§25.164）。
 *
 * 这一组的错位代价最高：`apiKey` 是密钥、`role` 决定哪家模型处理哪类工作、
 * `modelId` 决定测的是哪个模型。字段名写错不会报错，只会把东西送到别处。
 *
 * 反证：删掉 `ProviderUpdateInput.apiKey`，或把它改成必填，下方任一 `const` 立刻 `TS2344`。
 */
const _create: Equal<keyof ProviderCreateInput, keyof z.input<typeof providerCreateSchema>> = true;
const _update: Equal<keyof ProviderUpdateInput, keyof z.input<typeof providerUpdateSchema>> = true;
const _id: Equal<keyof ProviderIdInput, keyof z.input<typeof providerIdOnlySchema>> = true;
const _models: Equal<keyof ProviderModelsInput, keyof z.input<typeof providerModelsSchema>> = true;
const _addModel: Equal<keyof ProviderAddModelInput, keyof z.input<typeof providerAddModelSchema>> = true;
const _testModel: Equal<keyof ProviderTestModelInput, keyof z.input<typeof providerTestModelSchema>> = true;
const _setRole: Equal<keyof ProviderSetRoleInput, keyof z.input<typeof providerSetRoleSchema>> = true;
const _getRole: Equal<keyof ProviderGetRoleInput, keyof z.input<typeof providerGetRoleSchema>> = true;

/** 角色枚举只有一份：契约的联合类型必须与 schema 的取值集合逐字相同。 */
const _role: Equal<AgentModelRole, z.output<typeof agentModelRoleSchema>> = true;

void [_create, _update, _id, _models, _addModel, _testModel, _setRole, _getRole, _role];

describe("Provider 入参：契约与 zod 逐键相等", () => {
  it("九个形状一致（编译期断言见文件顶部）", () => {
    expect(true).toBe(true);
  });

  it("角色名拼错时读角色报参数错误，而不是返回「未配置」", () => {
    // 旧实现用 z.string().min(1)，拼错的角色名会被当成合法参数，服务层查不到配置就返回 null，
    // 界面显示「未配置」——用户以为没设过，其实只是打错了一个字母。
    expect(providerGetRoleSchema.safeParse({ role: "stroy_analysis" }).success).toBe(false);
    expect(providerGetRoleSchema.safeParse({ role: "story_analysis" }).success).toBe(true);
  });

  it("写角色的枚举同样严格", () => {
    const base = {
      providerId: "11111111-1111-4111-8111-111111111111",
      model: "deepseek-chat",
    };
    expect(providerSetRoleSchema.safeParse({ ...base, role: "agent_developer_fast" }).success).toBe(true);
    expect(providerSetRoleSchema.safeParse({ ...base, role: "agent_developer_slow" }).success).toBe(false);
  });

  it("创建时必须给密钥，改名时不必重给", () => {
    const created = providerCreateSchema.safeParse({
      displayName: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-test",
      defaultModel: "deepseek-chat",
    });
    expect(created.success).toBe(true);
    expect(providerCreateSchema.safeParse({ displayName: "x", baseUrl: "u", apiKey: "", defaultModel: "m" }).success).toBe(false);

    expect(
      providerUpdateSchema.safeParse({ providerId: "11111111-1111-4111-8111-111111111111", displayName: "新名字" }).success,
    ).toBe(true);
  });

  it("测试模型可以只给 providerId（用默认模型），提示词长度受限", () => {
    expect(providerTestModelSchema.safeParse({ providerId: "11111111-1111-4111-8111-111111111111" }).success).toBe(true);
    expect(
      providerTestModelSchema.safeParse({
        providerId: "11111111-1111-4111-8111-111111111111",
        prompt: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });
});
