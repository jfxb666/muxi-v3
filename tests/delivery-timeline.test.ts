import { describe, expect, it } from "vitest";
import { SLOW_STEP_MS, describeDiagnosticEvent, timelineLines } from "../src/renderer/src/lib/delivery-timeline";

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

describe("步与步之间的间隔", () => {
  const at = (seq: number, iso: string, kind = "progress") => ({ seq, kind, at: iso, payload: null });

  it("相邻两步的间隔按时间戳算，首条为 null", () => {
    const lines = timelineLines([
      at(1, "2026-12-04T00:00:00.000Z"),
      at(2, "2026-12-04T00:00:04.200Z"),
      at(3, "2026-12-04T00:00:05.000Z"),
    ]);
    expect(lines.map((line) => line.gapMs)).toEqual([null, 4200, 800]);
  });

  it("超过阈值的那一步被标出来——卡点往往在中间，不在最后", () => {
    const lines = timelineLines([
      at(1, "2026-12-04T00:00:00.000Z", "claimed"),
      at(2, "2026-12-04T00:00:31.000Z"),
      at(3, "2026-12-04T00:00:31.200Z", "failed"),
    ]);
    expect(lines.map((line) => line.slow)).toEqual([false, true, false]);
    expect(lines[1]!.gapMs).toBe(31_000);
  });

  it("阈值可注入，避免把测试绑在一个魔数上", () => {
    const lines = timelineLines(
      [at(1, "2026-12-04T00:00:00.000Z"), at(2, "2026-12-04T00:00:02.000Z")],
      { slowStepMs: 1_000 },
    );
    expect(lines[1]!.slow).toBe(true);
    expect(SLOW_STEP_MS).toBe(10_000);
  });

  it("时钟回拨给 null 而不是负数（负数会被读成「瞬间」）", () => {
    const lines = timelineLines([at(1, "2026-12-04T00:00:05.000Z"), at(2, "2026-12-04T00:00:01.000Z")]);
    expect(lines[1]!.gapMs).toBeNull();
    expect(lines[1]!.slow).toBe(false);
  });

  it("时间戳不可解析时为 null，不抛异常", () => {
    const lines = timelineLines([at(1, "not-a-time"), at(2, "2026-12-04T00:00:01.000Z")]);
    expect(lines[1]!.gapMs).toBeNull();
  });

  it("截断窗口不丢间隔：第一条仍带着与上一步的距离", () => {
    const events = [
      at(1, "2026-12-04T00:00:00.000Z"),
      at(2, "2026-12-04T00:00:20.000Z"),
      at(3, "2026-12-04T00:00:21.000Z"),
    ];
    const lines = timelineLines(events, { limit: 2 });
    expect(lines[0]!.step).toBe(2);
    expect(lines[0]!.gapMs).toBe(20_000);
    expect(lines[0]!.slow).toBe(true);
  });
});

describe("恢复事件说清崩在哪一步（§26.102）", () => {
  it("有 stage/percent → 「启动时恢复中断任务（崩在 rendering 87%）」", () => {
    const line = describeDiagnosticEvent({
      kind: "recovered_interrupted",
      payload: { from: "running", stage: "rendering", percent: 87 },
    } as never);
    expect(line).toBe("启动时恢复中断任务（崩在 rendering 87%）");
  });

  it("没有进度 → 不加括号，不编 0%", () => {
    const line = describeDiagnosticEvent({
      kind: "recovered_interrupted",
      payload: { from: "running", stage: null, percent: null },
    } as never);
    expect(line).toBe("启动时恢复中断任务");
  });
});
