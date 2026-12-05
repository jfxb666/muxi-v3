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

describe("筛选后的覆盖度（§26.140）", () => {
  it("筛掉了一部分时补一句「队列 N 条中 M 条在显示」", () => {
    const stack = filterStack({ plan: "失败 2", group: null, planGroup: null }, { shown: 2, total: 9 });
    expect(stack.text).toBe("筛选：失败 2（队列 9 条中 2 条在显示）");
  });

  it("一条都没筛掉时不补（说了等于没说）", () => {
    const stack = filterStack({ plan: "失败 2", group: null, planGroup: null }, { shown: 9, total: 9 });
    expect(stack.text).toBe("筛选：失败 2");
  });

  it("没筛时即使给了总数也不出现任何文字", () => {
    expect(filterStack({ plan: null, group: null, planGroup: null }, { shown: 0, total: 9 }).text).toBe("");
  });

  it("总数缺失/负数/小数都不写出奇怪的句子", () => {
    expect(filterStack({ plan: "失败 2", group: null, planGroup: null }, { shown: 2, total: Number.NaN }).text).toBe("筛选：失败 2");
    expect(filterStack({ plan: "失败 2", group: null, planGroup: null }, { shown: 2, total: -1 }).text).toBe("筛选：失败 2");
    expect(filterStack({ plan: "失败 2", group: null, planGroup: null }, { shown: 1.6, total: 4.8 }).text).toBe(
      "筛选：失败 2（队列 4 条中 1 条在显示）",
    );
  });
});
