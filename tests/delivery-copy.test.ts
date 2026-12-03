import { describe, expect, it } from "vitest";
import { canRetry, deliveryErrorCopy, deliveryStageCopy } from "../src/renderer/src/lib/delivery-copy";

/**
 * 文案层是"用户体验的最后一道合同"：错误码必须给出可执行的下一步，
 * 重试可用性必须只由后端 retryable + 剩余次数决定（前端不另造规则）。
 */

describe("deliveryErrorCopy", () => {
  it("已知错误码给出中文标题、下一步与可重试性", () => {
    const copy = deliveryErrorCopy("ffmpeg_exit");
    expect(copy.title).toBe("渲染中断");
    expect(copy.hint).toMatch(/重试/);
    expect(copy.retryable).toBe(true);
  });

  it("致命错误（素材丢失）明确说明不能重试的原因", () => {
    const copy = deliveryErrorCopy("source_missing");
    expect(copy.retryable).toBe(false);
    expect(copy.hint).toMatch(/重新导入|重新探测/);
  });

  it("未知错误码不会吞掉，退化为通用文案", () => {
    const copy = deliveryErrorCopy("something_new");
    expect(copy.title).toBe("交付失败");
    expect(copy.retryable).toBe(false);
  });

  it("null / undefined 也不抛错", () => {
    expect(deliveryErrorCopy(null).title).toBe("交付失败");
    expect(deliveryErrorCopy(undefined).title).toBe("交付失败");
  });

  it("所有可重试码的 hint 都指向重试（不然用户点不到按钮）", () => {
    const codes = ["ffmpeg_exit", "io_transient", "capcut_spawn_failed", "capcut_lint_failed", "qa_failed", "qa_timeout"];
    for (const code of codes) {
      const copy = deliveryErrorCopy(code);
      expect(copy.retryable, code).toBe(true);
      expect(copy.hint, code).toMatch(/重试|重新生成/);
    }
  });
});

describe("deliveryStageCopy", () => {
  it("已知阶段显示中文，未知阶段原样显示（便于反馈时定位）", () => {
    expect(deliveryStageCopy("rendering")).toBe("渲染中");
    expect(deliveryStageCopy("new_stage")).toBe("new_stage");
    expect(deliveryStageCopy(null)).toBe("");
  });
});

describe("canRetry", () => {
  it("后端说不可重试 → 一律不可重试", () => {
    expect(canRetry(false, 1, 3)).toBe(false);
    expect(canRetry(undefined, 1, 3)).toBe(false);
  });

  it("次数用尽 → 隐藏重试（避免用户点了必然失败）", () => {
    expect(canRetry(true, 3, 3)).toBe(false);
    expect(canRetry(true, 2, 3)).toBe(true);
  });

  it("缺次数信息时按后端结论放行", () => {
    expect(canRetry(true, null, null)).toBe(true);
  });
});
