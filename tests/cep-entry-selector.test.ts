import { describe, expect, it } from "vitest";
import {
  matchesQuery,
  parseEntryMemory,
  pickBatchId,
  pickVariantId,
  serializeEntryMemory,
} from "../src/renderer/src/lib/cep-entry";

// 这组用例从产品代码导入实现。上一版把 matchesQuery 在测试里抄了一遍再测，
// 结果产品改了、测试照旧绿——那种测试只能证明「我抄的版本是对的」。

describe("过滤口径", () => {
  it("大小写不敏感的子串匹配", () => {
    expect(matchesQuery("短剧-A组", "a组")).toBe(true);
    expect(matchesQuery("Short Drama B", "DRAMA")).toBe(true);
    expect(matchesQuery("批次三", "四")).toBe(false);
  });

  it("空查询与纯空白放行全部", () => {
    expect(matchesQuery("任意", "")).toBe(true);
    expect(matchesQuery("任意", "   ")).toBe(true);
  });
});

describe("记忆格式", () => {
  it("读写互逆，且只保留两个字段", () => {
    const text = serializeEntryMemory({ batchId: "b1", variantId: "v1" });
    expect(parseEntryMemory(text)).toEqual({ batchId: "b1", variantId: "v1" });
    expect(JSON.parse(serializeEntryMemory({ batchId: "b1", variantId: "v1" }))).toEqual({ batchId: "b1", variantId: "v1" });
  });

  it("损坏的 JSON、缺字段、类型不对都当作没有记忆", () => {
    expect(parseEntryMemory("{oops")).toBeNull();
    expect(parseEntryMemory(null)).toBeNull();
    expect(parseEntryMemory("")).toBeNull();
    expect(parseEntryMemory('{"batchId":"b1"}')).toBeNull();
    expect(parseEntryMemory('{"batchId":1,"variantId":"v1"}')).toBeNull();
    expect(parseEntryMemory('"just a string"')).toBeNull();
  });
});

describe("默认批次", () => {
  const batches = [{ id: "b1" }, { id: "b2" }];

  it("当前值仍然存在就保留（切批次后不该被记忆拽回去）", () => {
    expect(pickBatchId("b2", { batchId: "b1", variantId: "v1" }, batches)).toBe("b2");
  });

  it("当前值为空时用记忆", () => {
    expect(pickBatchId("", { batchId: "b2", variantId: "v9" }, batches)).toBe("b2");
  });

  it("记忆里的批次已被删除时退回第一个，而不是返回一个不存在的 id", () => {
    expect(pickBatchId("", { batchId: "b_gone", variantId: "v1" }, batches)).toBe("b1");
  });

  it("没有批次时返回空串，调用方据此显示「（无批次）」", () => {
    expect(pickBatchId("", { batchId: "b1", variantId: "v1" }, [])).toBe("");
  });
});

describe("默认方案", () => {
  const variants = [{ id: "v1" }, { id: "v2" }];

  it("当前值仍然存在就保留", () => {
    expect(pickVariantId("v2", { batchId: "b1", variantId: "v1" }, "b1", variants)).toBe("v2");
  });

  it("记忆里的方案属于当前批次时优先于第一个", () => {
    expect(pickVariantId("", { batchId: "b1", variantId: "v2" }, "b1", variants)).toBe("v2");
  });

  it("记忆里的方案属于别的批次时不采用——否则会静默带入另一个批次的方案", () => {
    expect(pickVariantId("", { batchId: "b_other", variantId: "v2" }, "b1", variants)).toBe("v1");
  });

  it("方案被删掉时退回第一个；批次里没有方案时返回空串", () => {
    expect(pickVariantId("", { batchId: "b1", variantId: "v_gone" }, "b1", variants)).toBe("v1");
    expect(pickVariantId("", null, "b1", [])).toBe("");
  });
});
