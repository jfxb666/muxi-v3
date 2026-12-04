import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 「实现只有一份」的守卫。
 *
 * 上一轮发现 `tests/cep-entry-selector.test.ts` 把面板里的 `matchesQuery` 抄进测试再测——
 * 产品改坏了测试照样绿。那类问题不靠人眼复查是不可靠的，所以用这条用例盯着：
 *
 * 凡是 `src/renderer/src/lib` 导出的函数，组件、页面与测试都只许**导入**，不许在本文件里
 * 再定义一个同名函数。真要另写一份，就得改名（例如 `formatElapsed` 之于 `formatDuration`），
 * 让差异出现在名字上，而不是藏在一个看不见的分歧里。
 */

const ROOT = join(__dirname, "..");
const LIB_DIR = join(ROOT, "src", "renderer", "src", "lib");
const SCAN_DIRS = [
  join(ROOT, "src", "renderer", "src", "components"),
  join(ROOT, "src", "renderer", "src", "pages"),
  join(ROOT, "src", "renderer", "src", "hooks"),
  join(ROOT, "tests"),
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.snap$/.test(entry)) out.push(full);
  }
  return out;
}

function exportedFunctionNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g)) names.push(match[1]!);
  for (const match of text.matchAll(/export\s+const\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(/g)) names.push(match[1]!);
  return names;
}

function importsName(text: string, name: string): boolean {
  // 只要该名字出现在任何 import 语句里，就认为它来自产品代码（含 `as` 别名）。
  return new RegExp("import[^;]*\\b" + name + "\\b[^;]*from", "s").test(text);
}

function localFunctionDefinitions(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/g)) {
    names.push(match[1]!);
  }
  return names;
}

describe("实现只有一份", () => {
  it("lib 导出的函数，不允许在组件/页面/测试里再定义一份同名实现", () => {
    const libExports = new Set<string>();
    for (const file of walk(LIB_DIR)) {
      for (const name of exportedFunctionNames(readFileSync(file, "utf8"))) libExports.add(name);
    }
    // 扫描本身要有效：lib 里应该有一批导出，否则下面的空结果毫无意义。
    expect(libExports.size).toBeGreaterThan(30);

    const findings: string[] = [];
    for (const dir of SCAN_DIRS) {
      for (const file of walk(dir)) {
        if (file.startsWith(LIB_DIR)) continue;
        const text = readFileSync(file, "utf8");
        for (const name of localFunctionDefinitions(text)) {
          if (!libExports.has(name)) continue;
          if (importsName(text, name)) continue;
          findings.push(relative(ROOT, file).replace(/\\/g, "/") + " 重复定义 " + name);
        }
      }
    }

    expect(findings).toEqual([]);
  });
});
