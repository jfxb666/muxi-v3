// B-09 theme.css 重复规则审计脚本（只读分析，不修改文件）。
// 输出：重复选择器清单、声明块完全等价的重复组（可安全合并候选）、媒体查询与 stage 覆盖分布。
import fs from "node:fs";

const file = process.argv[2] || "src/renderer/src/styles/theme.css";
const css = fs.readFileSync(file, "utf8");
const lines = css.split("\n");

// 简易 CSS 解析：逐字符扫描，支持 @media 嵌套一层。
const rules = [];
let i = 0;
let media = null;
let mediaStartLine = 0;
let depth = 0;
let buffer = "";

function lineNumber(index) {
  return css.slice(0, index).split("\n").length;
}

while (i < css.length) {
  const ch = css[i];
  if (ch === "{") {
    if (depth === 0) {
      const selector = buffer.trim().replace(/\s+/g, " ");
      buffer = "";
      if (selector.startsWith("@media")) {
        media = selector;
        mediaStartLine = lineNumber(i);
        depth = 1;
        i += 1;
        // 进入 media：继续扫描内部规则
        let inner = "";
        while (i < css.length) {
          if (css[i] === "{") { depth += 1; i += 1; continue; }
          if (css[i] === "}") {
            depth -= 1;
            if (depth === 0) { i += 1; break; }
            i += 1; continue;
          }
          inner += css[i];
          i += 1;
        }
        // 解析 media 内部规则
        let j = 0;
        while (j < inner.length) {
          if (inner[j] === "{") {
            const sel = inner.slice(0, j).trim().replace(/\s+/g, " ");
            let k = j + 1;
            let d = 1;
            let body = "";
            while (k < inner.length && d > 0) {
              if (inner[k] === "{") d += 1;
              else if (inner[k] === "}") { d -= 1; if (d === 0) break; }
              body += inner[k];
              k += 1;
            }
            if (sel && !sel.startsWith("@")) {
              rules.push({
                selector: sel,
                declarations: body.split(";").map((d) => d.trim().replace(/\s+/g, " ")).filter(Boolean).sort().join(";\n"),
                media,
                line: mediaStartLine + inner.slice(0, j).split("\n").length,
              });
            }
            inner = inner.slice(k + 1);
            j = 0;
            continue;
          }
          j += 1;
        }
        media = null;
        continue;
      }
      // 普通顶层规则
      let j = i + 1;
      let d = 1;
      let body = "";
      while (j < css.length && d > 0) {
        if (css[j] === "{") d += 1;
        else if (css[j] === "}") { d -= 1; if (d === 0) break; }
        body += css[j];
        j += 1;
      }
      rules.push({
        selector,
        declarations: body.split(";").map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean).sort().join(";\n"),
        media: null,
        line: lineNumber(i),
      });
      i = j + 1;
      buffer = "";
      continue;
    }
  }
  buffer += ch;
  i += 1;
}

console.log(`总行数: ${lines.length}`);
console.log(`顶层+媒体内规则总数: ${rules.length}`);
const mediaRules = rules.filter((r) => r.media);
console.log(`媒体查询内规则: ${mediaRules.length}（分布在 ${new Set(mediaRules.map((r) => r.media)).size} 个 @media 块）`);

// 同一选择器出现多次（区分 media 上下文）
const bySelector = new Map();
for (const rule of rules) {
  const key = `${rule.media || ""}::${rule.selector}`;
  if (!bySelector.has(key)) bySelector.set(key, []);
  bySelector.get(key).push(rule);
}
const duplicateSelectors = [...bySelector.entries()].filter(([, list]) => list.length > 1);
console.log(`\n=== 重复选择器（同 media 上下文出现 ≥2 次）：${duplicateSelectors.length} 个 ===`);
for (const [key, list] of duplicateSelectors) {
  console.log(`${key} → ${list.length} 次（行 ${list.map((r) => r.line).join(", ")}）`);
}

// 声明块完全等价的重复组（安全合并候选）
console.log(`\n=== 声明块完全等价的重复组（同 media、同选择器、同声明；仅保留首个可删其余）===`);
let mergeableCount = 0;
for (const [key, list] of duplicateSelectors) {
  const groups = new Map();
  for (const rule of list) {
    if (!groups.has(rule.declarations)) groups.set(rule.declarations, []);
    groups.get(rule.declarations).push(rule);
  }
  for (const [decl, same] of groups) {
    if (same.length > 1) {
      mergeableCount += same.length - 1;
      console.log(`\n[${key}] 行 ${same.map((r) => r.line).join(", ")}（可删 ${same.length - 1} 个重复块）`);
      console.log(decl.split("\n").map((d) => `  ${d};`).join("\n"));
    }
  }
}
console.log(`\n=== 完全等价可安全删除的重复块总数: ${mergeableCount} ===`);

// stage 覆盖检查：theme.css 内常见 stage 类
const stageSelectors = rules.filter((r) => /\.stage|stage-|data-stage|\.qa-|approval/i.test(r.selector));
console.log(`\n含 stage/qa/approval 相关选择器的规则数: ${stageSelectors.length}`);
