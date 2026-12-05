import { describe, expect, it } from "vitest";
import { filterMemoryKey, parseFilterMemory, serializeFilterMemory } from "../src/renderer/src/lib/queue-filter-memory";

/**
 * 队列筛选的记忆（§26.141）：跨页面回来还是原样，读坏了就退回「没有筛选」。
 */
describe("队列筛选的记忆（§26.141）", () => {
  it("按项目隔离的键：同一套前缀策略，不撞 §25.148 的计划记忆", () => {
    expect(filterMemoryKey("p1")).toBe("muxi.cep.queueFilters.p1");
    expect(filterMemoryKey("p1")).not.toBe(filterMemoryKey("p2"));
  });

  it("往返一致：档位、失败归组、只看组三层都记得住", () => {
    const memory = { planView: { kind: "bucket", bucket: "failed" } as const, filter: "retryable", planOnly: "plan_a" };
    const raw = serializeFilterMemory(memory);
    expect(raw).not.toBeNull();
    expect(parseFilterMemory(raw)).toEqual(memory);
  });

  it("三层都空时不写（存一个空对象只会让下次判断更绕）", () => {
    expect(serializeFilterMemory({ planView: null, filter: null, planOnly: null })).toBeNull();
    expect(parseFilterMemory(null)).toBeNull();
    expect(parseFilterMemory("")).toBeNull();
  });

  it("坏 JSON / 非对象 / 空字符串都退回没有筛选，不抛错", () => {
    expect(parseFilterMemory("{")).toBeNull();
    expect(parseFilterMemory("[]")).toBeNull();
    expect(parseFilterMemory("{}")).toBeNull();
  });

  it("认不出的档位不解释成筛选（旧版本残留不该变成「筛出空结果」）", () => {
    expect(parseFilterMemory(JSON.stringify({ planView: { kind: "bucket", bucket: "ancient" } }))).toBeNull();
    expect(parseFilterMemory(JSON.stringify({ planView: { kind: "plan" }, filter: "retryable" }))).toEqual({
      planView: null,
      filter: "retryable",
      planOnly: null,
    });
  });

  it("只看组只记计划 id，长度被截断（不把异常长的串整段存回界面）", () => {
    const parsed = parseFilterMemory(JSON.stringify({ planOnly: "p".repeat(200) }));
    expect(parsed?.planOnly).toHaveLength(64);
  });
});
