import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 导出但没人用的函数是半个 bug（§26.104）。
 *
 * `planCheckSummary` 写了却只在测试里被调用：行内按钮的 title 只给「展开明细」，
 * 用户拿不到「通过 12 · 提示 1」这个比例。
 */
const panel = fs.readFileSync(path.join(process.cwd(), "src/renderer/src/components/DualDeliveryPanel.tsx"), "utf8");

describe("计划检查摘要真的接进了界面", () => {
  it("面板引入了 planCheckSummary 并用在按钮 title 上", () => {
    expect(panel).toContain("planCheckSummary");
    expect(panel).toMatch(/title=\{\`\$\{summary\}｜/);
  });
});
