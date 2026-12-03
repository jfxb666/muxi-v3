import { describe, expect, it } from "vitest";

import { DELIVERY_ERROR_CODES } from "../src/shared/schemas/delivery-ipc";
import { deliveryErrorCopy } from "../src/renderer/src/lib/delivery-copy";

/**
 * 后端说「可重试」，面板就不能说「别试了」。
 *
 * 这条不变量此前靠人肉对：`qa_failed` 在后端被改成可重试之后，文案表里还写着不可重试，
 * 于是「重试」按钮不出现，用户以为产品坏了。类型无法表达这条（两处都是布尔），
 * 只能用断言把它钉住。
 */

const RETRYABLE = new Set([
  "io_transient",
  "qa_failed",
  "qa_timeout",
  "ffmpeg_exit",
  "capcut_spawn_failed",
  "capcut_lint_failed",
  "recovered_interrupted",
]);

describe("错误码文案与后端语义一致", () => {
  it("每个码都有专属文案（兜底文案不算）", () => {
    const fallback = deliveryErrorCopy("definitely-not-a-code");
    for (const code of DELIVERY_ERROR_CODES) {
      const copy = deliveryErrorCopy(code);
      expect(copy.title).not.toBe(fallback.title);
    }
  });

  it("文案里的 retryable 与后端 RETRYABLE_CODES 一致", () => {
    const mismatched = DELIVERY_ERROR_CODES.filter(
      (code) => deliveryErrorCopy(code).retryable !== RETRYABLE.has(code),
    );
    expect(mismatched).toEqual([]);
  });

  it("未知码（历史任务里的旧码）走兜底而不是抛错", () => {
    expect(deliveryErrorCopy("legacy_code_from_old_build").title).toBeTruthy();
    expect(deliveryErrorCopy(null)).toEqual(deliveryErrorCopy(undefined));
  });
});
