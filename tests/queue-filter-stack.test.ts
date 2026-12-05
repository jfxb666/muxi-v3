import { describe, expect, it } from "vitest";
import { filterStack } from "../src/renderer/src/lib/queue-filter-stack";

/**
 * 筛选栈（§26.139）：三种筛选同时开着时，用一句话说清「筛了几层、都在筛什么」。
 */
describe("筛选栈（§26.139）", () => {
  it("没有筛选时是空串与 0 层（不显示占位文字）", () => {
    expect(filterStack({ plan: null, group: null, planGroup: null })).toEqual({ count: 0, text: "", layers: [] });
  });

  it("只有一层时直接写那一层，不写「筛选 1 项」", () => {
    expect(filterStack({ plan: "已取代 3", group: null, planGroup: null })).toEqual({
      count: 1,
      text: "筛选：已取代 3",
      layers: ["已取代 3"],
    });
  });

  it("多层按「计划档 → 失败归组 → 只看组」固定顺序拼，不随传入顺序变化", () => {
    const stack = filterStack({ plan: "已取代 3", group: "环境类 2", planGroup: "组 …a4xb6t" });
    expect(stack.count).toBe(3);
    expect(stack.text).toBe("筛选 3 项：已取代 3 · 环境类 2 · 组 …a4xb6t");
  });

  it("空白字符串算「没筛」——界面传空串时不该出现一个空层", () => {
    expect(filterStack({ plan: "  ", group: "", planGroup: null })).toEqual({ count: 0, text: "", layers: [] });
  });

  it("null 与空串混着传也不出错（层数只数真的筛了的）", () => {
    const stack = filterStack({ plan: null, group: " 环境类 2 ", planGroup: "" });
    expect(stack.count).toBe(1);
    expect(stack.layers).toEqual(["环境类 2"]);
  });
});
