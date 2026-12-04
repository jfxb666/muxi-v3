import { describe, expect, it } from "vitest";
import type { PreflightResultDto } from "../src/shared/schemas/delivery-ipc";
import { PREFLIGHT_STATUS_LABEL, preflightAgeLabel, preflightAgeMinutes, preflightBlocksStart, preflightCounts, preflightExpandLabel, preflightProblems, preflightStaleNote, preflightVerdict } from "../src/renderer/src/lib/preflight-view";

type Check = PreflightResultDto["checks"][number];

const checks: Check[] = [
  { id: "plan_state", label: "plan_state", status: "pass", message: "计划已通过校验" },
  { id: "sources_present", label: "sources_present", status: "pass", message: "3 个素材都可读" },
  { id: "disk_space", label: "disk_space", status: "warn", message: "剩余空间只够 1.2 倍预估" },
  { id: "drafts_dir", label: "drafts_dir", status: "pass", message: "草稿库可写" },
];

const failing: Check[] = [
  ...checks,
  { id: "capcut_cli", label: "capcut_cli", status: "fail", message: "找不到 capcut-cli" },
];

const passing: Check[] = checks.filter((check) => check.status === "pass");

describe("预检结论", () => {
  it("有提醒但无失败时说确认后可开始", () => {
    expect(preflightVerdict(checks, true)).toBe("1 项提醒，确认后可开始交付");
    expect(preflightVerdict(passing, true)).toBe("全部通过，可以开始交付");
  });

  it("有失败时先报失败数量，而不是笼统的不能交付", () => {
    expect(preflightVerdict(failing, false)).toContain("1 项失败");
  });

  it("没有失败但 ready 为假时给出保守结论，不冒充可以开始", () => {
    expect(preflightVerdict(checks, false)).toBe("还有未满足项，当前不能开始交付");
  });

  it("空检查集不说成全部通过", () => {
    expect(preflightVerdict([], false)).toBe("预检没有返回任何检查项");
  });

  it("计数包含 total，且三类之和等于 total", () => {
    const counts = preflightCounts(failing);
    expect(counts).toEqual({ pass: 3, warn: 1, fail: 1, total: 5 });
    expect(counts.pass + counts.warn + counts.fail).toBe(counts.total);
  });
});

describe("折叠与展开", () => {
  it("折叠时只留提醒与失败，通过项不占位置", () => {
    const problems = preflightProblems(failing);
    expect(problems.map((check) => check.id)).toEqual(["disk_space", "capcut_cli"]);
  });

  it("全部通过时折叠列表为空，界面不画空列表", () => {
    expect(preflightProblems(passing)).toHaveLength(0);
  });

  it("没有通过项时不给展开按钮，问题本来就在屏幕上", () => {
    const onlyProblems = failing.filter((check) => check.status !== "pass");
    expect(preflightExpandLabel(preflightCounts(onlyProblems), false)).toBeNull();
  });

  it("有通过项时按钮文案带总数与通过数，展开后变成收起", () => {
    const counts = preflightCounts(failing);
    expect(preflightExpandLabel(counts, false)).toContain("看全部 5 项");
    expect(preflightExpandLabel(counts, false)).toContain("3 项通过");
    expect(preflightExpandLabel(counts, true)).toBe("收起通过项");
  });
});

describe("是否挡住开始交付", () => {
  it("只有失败挡住开始，提醒交给用户确认", () => {
    expect(preflightBlocksStart(preflightCounts(checks))).toBe(false);
    expect(preflightBlocksStart(preflightCounts(failing))).toBe(true);
  });

  it("三种状态都有中文标签", () => {
    expect(PREFLIGHT_STATUS_LABEL.pass).toBe("通过");
    expect(PREFLIGHT_STATUS_LABEL.warn).toBe("提醒");
    expect(PREFLIGHT_STATUS_LABEL.fail).toBe("失败");
  });
});

describe("预检结论的时效", () => {
  const checkedAt = "2026-12-04T04:00:00.000Z";
  const at = (minutes: number) => Date.parse(checkedAt) + minutes * 60000;

  it("按分钟给出过去了多久，刚跑完不到一分钟说刚才", () => {
    expect(preflightAgeLabel(checkedAt, at(0))).toBe("结论来自刚才");
    expect(preflightAgeLabel(checkedAt, at(0.4))).toBe("结论来自刚才");
    expect(preflightAgeLabel(checkedAt, at(3))).toBe("结论来自 3 分钟前");
  });

  it("十分钟内不提示过期，超过才提示", () => {
    expect(preflightStaleNote(checkedAt, at(9))).toBeNull();
    expect(preflightStaleNote(checkedAt, at(10))).toContain("建议重跑预检");
  });

  it("时间戳不可解析时不给假结论", () => {
    expect(preflightAgeMinutes("not-a-date", at(5))).toBeNull();
    expect(preflightAgeLabel("not-a-date", at(5))).toBe("结论时间未知");
    expect(preflightStaleNote("not-a-date", at(5))).toBeNull();
  });

  it("时钟倒流（结论时间在未来）不算负数分钟", () => {
    expect(preflightAgeMinutes(checkedAt, at(-5))).toBe(0);
  });

  it("阈值可由调用方覆盖", () => {
    expect(preflightStaleNote(checkedAt, at(4), 3)).toContain("建议重跑预检");
    expect(preflightStaleNote(checkedAt, at(2), 3)).toBeNull();
  });
});
