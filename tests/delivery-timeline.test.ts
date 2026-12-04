import { describe, expect, it } from "vitest";
import { describeDiagnosticEvent, timelineLines } from "../src/renderer/src/lib/delivery-timeline";

type Event = Parameters<typeof describeDiagnosticEvent>[0];

const event = (seq: number, kind: string, payload: unknown = null, at = "2026-12-04T00:00:00.000Z"): Event => ({
  seq,
  kind,
  at,
  payload,
});

describe("事件读成人话", () => {
  it("进度带阶段与百分比，百分比取整", () => {
    expect(describeDiagnosticEvent(event(1, "progress", { stage: "rendering", percent: 42.6 }))).toBe(
      "渲染进度（rendering 43%）",
    );
  });

  it("进度缺百分比时只说阶段，不编 0%", () => {
    expect(describeDiagnosticEvent(event(1, "progress", { stage: "qa" }))).toBe("渲染进度（qa）");
  });

  it("失败带错误码，没有码就只说失败", () => {
    expect(describeDiagnosticEvent(event(1, "failed", { code: "ffmpeg_exit" }))).toBe("交付失败：ffmpeg_exit");
    expect(describeDiagnosticEvent(event(1, "failed", null))).toBe("交付失败");
  });

  it("重试带第几次", () => {
    expect(describeDiagnosticEvent(event(1, "retry_scheduled", { attempt: 2 }))).toBe("已安排重试，第 2 次");
  });

  it("创建带目标", () => {
    expect(describeDiagnosticEvent(event(1, "created", { targets: ["mp4", "jianying"] }))).toBe(
      "任务已创建（mp4 + jianying）",
    );
  });

  it("未登记的 kind 原样显示，不吞掉", () => {
    expect(describeDiagnosticEvent(event(1, "brand_new_thing"))).toBe("brand_new_thing");
  });
});

describe("时间线编号", () => {
  it("按 seq 排序，input 顺序不影响结果", () => {
    const lines = timelineLines([event(3, "succeeded"), event(1, "created"), event(2, "progress")]);
    expect(lines.map((line) => line.kind)).toEqual(["created", "progress", "succeeded"]);
  });

  it("编号取 seq 相对位置：截断窗口后不把第 87 步写成第 1 步", () => {
    const events = Array.from({ length: 5 }, (_, index) => event(87 + index, "progress", { stage: "rendering", percent: index }));
    const lines = timelineLines(events, { limit: 2 });
    expect(lines.map((line) => line.step)).toEqual([4, 5]);
  });

  it("limit 只裁掉旧事件，最新一条永远在", () => {
    const events = Array.from({ length: 10 }, (_, index) => event(index + 1, "progress"));
    const lines = timelineLines(events, { limit: 3 });
    expect(lines.map((line) => line.step)).toEqual([8, 9, 10]);
  });

  it("空事件表给空数组，不造一条占位", () => {
    expect(timelineLines([])).toEqual([]);
  });
});
