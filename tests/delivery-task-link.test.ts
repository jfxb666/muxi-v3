import { describe, expect, it } from "vitest";
import { filterTasksByVariant, tasksLinkForVariant, variantFilterLabel } from "../src/renderer/src/lib/delivery-task-link";

describe("从计划回到它的渲染任务（SPEC-10 §25.152）", () => {
  it("有项目与方案才给链接，缺一个就不指路", () => {
    expect(tasksLinkForVariant("p1", "v1")).toBe("/project/p1/tasks?variant=v1");
    expect(tasksLinkForVariant("p1", null)).toBeNull();
    expect(tasksLinkForVariant("", "v1")).toBeNull();
  });

  it("按方案过滤，其它方案的任务不进来", () => {
    const tasks = [{ variant_id: "v1" }, { variant_id: "v2" }, { variant_id: null }];
    expect(filterTasksByVariant(tasks, "v1")).toEqual([{ variant_id: "v1" }]);
  });

  it("没有过滤条件时原样返回同一引用，不做无意义复制", () => {
    const tasks = [{ variant_id: "v1" }];
    expect(filterTasksByVariant(tasks, "")).toBe(tasks);
  });

  it("标签带条数，让人知道清掉筛选会多出多少", () => {
    expect(variantFilterLabel(3)).toBe("只看该方案 · 3 条");
  });
});
