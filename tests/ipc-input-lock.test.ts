import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 入参锁的「存在性」守卫。
 *
 * 第 53 轮给每个 channel 加了一行编译期断言（`LockInput<入参DTO, SchemaInputOf<typeof schema>>`），
 * 但那行代码本身没有守卫：删掉它 `tsc` 依旧通过，而它会悄悄失去全部保护。
 * 这里把「handler 实际用到的 schema」与「声明了锁的 schema」变成必须相等的两个集合。
 *
 * 注意嵌套 schema：`reviseSegmentSchema`、`deliveryStatusSchema` 是别的 schema 的子结构，
 * 不会出现在 `parseInput(...)` 里，因此不参与比较——否则这条用例会长期带一个假的失败。
 */

const ROOT = join(__dirname, "..");
const SOURCE = readFileSync(join(ROOT, "src", "main", "ipc", "register-delivery-ipc.ts"), "utf8");

function schemasUsedByHandlers(): Set<string> {
  const used = new Set<string>();
  for (const match of SOURCE.matchAll(/parseInput\(\s*(\w+)\s*,/g)) used.add(match[1]!);
  return used;
}

function schemasWithLock(): Set<string> {
  const locked = new Set<string>();
  for (const match of SOURCE.matchAll(/LockInput<[^,]+,\s*SchemaInputOf<typeof (\w+)>>/g)) locked.add(match[1]!);
  return locked;
}

function declaredSchemas(): Set<string> {
  return new Set([...SOURCE.matchAll(/const (\w+Schema)\s*=/g)].map((match) => match[1]!));
}

describe("入参锁覆盖每个被 handler 使用的 schema", () => {
  it("用到的 schema 与声明了锁的 schema 完全一致——漏一个就等于那个 channel 没有闸门", () => {
    const used = [...schemasUsedByHandlers()].sort();
    const locked = [...schemasWithLock()].sort();
    expect(used.length).toBeGreaterThan(10);
    expect(locked).toEqual(used);
  });

  it("锁不会指向不存在的 schema（改名后漏改锁会在这里红）", () => {
    const declared = [...declaredSchemas()];
    const stray = [...schemasWithLock()].filter((name) => !declared.includes(name));
    expect(stray).toEqual([]);
  });

  it("锁表不是一两条占位——按 schema 覆盖，而不是按 channel 逐条计",
    () => {
      // 一个 schema 可能服务多个 channel（例如 jobIdSchema 服务于 get/cancel/retry/diagnose），
      // 所以这里断言的是「锁条目数 ≥ 被覆盖的 schema 数」，而不是 channel 数。
      const lockedEntries = [...SOURCE.matchAll(/^\s{2}\w+:\s*LockInput</gm)].length;
      const covered = schemasWithLock().size;
      expect(lockedEntries).toBeGreaterThan(15);
      expect(lockedEntries).toBeGreaterThanOrEqual(covered);
    });
});
