import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * 交付 DTO 的字段有没有被界面用过（SPEC-10 §26.19）。
 *
 * 起因很具体：`EditPlanViewDto.checks` 一路穿过 IPC 到了渲染层，却一行都没渲染——
 * `§26.13`–`§26.17` 加的那些提示因此等于不存在。这类「数据到了、没人用」只能靠扫描
 * 发现，肉眼撞见靠运气。
 *
 * **两条判据要一起看**：
 * 1. 字段在渲染层出现过（`job.status`、`{ row.lockedAt }` 都算）；
 * 2. 那个出现的地方本身活着——渲染层的每个导出函数都要有别的文件引用它。
 *
 * 只做第一条会漏：把字段塞进一个没人调用的 helper，扫描照样算「用过」。我第一次
 * 验证时就撞上了这个假绿（删掉组件的调用，测试仍然全绿），所以补了第二条。
 */

const DTO_FILE = "src/shared/schemas/delivery-ipc.ts";
const LIB_FILE = "src/renderer/src/lib/delivery-plan-view.ts";

/**
 * 允许「不出现」的字段，必须写清理由：
 * - `draftExportId`：内部外键，界面用 `draftPath` 更直接；它的作用是让诊断包和
 *   `draft_exports` 对得上，不是给人看的。
 */
const ALLOWED_UNUSED: Record<string, string[]> = {
  DeliveryJobViewDto: ["draftExportId"],
};

/** 只有测试直接调用的函数（不接界面，接测试），列在这里并写明用途。 */
const LIB_ONLY_EXPORTS = new Set<string>();

function fieldsOf(interfaceName: string): string[] {
  const source = fs.readFileSync(DTO_FILE, "utf8");
  const start = source.indexOf(`export interface ${interfaceName} {`);
  if (start < 0) throw new Error(`找不到 DTO：${interfaceName}`);
  const body = source.slice(start, source.indexOf("\n}", start));
  return [...body.matchAll(/^\s{2}([a-zA-Z][\w]*)\??:/gm)].map((match) => match[1]!);
}

function rendererFiles(scope = "src/renderer/src"): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(scope);
  return files;
}

describe("交付 DTO 字段使用率", () => {
  const text = rendererFiles().map((file) => fs.readFileSync(file, "utf8")).join("\n");

  for (const name of ["EditPlanViewDto", "DeliveryJobViewDto", "DeliveryAggregateDto"]) {
    it(`${name} 没有未被引用的字段（除了白名单）`, () => {
      const allowed = ALLOWED_UNUSED[name] ?? [];
      const fields = fieldsOf(name);
      const unused = fields.filter(
        (field) => !allowed.includes(field) && !new RegExp(`\\b${field}\\b`).test(text)
      );

      expect(unused, `${name} 里这些字段界面从没引用过：${unused.join("、")}`).toEqual([]);
    });
  }

  it("白名单里的字段确实仍未出现（用了就该从白名单删掉）", () => {
    for (const [name, allowed] of Object.entries(ALLOWED_UNUSED)) {
      const fields = fieldsOf(name);
      for (const field of allowed) {
        expect(fields, `${name} 已经没有 ${field} 字段了，请从白名单删除`).toContain(field);
        expect(
          new RegExp(`\\b${field}\\b`).test(text),
          `${field} 已经被界面引用，请从白名单删除`
        ).toBe(false);
      }
    }
  });

  it("计划视图的导出函数都有界面在调用（helper 死了，字段就跟着死）", () => {
    const lib = fs.readFileSync(LIB_FILE, "utf8");
    const exports = [...lib.matchAll(/^export function ([a-zA-Z][\w]*)/gm)].map((match) => match[1]!);
    expect(exports.length).toBeGreaterThan(5);
    const others = rendererFiles()
      .filter((file) => file.replace(/\\/g, "/") !== LIB_FILE)
      .map((file) => fs.readFileSync(file, "utf8"))
      // 去掉 import 语句：只被 import、从不调用的导出同样是死的。
      .map((code) => code.split("\n").filter((line) => !/^\s*import\b/.test(line)).join("\n"))
      .join("\n");
    const dead = exports.filter(
      (name) => !LIB_ONLY_EXPORTS.has(name) && !new RegExp(`\\b${name}\\b`).test(others)
    );

    expect(dead, `这些导出没有任何界面文件引用：${dead.join("、")}`).toEqual([]);
  });
});
