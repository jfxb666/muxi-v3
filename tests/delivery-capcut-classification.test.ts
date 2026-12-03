import { describe, expect, it } from "vitest";
import { isRetryableCode } from "../src/main/edit-plan/errors";
import { classifyCapcutFailure } from "../src/main/services/delivery-ports";

/**
 * 适配器的拒绝理由有三种完全不同的补救路径，报错必须能区分：
 *   · 草稿库里有加密/不可读工程 → 环境要整理，重试没用；
 *   · 结构校验没过 → 我们的 bug，要修；
 *   · 进程起不来 → 安装/占用问题。
 * 混成一个码，用户就会一直点「重试」。
 */
describe("capcut 失败分类", () => {
  it("把草稿库守卫的拒绝归到环境问题", () => {
    const messages = [
      "剪映草稿库包含加密或不可读取的工程，无法可靠判断当前编辑器版本；为避免写入错误版本，本次原生导出已停止",
      "剪映草稿库包含无法识别编辑器来源的工程；为避免模板选择歧义，本次原生导出已停止",
      "剪映草稿库中混入了非剪映工程；为避免 CLI 选错模板，本次原生草稿生成已停止",
      "当前剪映草稿库可读取的版本为 11.2.0，适配器当前只允许使用 5.9.x 工程作为模板",
      "capcut-cli 对当前剪映草稿库给出 refuse 写入保护；未创建任何原生工程",
      "找不到可用的 5.9.x 模板工程",
    ];
    for (const message of messages) {
      expect(classifyCapcutFailure(message)).toBe("capcut_unsupported_library");
    }
  });

  it("把结构校验失败归到 lint", () => {
    expect(classifyCapcutFailure("草稿结构校验失败：timelineCount 不一致")).toBe("capcut_lint_failed");
    expect(classifyCapcutFailure("lint failed: track overlap")).toBe("capcut_lint_failed");
    expect(classifyCapcutFailure("时间线数量与变体数量不匹配")).toBe("capcut_lint_failed");
  });

  it("其余情况归到进程问题", () => {
    expect(classifyCapcutFailure("spawn ENOENT")).toBe("capcut_spawn_failed");
    expect(classifyCapcutFailure("")).toBe("capcut_spawn_failed");
    expect(classifyCapcutFailure("capcut-cli 未返回草稿结果")).toBe("capcut_spawn_failed");
  });

  it("环境问题不进可重试集合", () => {
    expect(isRetryableCode("capcut_unsupported_library")).toBe(false);
    // 对照：真正可能自愈的仍可重试。
    expect(isRetryableCode("capcut_spawn_failed")).toBe(true);
    expect(isRetryableCode("capcut_lint_failed")).toBe(true);
  });
});
