import { describe, expect, it } from "vitest";
import { NativeDraftError } from "../src/main/workflows/short-drama-batch/jianying-adapter";
import { classifyCapcutFailure } from "../src/main/services/delivery-ports";

describe("草稿已落盘但检查没通过（§26.61）", () => {
  it("错误带草稿路径与阶段：失败现场才查得下去", () => {
    const error = new NativeDraftError("多时间线结构自查未通过：timeline_count", "/tmp/MUXI-x", "structure");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("NativeDraftError");
    expect(error.draftPath).toBe("/tmp/MUXI-x");
    expect(error.stage).toBe("structure");
  });

  it("结构自查失败仍归到 lint 类错误码（用户动作是看结构，不是重装 CLI）", () => {
    const error = new NativeDraftError("多时间线结构自查未通过：timeline_count", "/tmp/MUXI-x", "structure");
    expect(classifyCapcutFailure(error.message)).toBe("capcut_lint_failed");
  });

  it("版本类失败归到草稿库不支持（动作是整理草稿库）", () => {
    const message = "生成结果未继承可读取的剪映 5.9.x 工程模板；拒绝标记为剪映原生草稿";
    expect(new NativeDraftError(message, "/tmp/MUXI-x", "version").stage).toBe("version");
    expect(classifyCapcutFailure(message)).toBe("capcut_unsupported_library");
  });
});
