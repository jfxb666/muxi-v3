import { describe, expect, it } from "vitest";
import type { JobFieldPatch } from "../src/main/services/render-service";

/**
 * `JobFieldPatch` 的回归锁。
 *
 * 这块类型存在的理由只有一个：把「状态写入」从「顺手改个字段」里赶出去。
 * 一旦有人为了省事把 `status` 加回这个类型，动态拼出来的 `SET ${fields}` 里又会出现
 * 状态赋值，而全仓文本扫描看不见它（`updateJobFields` 拼的是字段名变量，不是字面量）。
 *
 * 所以这里用 `@ts-expect-error` 把「不允许」写死：删掉下面那行的报错，或把 status 放回类型，
 * `tsc -b` 都会失败。
 */
describe("JobFieldPatch 不允许带 status", () => {
  it("status 不是这个类型的一部分", () => {
    const allowed: JobFieldPatch = {
      progress_percent: 42,
      progress_stage: "rendering",
      checkpoint_ref: null,
      error_code: null,
      error_message: null,
    };
    expect(allowed.progress_percent).toBe(42);

    const forbidden: JobFieldPatch = {
      // @ts-expect-error 状态必须走 transitionJob，不能经 updateJobFields 直写
      status: "running",
    };
    expect(forbidden).toBeDefined();
  });

  it("身份与创建时间同样被排除", () => {
    const patch: JobFieldPatch = {
      // @ts-expect-error id 不可改写
      id: "other",
    };
    expect(patch).toBeDefined();

    const created: JobFieldPatch = {
      // @ts-expect-error created_at 不可改写（类型里是 createdAt，原名同样不许出现）
      created_at: "2026-01-01T00:00:00.000Z",
    };
    expect(created).toBeDefined();
  });
});
