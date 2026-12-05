import { describe, expect, it } from "vitest";
import { groupStatusCounts, planQueueGroups, scopedJobs } from "../src/renderer/src/lib/delivery-queue";
import { failureBreakdown } from "../src/renderer/src/lib/delivery-failure-breakdown";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

/**
 * 队列按计划分组（§26.136）。
 *
 * 多版本并行时队列是扁平的：v2 与 v3 的两条任务上下相邻、各自写着版本标签，
 * 看上去像四条互不相干的任务。分组只做「收在一起」，**不改顺序**。
 */
function row(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_a",
    target: "mp4",
    status: "queued",
    mode: "ensure",
    attempt: 0,
    maxAttempts: 3,
    deliveryKey: "key_1",
    specSha256: "a".repeat(64),
    profileVersion: "v1",
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: {},
    error: null,
    progress: null,
    timings: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    planVersion: 3,
    planIsHead: true,
    ...overrides,
  } as DeliveryJobViewDto;
}

describe("队列按计划分组（§26.136）", () => {
  it("同一计划的行按首次出现的顺序收在一起，组内顺序不变", () => {
    const rows = [
      row({ id: "job_1", editPlanId: "plan_a" }),
      row({ id: "job_2", editPlanId: "plan_b" }),
      row({ id: "job_3", editPlanId: "plan_a" }),
    ];
    const groups = planQueueGroups(rows);
    expect(groups.map((group) => group.planId)).toEqual(["plan_a", "plan_b"]);
    expect(groups[0].rows.map((item) => item.id)).toEqual(["job_1", "job_3"]);
    expect(groups[1].rows.map((item) => item.id)).toEqual(["job_2"]);
  });

  it("组头给出条数；不同版本的标签按出现顺序去重并列", () => {
    const groups = planQueueGroups([
      row({ id: "job_1", editPlanId: "plan_a", planVersion: 3, planIsHead: true }),
      row({ id: "job_2", editPlanId: "plan_a", planVersion: 2, planIsHead: false }),
      row({ id: "job_3", editPlanId: "plan_a", planVersion: 3, planIsHead: true }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("v3 / v2（历史） · 3 条（3 排队）");
  });

  it("版本未知（计划行已不在）不猜，标签写「版本未知」", () => {
    const groups = planQueueGroups([
      row({ id: "job_1", planVersion: null, planIsHead: null }),
      row({ id: "job_2", planVersion: null, planIsHead: null }),
    ]);
    expect(groups[0].label).toBe("版本未知 · 2 条（2 排队）");
  });

  it("单行组照样返回（组件自己决定画不画组头），空输入返回空数组", () => {
    expect(planQueueGroups([row()]).map((group) => group.rows.length)).toEqual([1]);
    expect(planQueueGroups([])).toEqual([]);
  });
});

describe("组内状态分布（§26.137）", () => {
  it("只列出现过的档，按「进行中 → 失败 → 排队 → 成功 → 取消」排", () => {
    const rows = [
      row({ id: "j1", status: "succeeded" }),
      row({ id: "j2", status: "failed" }),
      row({ id: "j3", status: "running" }),
    ];
    expect(groupStatusCounts(rows)).toBe("1 进行中 · 1 失败 · 1 成功");
  });

  it("verifying 算进行中、queued 算排队——用户只关心「在动 / 在等」", () => {
    expect(groupStatusCounts([row({ status: "verifying" }), row({ status: "queued" })])).toBe("1 进行中 · 1 排队");
  });

  it("单行组不写分布（条数已经说完了，再写一遍只是噪音）", () => {
    const groups = planQueueGroups([row({ id: "j1", status: "failed" })]);
    expect(groups[0].label).toBe("v3 · 1 条");
  });

  it("组头带分布：一眼看出哪一组在跑、哪一组卡住", () => {
    const groups = planQueueGroups([
      row({ id: "j1", status: "running" }),
      row({ id: "j2", status: "failed" }),
    ]);
    expect(groups[0].label).toBe("v3 · 2 条（1 进行中 · 1 失败）");
  });
});

describe("只看某一组（§26.138 / §26.144）", () => {
  it("按计划 id 过滤，组内与组间顺序都不变", () => {
    const rows = [
      row({ id: "j1", editPlanId: "plan_a" }),
      row({ id: "j2", editPlanId: "plan_b" }),
      row({ id: "j3", editPlanId: "plan_a" }),
    ];
    expect(scopedJobs(rows, { kind: "plan", planId: "plan_a" }).map((item) => item.id)).toEqual(["j1", "j3"]);
    expect(scopedJobs(rows, null).map((item) => item.id)).toEqual(["j1", "j2", "j3"]);
  });

  it("没有视图时原样返回（不排序、不过滤）", () => {
    const rows = [row({ id: "j1", editPlanId: "plan_a" }), row({ id: "j2", editPlanId: "plan_b" })];
    expect(scopedJobs(rows, null)).toHaveLength(2);
  });

  it("计划不在队列里时返回空数组，而不是退回全部（否则会显示成「筛了但没筛」）", () => {
    const rows = [row({ id: "j1", editPlanId: "plan_a" })];
    expect(scopedJobs(rows, { kind: "plan", planId: "plan_gone" })).toEqual([]);
  });
});

describe("归组计数与列表同源（§26.142）", () => {
  it("只看某一组时，作用域只留那一组；顺序不变", () => {
    const rows = [
      row({ id: "j1", editPlanId: "plan_a" }),
      row({ id: "j2", editPlanId: "plan_b" }),
      row({ id: "j3", editPlanId: "plan_a" }),
    ];
    expect(scopedJobs(rows, { kind: "plan", planId: "plan_a" }).map((item) => item.id)).toEqual(["j1", "j3"]);
  });

  it("没有作用域时原样返回（不排序、不过滤）", () => {
    const rows = [row({ id: "j2" }), row({ id: "j1" })];
    expect(scopedJobs(rows, null).map((item) => item.id)).toEqual(["j2", "j1"]);
  });

  it("计划维度是单一作用域：档与「只看某一组」不再叠加（同一个字段）", () => {
    const rows = [
      row({ id: "j1", editPlanId: "plan_a", status: "succeeded" }),
      row({ id: "j2", editPlanId: "plan_b", status: "failed" }),
    ];
    expect(scopedJobs(rows, { kind: "plan", planId: "plan_b" }).map((item) => item.id)).toEqual(["j2"]);
    expect(scopedJobs(rows, { kind: "bucket", bucket: "failed" }).map((item) => item.id)).toEqual(["j2"]);
  });

  it("计数只数作用域内的失败：筛到 plan_a 后不该再出现 plan_b 的那条失败", () => {
    const rows = [
      row({ id: "j1", editPlanId: "plan_a", status: "failed", error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
      row({ id: "j2", editPlanId: "plan_b", status: "failed", error: { code: "ffmpeg_exit", message: "y", retryable: true } }),
    ];
    const scoped = scopedJobs(rows, { kind: "plan", planId: "plan_a" });
    const groups = failureBreakdown(scoped);
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(1);
  });
});
