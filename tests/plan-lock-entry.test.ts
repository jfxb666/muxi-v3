import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 锁定的入口守卫（§26.20）。
 *
 * `muxi:editPlans:lock` 一直在 IPC 层可用，`locked` 也是交付允许的状态之一，但渲染层此前
 * **没有任何入口**：用户走不到「批准这一版作为基线」这一步，locked 只可能由别的调用方产生。
 * 这类「接口有、界面没有」的缺口不会报错，只会安静地缺一块能力，所以用源码断言钉住：
 *
 * 1. 按钮在（testid 固定），点击真的调用 `editPlans.lock`；
 * 2. 走共享确认弹窗（仓库约定：原生 `window.confirm` 会冻结渲染进程且样式脱节）；
 * 3. 只有 validated 的计划能锁（draft 没校验过、rejected 有硬伤、locked 已锁、superseded 都不该出现）。
 */

const PANEL = path.resolve(__dirname, "../src/renderer/src/components/DualDeliveryPanel.tsx");

function panelSource(): string {
  return fs.readFileSync(PANEL, "utf8").replace(/\r\n/g, "\n");
}

describe("锁定入口（渲染层）", () => {
  it("行内有锁定按钮，且真的调用 editPlans.lock", () => {
    const source = panelSource();
    expect(source).toContain('data-testid="plan-row-lock"');
    expect(source).toContain("window.muxi.editPlans.lock(");
  });

  it("用共享确认弹窗，不用原生 window.confirm", () => {
    const source = panelSource();
    expect(source).toContain("useConfirmRequest");
    expect(source).toContain("{dialog}");
    expect(source).not.toContain("window.confirm(");
  });

  it("只有 validated 的计划出现锁定按钮", () => {
    const source = panelSource();
    const at = source.indexOf('data-testid="plan-row-lock"');
    expect(at).toBeGreaterThan(0);
    // 按钮上方的守卫条件必须点名 validated：其它状态要么没校验、要么已定稿、要么已过期。
    const guard = source.slice(Math.max(0, at - 400), at);
    expect(guard).toContain('row.status === "validated"');
  });
});
