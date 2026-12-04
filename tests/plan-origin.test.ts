import { describe, expect, it } from "vitest";
import type { EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import { batchIdsToFetch, mergeVariantTitles, planOriginLabel } from "../src/renderer/src/lib/plan-origin";

function plan(batchId: string | null): Pick<EditPlanViewDto, "batchId"> {
  return { batchId };
}

describe("planOriginLabel", () => {
  it("批次名与方案标题都有时给出「批次 · 标题」", () => {
    const origin = planOriginLabel({ batchId: "b1", variantId: "v1", batchName: "都市逆袭", variantTitle: "开场打脸" });
    expect(origin.line).toBe("都市逆袭 · 开场打脸");
    expect(origin.batchLabel).toBe("都市逆袭");
    expect(origin.variantLabel).toBe("开场打脸");
  });

  it("只有方案标题时只写标题", () => {
    expect(planOriginLabel({ batchId: null, variantId: "v1", variantTitle: "开场打脸" }).line).toBe("开场打脸");
  });

  it("只有批次名时说清「未关联方案」，不留空白", () => {
    expect(planOriginLabel({ batchId: "b1", variantId: null, batchName: "都市逆袭" }).line).toBe("都市逆袭 · 未关联方案");
  });

  it("都没加载出来时区分「标题未加载」与「不是从方案派生」", () => {
    expect(planOriginLabel({ batchId: "b1", variantId: "v1" }).line).toBe("方案标题未加载");
    expect(planOriginLabel({ batchId: null, variantId: null }).line).toBe("不是从方案派生的计划");
  });

  it("空白标题按缺失处理", () => {
    expect(planOriginLabel({ batchId: "b1", variantId: null, batchName: "   " }).batchLabel).toBeNull();
  });
});

describe("batchIdsToFetch", () => {
  it("只返回未加载过的批次，并按出现顺序去重", () => {
    const plans = [plan("b1"), plan("b2"), plan("b1"), plan("b3")];
    expect(batchIdsToFetch(plans, new Set())).toEqual(["b1", "b2", "b3"]);
  });

  it("跳过已加载批次与没有批次的计划", () => {
    const plans = [plan("b1"), plan(null), plan("b2")];
    expect(batchIdsToFetch(plans, new Set(["b1"]))).toEqual(["b2"]);
  });

  it("有上限，避免一页里把几十个批次全拉一遍", () => {
    const plans = ["b1", "b2", "b3", "b4", "b5"].map(plan);
    expect(batchIdsToFetch(plans, new Set(), 3)).toEqual(["b1", "b2", "b3"]);
  });
});

describe("mergeVariantTitles", () => {
  it("新增标题并保留已有", () => {
    const merged = mergeVariantTitles({ v1: "旧标题" }, [{ id: "v2", title: "新标题" }]);
    expect(merged).toEqual({ v1: "旧标题", v2: "新标题" });
  });

  it("空标题不覆盖已知值", () => {
    const merged = mergeVariantTitles({ v1: "旧标题" }, [{ id: "v1", title: "  " }, { id: "v1", title: null }]);
    expect(merged).toEqual({ v1: "旧标题" });
  });
});
