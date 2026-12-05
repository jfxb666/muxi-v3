import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 渲染层出参类型的棘轮（SPEC-10 §25.170）。
 *
 * `global.d.ts` 里每个 `Promise<unknown>` 都是一处「界面自己断言返回值」的地方：
 * 断错了编译器一句话不说，运行时才在某个字段上崩。这批从 155 处开始，只许减少。
 *
 * 数字是精确值而不是上限：降了却不更新，说明有人绕过了这条记录。
 */
const ROOT = join(__dirname, "..");
const SOURCE = readFileSync(join(ROOT, "src", "renderer", "src", "types", "global.d.ts"), "utf8");
const UNKNOWN_RETURN_BASELINE = 150;

function unknownReturns(): number {
  return [...SOURCE.matchAll(/=>\s*Promise<unknown>/g)].length;
}

describe("渲染层出参类型只减不增", () => {
  it("Promise<unknown> 的数量等于基线", () => {
    expect(unknownReturns()).toBe(UNKNOWN_RETURN_BASELINE);
  });

  it("扫描分组已经类型化，不再出现 unknown", () => {
    const start = SOURCE.indexOf("      scan: {");
    const end = SOURCE.indexOf("      clips: {", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = SOURCE.slice(start, end);
    expect(block).not.toContain("Promise<unknown>");
    expect(block).toContain("ScanResult<ScanRunDto | null>");
  });

  it("行类型只有一份定义：shared/dto 提供，main 转出，界面引用", () => {
    // 曾经把 d.ts 指向 main/services 的 ScanRunRow，`npm run build` 立刻报 TS6059：
    // preload 的 rootDir 是 src/preload，类型 import 也受编译边界约束。
    // 所以定义放在 shared，main 用 re-export 保持原有引用路径不变。
    const dto = readFileSync(join(ROOT, "src", "shared", "dto", "scan.ts"), "utf8");
    expect(dto).toContain("export interface ScanRunRow");
    expect(SOURCE).toContain('import("../../../shared/dto/scan").ScanRunRow');

    const service = readFileSync(join(ROOT, "src", "main", "services", "scan-service.ts"), "utf8");
    expect(service).toContain('import type { ScanRunRow } from "../../shared/dto/scan";');
    expect(service).toContain("export type { ScanRunRow };");
    expect(service).not.toContain("export interface ScanRunRow {");
  });
});
