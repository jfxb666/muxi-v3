import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  applyRelocationSchema,
  createProjectSchema,
  planRelocationSchema,
  projectIdSchema,
  relinkProjectRootSchema,
  renameProjectSchema,
} from "../src/shared/schemas/ipc";
import type {
  ProjectApplyRelocationInput,
  ProjectCreateInput,
  ProjectIdInput,
  ProjectRelinkInput,
  ProjectRelocationPlanInput,
  ProjectRenameInput,
} from "../src/preload/project-contracts";

/**
 * 入参契约与 zod 的双向等价（SPEC-10 §25.159）。
 *
 * `Equal` 是双向包含：任何一边多一个字段、少一个字段、把可选写成必填，都会编译失败。
 * 这正是第 158 轮那类漂移（`plan: unknown` 掩盖了真实结构）的防线。
 */
type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type _Create = Expect<Equal<ProjectCreateInput, z.input<typeof createProjectSchema>>>;
type _Id = Expect<Equal<ProjectIdInput, z.input<typeof projectIdSchema>>>;
type _Rename = Expect<Equal<ProjectRenameInput, z.input<typeof renameProjectSchema>>>;
type _Relink = Expect<Equal<ProjectRelinkInput, z.input<typeof relinkProjectRootSchema>>>;
type _Plan = Expect<Equal<ProjectRelocationPlanInput, z.input<typeof planRelocationSchema>>>;
type _Apply = Expect<Equal<ProjectApplyRelocationInput, z.input<typeof applyRelocationSchema>>>;

describe("项目类 IPC 入参契约（SPEC-10 §25.159）", () => {
  it("六个形状与 zod 的 z.input 完全等价（编译期断言，运行期只需恒真）", () => {
    expect(["_Create", "_Id", "_Rename", "_Relink", "_Plan", "_Apply"].length).toBe(6);
  });

  it("搬迁计划必须带 digest 与 entries：界面不能再传 unknown 糊过去", () => {
    const parsed = applyRelocationSchema.safeParse({ projectId: "p", plan: {}, confirmation: "确认迁移素材路径" });
    expect(parsed.success).toBe(false);
  });
});
