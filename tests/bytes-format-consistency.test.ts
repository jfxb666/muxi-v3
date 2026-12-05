import { describe, expect, it } from "vitest";
import { formatBytes as shared } from "../src/shared/bytes";
import { formatBytes as ui } from "../src/renderer/src/components/ui";
import { formatDiskBytes } from "../src/renderer/src/lib/delivery-budget";

/**
 * 「多少字节」只能有一种写法（§26.91）。
 *
 * 之前界面组件里另有一份实现（GB 两位小数），预算与自检用 shared（一位）：
 * 同一个草稿目录在两块地方会显示 2.8 GB 与 2.83 GB。
 */
describe("字节格式化只有一种口径", () => {
  it("同一数值在三处得到同一字符串", () => {
    const samples = [0, 1023, 1536, 2.83 * 1024 ** 3, 3 * 1024 ** 3, 12.34 * 1024 ** 2];
    for (const bytes of samples) {
      expect(ui(bytes)).toBe(shared(bytes));
      expect(formatDiskBytes(bytes)).toBe(shared(bytes));
    }
  });

  it("null 表示「不知道」，不是 0 字节", () => {
    expect(ui(null)).toBe("—");
    expect(ui(undefined)).toBe("—");
  });
});
