import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  projectIdSchema,
  runIdOnlySchema,
  workflowCreateSchema,
  workflowDispatchSchema,
  workflowEventsSchema,
  workflowGcRunSchema,
  workflowInvalidateStageSchema,
  workflowStageRefSchema,
  workflowStageRenderJobsSchema,
} from "../src/shared/schemas/ipc";
import type {
  WorkflowCreateInput,
  WorkflowDispatchInput,
  WorkflowEventsInput,
  WorkflowGcRunInput,
  WorkflowInvalidateStageInput,
  WorkflowProjectInput,
  WorkflowRunInput,
  WorkflowStageRefInput,
  WorkflowStageRenderJobsInput,
} from "../src/preload/workflow-contracts";

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type _Create = Expect<Equal<WorkflowCreateInput, z.input<typeof workflowCreateSchema>>>;
type _Project = Expect<Equal<WorkflowProjectInput, z.input<typeof projectIdSchema>>>;
type _Run = Expect<Equal<WorkflowRunInput, z.input<typeof runIdOnlySchema>>>;
type _Events = Expect<Equal<WorkflowEventsInput, z.input<typeof workflowEventsSchema>>>;
type _RenderJobs = Expect<Equal<WorkflowStageRenderJobsInput, z.input<typeof workflowStageRenderJobsSchema>>>;
type _Dispatch = Expect<Equal<WorkflowDispatchInput, z.input<typeof workflowDispatchSchema>>>;
type _StageRef = Expect<Equal<WorkflowStageRefInput, z.input<typeof workflowStageRefSchema>>>;
type _Invalidate = Expect<Equal<WorkflowInvalidateStageInput, z.input<typeof workflowInvalidateStageSchema>>>;
type _Gc = Expect<Equal<WorkflowGcRunInput, z.input<typeof workflowGcRunSchema>>>;

describe("工作流类 IPC 入参契约（SPEC-10 §25.161）", () => {
  it("九个形状与 zod 的 z.input 完全等价（编译期断言）", () => {
    expect(["_Create", "_Project", "_Run", "_Events", "_RenderJobs", "_Dispatch", "_StageRef", "_Invalidate", "_Gc"].length).toBe(9);
  });

  it("作废阶段必须带预览令牌：没有令牌就不是一次可追溯的作废", () => {
    expect(workflowInvalidateStageSchema.safeParse({ runId: "r", stageId: "s1", reason: "重跑" }).success).toBe(false);
  });

  it("GC 执行必须显式确认（confirm: true），缺省或 false 都拒", () => {
    expect(workflowGcRunSchema.safeParse({ token: "t" }).success).toBe(false);
    expect(workflowGcRunSchema.safeParse({ confirm: false, token: "t" }).success).toBe(false);
  });
});
