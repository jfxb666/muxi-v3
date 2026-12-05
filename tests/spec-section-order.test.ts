import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SPEC 小节编号必须唯一、递增，且从 §26.61 起统一用 `##`（§26.131）。
 *
 * 为什么需要：我在文件末尾追加了几节，写成了 `###`，于是 `grep '^### 26\.'` 看不到它们，
 * 事后想核对「§26.61 到 §26.129 都在不在」时被这个不一致骗过——同级标题用两种写法，
 * 任何按标题级过滤的检查都会漏。三条断言都是源码级事实，不依赖实现细节。
 */
const spec = readFileSync("docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md", "utf8").replace(/\r\n/g, "\n");

interface Section {
  line: number;
  level: number;
  number: string;
}

const sections: Section[] = spec
  .split("\n")
  .map((text, index) => ({ text, line: index + 1 }))
  .flatMap(({ text, line }) => {
    const match = /^(#{2,4}) 26\.(\d+) /.exec(text);
    return match ? [{ line, level: match[1].length, number: match[2] }] : [];
  });

describe("SPEC §26 小节的编号与标题级（§26.131）", () => {
  it("编号唯一：同一节号不允许出现两次", () => {
    const seen = new Map<string, number>();
    const duplicates = sections.filter((section) => {
      const first = seen.get(section.number);
      if (first === undefined) {
        seen.set(section.number, section.line);
        return false;
      }
      return true;
    });
    expect(duplicates.map((section) => `26.${section.number}@L${section.line}`)).toEqual([]);
  });

  it("编号递增：后出现的小节号必须比前面大（插入时最容易写重）", () => {
    const jumps = sections
      .map((section, index) => ({ section, previous: sections[index - 1] }))
      .filter(({ section, previous }) => previous !== undefined && Number(section.number) <= Number(previous.number))
      .map(({ section, previous }) => `26.${previous.number} → 26.${section.number}@L${section.line}`);
    expect(jumps).toEqual([]);
  });

  it("§26.61 起统一用二级标题：三种写法并存会让按标题级 grep 漏节", () => {
    const wrong = sections
      .filter((section) => Number(section.number) >= 61 && section.level !== 2)
      .map((section) => `26.${section.number} 用了 ${"#".repeat(section.level)}（L${section.line}）`);
    expect(wrong).toEqual([]);
  });
});
