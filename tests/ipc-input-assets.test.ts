import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { assetIdSchema, importAssetSchema, projectIdSchema } from "../src/shared/schemas/ipc";
import type { AssetImportInput, AssetProjectInput, AssetRefInput } from "../src/preload/asset-contracts";

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type _Import = Expect<Equal<AssetImportInput, z.input<typeof importAssetSchema>>>;
type _List = Expect<Equal<AssetProjectInput, z.input<typeof projectIdSchema>>>;
type _Remove = Expect<Equal<AssetRefInput, z.input<typeof assetIdSchema>>>;

describe("素材类 IPC 入参契约（SPEC-10 §25.162）", () => {
  it("三个形状与 zod 的 z.input 完全等价（编译期断言）", () => {
    expect(["_Import", "_List", "_Remove"].length).toBe(3);
  });

  it("导入路径不能为空：空串会在服务端变成「没有文件」的模糊错误", () => {
    expect(importAssetSchema.safeParse({ projectId: "p", filePath: "" }).success).toBe(false);
  });
});
