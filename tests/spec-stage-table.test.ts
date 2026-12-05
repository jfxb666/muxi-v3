import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * §26.6 是「旧版十个阶段 → 新版落点」的对照表：它最容易腐坏，因为表格不会被 tsc 看、
 * 也不会被符号测试看。本轮（第一百八十二轮）就是被它坑了一次：表里写着 `ocr` 缺，
 * 而字幕派生与烧录早在 §25.123 就落地了——读者会照着表去补一个已经不缺的东西。
 *
 * 所以这里把表当数据结构检查：每行点到的源码路径必须存在，`ocr` 行必须点名真正的落点，
 * 结论行不许再声称「仍是真实缺口」。
 */
const specPath = path.resolve(__dirname, "../docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md");
const source = fs.readFileSync(specPath, "utf8").replace(/\r\n/g, "\n");

function section(title: string): string {
  const start = source.indexOf(title);
  if (start < 0) throw new Error("缺少小节：" + title);
  const rest = source.slice(start + title.length);
  const next = rest.search(/\n###? /);
  return next < 0 ? rest : rest.slice(0, next);
}

/** src 下所有文件名，用于解析表里只写文件名的引用。 */
function srcFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) out.push(entry.name);
    }
  };
  walk(path.resolve(__dirname, "../src"));
  return out;
}

const stageTable = section("### 26.6 ");
const rows = stageTable.split("\n").filter((line) => line.startsWith("| `"));

describe("§26.6 阶段对照表必须与代码一致", () => {
  it("表里有十行，每行都点名一个落点", () => {
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      const cells = row.split("|").map((cell) => cell.trim());
      expect(cells[2]!.length).toBeGreaterThan(0);
      expect(cells[3]!.length).toBeGreaterThan(0);
    }
  });

  it("每行提到的源码文件都真实存在（裸文件名按 src 下唯一同名文件解析）", () => {
    const mentioned = new Set<string>();
    for (const row of rows) {
      for (const match of row.matchAll(/`([A-Za-z0-9_./-]+\.ts)`/g)) mentioned.add(match[1]!);
    }
    expect(mentioned.size).toBeGreaterThanOrEqual(4);
    const missing = [...mentioned].filter((file) => {
      if (file.includes("/")) return !fs.existsSync(path.resolve(__dirname, "..", file));
      // 表里有些只写文件名（`edit-plan-silence.ts`），按 src 下同名文件解析。
      return !srcFiles().includes(file);
    });
    expect(missing).toEqual([]);
  });

  it("`ocr` 行指向真正的落点，而不是写着「缺」", () => {
    const ocrRow = rows.find((row) => row.startsWith("| `ocr`"));
    expect(ocrRow).toBeDefined();
    expect(ocrRow).toContain("captionsForPlan");
    expect(ocrRow).toContain("burnDecision");
    expect(ocrRow).not.toContain("**缺**");
  });

  it("结论行不再声称还有缺口（第一百八十二轮核对后十项齐备）", () => {
    expect(stageTable).not.toContain("仍是真实缺口");
    expect(stageTable).toContain("十项");
  });
});
