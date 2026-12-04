import { describe, expect, it } from "vitest";
import { DELIVERY_ERROR_CODES } from "../src/shared/schemas/delivery-ipc";
import { troubleshootingCoverage, troubleshootingFor } from "../src/renderer/src/lib/delivery-troubleshooting";

const RETRY_AGAIN = ["ffmpeg_exit", "io_transient", "capcut_spawn_failed", "capcut_lint_failed", "recovered_interrupted", "qa_failed", "qa_timeout"];

describe("排查清单的覆盖", () => {
  it("每个错误码都有清单，且每份清单都有至少一步", () => {
    const coverage = troubleshootingCoverage();
    expect(coverage.missing).toEqual([]);
    expect(coverage.withoutSteps).toEqual([]);
  });

  it("清单数量与错误码总量一致，没有多写的孤儿条目", () => {
    const withGuides = DELIVERY_ERROR_CODES.filter((code) => troubleshootingFor(code) !== null);
    expect(withGuides).toHaveLength(DELIVERY_ERROR_CODES.length);
  });

  it("未知错误码与空值返回 null，界面据此不显示入口", () => {
    expect(troubleshootingFor("something_new")).toBeNull();
    expect(troubleshootingFor(null)).toBeNull();
    expect(troubleshootingFor(undefined)).toBeNull();
  });
});

describe("清单必须可执行", () => {
  it("每一步都不是占位句，长度足够说出一个动作", () => {
    for (const code of DELIVERY_ERROR_CODES) {
      const entry = troubleshootingFor(code)!;
      expect(entry.title.length).toBeGreaterThan(2);
      expect(entry.steps.length).toBeGreaterThan(0);
      expect(entry.steps.length).toBeLessThanOrEqual(4);
      for (const step of entry.steps) {
        expect(step.length).toBeGreaterThan(8);
      }
    }
  });

  it("不写用户在界面上做不到的兜底话", () => {
    const banned = ["联系支持", "联系客服", "查看日志", "重启试试看"];
    for (const code of DELIVERY_ERROR_CODES) {
      const text = troubleshootingFor(code)!.steps.join(" ");
      for (const phrase of banned) {
        expect(text).not.toContain(phrase);
      }
    }
  });

  it("可重试的错误码其清单里确实提到重试", () => {
    for (const code of RETRY_AGAIN) {
      const text = troubleshootingFor(code)!.steps.join(" ");
      expect(text).toContain("重试");
    }
  });

  it("草稿库被拒的清单同时说清移走加密工程与需要 5.9 模板两件事", () => {
    const entry = troubleshootingFor("capcut_unsupported_library")!;
    const text = entry.steps.join(" ");
    expect(text).toContain("草稿库");
    expect(text).toContain("5.9");
  });

  it("预检两类错误的清单指向预检结果与确认动作", () => {
    expect(troubleshootingFor("preflight_failed")!.steps.join(" ")).toContain("预检");
    expect(troubleshootingFor("preflight_needs_ack")!.steps.join(" ")).toContain("仍要开始");
  });
});
