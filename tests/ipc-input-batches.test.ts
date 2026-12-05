import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  assignOutrosSchema,
  assignTemplatesSchema,
  packagingAssignmentsSchema,
  savePlanSchema,
} from "../src/shared/schemas/ipc";
import type {
  BatchAssignOutrosInput,
  BatchAssignTemplatesInput,
  BatchPackagingAssignmentsInput,
  BatchSavePlanInput,
} from "../src/preload/batch-contracts";

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type _Templates = Expect<Equal<BatchAssignTemplatesInput, z.input<typeof assignTemplatesSchema>>>;
type _Outros = Expect<Equal<BatchAssignOutrosInput, z.input<typeof assignOutrosSchema>>>;
type _Packaging = Expect<Equal<BatchPackagingAssignmentsInput, z.input<typeof packagingAssignmentsSchema>>>;
type _SavePlan = Expect<Equal<BatchSavePlanInput, z.input<typeof savePlanSchema>>>;

const U = "11111111-1111-4111-8111-111111111111";

describe("批次类 IPC 入参契约（SPEC-10 §25.160）", () => {
  it("四个形状与 zod 的 z.input 完全等价（编译期断言）", () => {
    expect(["_Templates", "_Outros", "_Packaging", "_SavePlan"].length).toBe(4);
  });

  it("命名 schema 仍在执行时做范围校验：空数组与超长列表会被拒", () => {
    expect(assignTemplatesSchema.safeParse({ batchId: U, templateIds: [] }).success).toBe(false);
    const tooMany = Array.from({ length: 101 }, () => U);
    expect(assignOutrosSchema.safeParse({ batchId: U, outroIds: tooMany }).success).toBe(false);
  });

  it("savePlan 的 candidateId 允许为空（整集段没有候选），但必须显式给出", () => {
    const ok = savePlanSchema.safeParse({
      variantId: U,
      segments: [{ candidateId: null, assetId: U, startMs: 0, endMs: 1000 }],
    });
    expect(ok.success).toBe(true);
    const missing = savePlanSchema.safeParse({ variantId: U, segments: [{ startMs: 0, endMs: 1000 }] });
    expect(missing.success).toBe(false);
  });
});
