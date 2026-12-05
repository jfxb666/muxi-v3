import { describe, expect, it } from "vitest";
import { filterAcceptanceLines, parseAcceptanceArgs } from "../scripts/acceptance-report.mjs";

/**
 * `npm run acceptance -- --only <子句>` 的参数解析（§26.125）。
 *
 * 子集运行是调试用的，关键是**不能污染全量快照**：只跑「取消」那几条却覆盖
 * acceptance-table.json，下一次全量表格会把其余结果全记成「消失」。
 */
describe("验收脚本的 --only 参数", () => {
  it("--only 后跟子句", () => {
    expect(parseAcceptanceArgs(["--only", "取消"])).toEqual({ only: "取消" });
  });

  it("--only=子句 也认", () => {
    expect(parseAcceptanceArgs(["--only=取消"])).toEqual({ only: "取消" });
  });

  it("没有参数时按全量跑", () => {
    expect(parseAcceptanceArgs([])).toEqual({ only: null });
    expect(parseAcceptanceArgs(["--verbose"])).toEqual({ only: null });
  });

  it("--only 后面空着当成没给", () => {
    expect(parseAcceptanceArgs(["--only="])).toEqual({ only: null });
    expect(parseAcceptanceArgs(["--only"])).toEqual({ only: null });
  });
});

describe("子集按行筛", () => {
  const lines = [
    "PASS | 批量执行 | 跑空队列",
    "PASS | 取消 | 认领 attempt=1 → 取消后 status=cancelled",
    "FAIL | 反复取消 | attempt 用尽",
  ];

  it("按阶段名与说明都能命中（不区分大小写）", () => {
    expect(filterAcceptanceLines(lines, "取消")).toHaveLength(2);
    expect(filterAcceptanceLines(lines, "STATUS=CANCELLED")).toHaveLength(1);
  });

  it("没有子句时原样返回", () => {
    expect(filterAcceptanceLines(lines, null)).toHaveLength(3);
  });

  it("一条都不匹配时给空数组（调用方据此报「没有匹配」）", () => {
    expect(filterAcceptanceLines(lines, "根本不存在")).toEqual([]);
  });
});
