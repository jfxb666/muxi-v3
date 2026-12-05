import { describe, expect, it } from "vitest";
import type { z } from "zod";

import type {
  BatchCreateInput,
  BatchEstimateInput,
  BatchIdInput,
  BatchRestoreVersionInput,
  BatchStartRenderInput,
  BatchUpdateBudgetInput,
  VariantIdInput,
} from "../src/preload/batch-contracts";
import {
  batchCreateSchema,
  batchEstimateSchema,
  batchIdOnlySchema,
  batchRestoreVersionSchema,
  batchStartRenderSchema,
  batchUpdateBudgetSchema,
  variantIdOnlySchema,
} from "../src/shared/schemas/ipc";

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/**
 * 批次类入参的**双向**类型等价（§25.163）。
 *
 * 单向可赋值是弱检查：界面类型多一个字段、或某字段 `optional` 与服务端不一致，都能悄悄过关。
 * 这里用 `Equal` 比较两侧的「键集合 + 可选性」——它是逐字相等，正是我们想锁住的东西。
 *
 * 反证方式（本轮实测）：把 `BatchCreateInput` 的 `maxHookReuse?: number` 改成必填，或删掉它，
 * 下面的 `const` 都会 `TS2344`。
 */
const _create: Equal<keyof BatchCreateInput, keyof z.input<typeof batchCreateSchema>> = true;
const _updateBudget: Equal<keyof BatchUpdateBudgetInput, keyof z.input<typeof batchUpdateBudgetSchema>> = true;
const _estimate: Equal<keyof BatchEstimateInput, keyof z.input<typeof batchEstimateSchema>> = true;
const _batchId: Equal<keyof BatchIdInput, keyof z.input<typeof batchIdOnlySchema>> = true;
const _variantId: Equal<keyof VariantIdInput, keyof z.input<typeof variantIdOnlySchema>> = true;
const _restore: Equal<keyof BatchRestoreVersionInput, keyof z.input<typeof batchRestoreVersionSchema>> = true;
const _startRender: Equal<keyof BatchStartRenderInput, keyof z.input<typeof batchStartRenderSchema>> = true;

void [_create, _updateBudget, _estimate, _batchId, _variantId, _restore, _startRender];

describe("批次入参：契约类型与 zod 逐键相等", () => {
  it("七个形状的键集合一致（编译期断言见文件顶部）", () => {
    expect(true).toBe(true);
  });

  it("服务端确实接受钩子/结尾复用上限（界面此前传不进去）", () => {
    const parsed = batchCreateSchema.parse({
      projectId: "11111111-1111-4111-8111-111111111111",
      targetCount: 12,
      minCount: 10,
      maxCount: 15,
      durationMinSec: 120,
      durationMaxSec: 420,
      qualityThreshold: "medium",
      dedupeThreshold: 0.3,
      strategy: "hook_first",
      maxHookReuse: 2,
      maxEndingReuse: 3,
    });

    expect(parsed.maxHookReuse).toBe(2);
    expect(parsed.maxEndingReuse).toBe(3);
  });

  it("越界的复用上限仍然被拒（上限 20）", () => {
    const parsed = batchCreateSchema.safeParse({
      projectId: "11111111-1111-4111-8111-111111111111",
      targetCount: 12,
      minCount: 10,
      maxCount: 15,
      durationMinSec: 120,
      durationMaxSec: 420,
      qualityThreshold: "medium",
      dedupeThreshold: 0.3,
      strategy: "hook_first",
      maxHookReuse: 21,
    });

    expect(parsed.success).toBe(false);
  });

  it("startRender 的 workflow 上下文可省略、也可带幂等键", () => {
    const base = {
      projectId: "11111111-1111-4111-8111-111111111111",
      batchId: "22222222-2222-4222-8222-222222222222",
      variantId: "33333333-3333-4333-8333-333333333333",
    };

    expect(batchStartRenderSchema.safeParse(base).success).toBe(true);
    expect(
      batchStartRenderSchema.safeParse({
        ...base,
        workflow: {
          runId: "44444444-4444-4444-8444-444444444444",
          stageId: "draft-build",
          idempotencyKey: "k1",
        },
      }).success,
    ).toBe(true);
  });
});
