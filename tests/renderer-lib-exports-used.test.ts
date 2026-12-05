import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `src/renderer/src/lib` 里导出的东西必须有人用（§26.105）。
 *
 * 这一层是纯函数库：导出即承诺。写了却没人调用的导出，要么是接错地方了
 * （`planCheckSummary` 就属于这种，§26.104），要么是死代码。两种都该被看见。
 *
 * 判定：同文件以外，`src/` 或 `tests/` 里出现过这个标识符就算「有人用」。
 * 常量只在内部用就别导出——导出后编译器不再帮你发现它变成了孤儿。
 */
const LIB_DIR = path.join(process.cwd(), "src/renderer/src/lib");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const SOURCES = [...walk(path.join(process.cwd(), "src")), ...walk(path.join(process.cwd(), "tests"))];

function usedElsewhere(file: string, name: string): boolean {
  const pattern = new RegExp(`\\b${name}\\b`);
  return SOURCES.some((candidate) => path.resolve(candidate) !== path.resolve(file) && pattern.test(fs.readFileSync(candidate, "utf8")));
}

describe("渲染层纯函数库没有孤儿导出", () => {
  it("每个 export function/const 都被别处引用", () => {
    const orphans: string[] = [];
    for (const file of walk(LIB_DIR)) {
      const source = fs.readFileSync(file, "utf8");
      const pattern = /export (?:async )?(?:function|const) (\w+)/g;
      for (const match of source.matchAll(pattern)) {
        const name = match[1]!;
        if (!usedElsewhere(file, name)) orphans.push(`${path.relative(process.cwd(), file)}: ${name}`);
      }
    }
    expect(orphans).toEqual([]);
  });
});
