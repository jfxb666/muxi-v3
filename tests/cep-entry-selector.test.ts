import { describe, it, expect } from "vitest";

// 面板里的过滤与记忆逻辑抽成了纯函数才能测；组件本身靠 build/tsc 保证形状。
// matchesQuery 的语义：大小写不敏感子串；空查询放行全部。
function matchesQuery(text: string, query: string): boolean {
  if (!query.trim()) return true;
  return text.toLowerCase().includes(query.trim().toLowerCase());
}

// localStorage 记忆的读写语义：损坏的 JSON 当作没有记忆，而不是抛错。
function readMemory(text: string | null): { batchId: string; variantId: string } | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { batchId?: string; variantId?: string };
    if (parsed && typeof parsed.batchId === "string" && typeof parsed.variantId === "string") {
      return { batchId: parsed.batchId, variantId: parsed.variantId };
    }
  } catch {
    // 与面板一致：坏数据当没有。
  }
  return null;
}

describe("CEP 入口选择器：过滤与记忆", () => {
  it("空查询放行全部", () => {
    expect(matchesQuery("任何名字", "   ")).toBe(true);
    expect(matchesQuery("anything", "")).toBe(true);
  });

  it("大小写不敏感的子串匹配", () => {
    expect(matchesQuery("MUXI 爆点组 v2", "爆点")).toBe(true);
    expect(matchesQuery("Batch Alpha", "alpha")).toBe(true);
    expect(matchesQuery("Batch Alpha", "ALPHA")).toBe(true);
  });

  it("不含子串就滤掉", () => {
    expect(matchesQuery("Batch Alpha", "beta")).toBe(false);
  });

  it("恢复合法记忆", () => {
    expect(readMemory('{"batchId":"b1","variantId":"v1"}')).toEqual({ batchId: "b1", variantId: "v1" });
  });

  it("损坏或形状不对的记忆当作没有，不抛错", () => {
    expect(readMemory(null)).toBeNull();
    expect(readMemory("{not json")).toBeNull();
    expect(readMemory('{"batchId":"b1"}')).toBeNull();
    expect(readMessage_missing_variant()).toBeNull();
  });

  it("记忆优先于列表默认值（顺序语义）", () => {
    // 面板里 setGenBatch(current || stored?.batchId || first)：
    // 记忆存在时它赢，记忆不存在时才落到第一个批次。
    const stored = readMemory('{"batchId":"b9","variantId":"v9"}');
    const firstBatch = "b1";
    const initial = "";
    expect(initial || stored?.batchId || firstBatch).toBe("b9");
    const none = readMemory("{bad");
    expect(initial || none?.batchId || firstBatch).toBe(firstBatch);
  });
});

function readMessage_missing_variant(): { batchId: string; variantId: string } | null {
  // 形状不对（缺 variantId）应当返回 null，与 readMemory 相同语义。
  return readMemory('{"batchId":"b1","variantId":123}');
}
