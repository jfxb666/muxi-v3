import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto, EnvironmentHealthDto } from "../src/shared/schemas/delivery-ipc";
import { environmentFailures, queueHealthLine } from "../src/renderer/src/lib/delivery-queue-health";

function job(code: string | null, overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_" + Math.random().toString(16).slice(2, 10),
    projectId: "p1",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "jianying",
    status: code ? "failed" : "succeeded",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k",
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: {},
    error: code ? { code, message: code + " 说明", retryable: false } : null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as unknown as DeliveryJobViewDto;
}

function health(overrides: Partial<EnvironmentHealthDto>): EnvironmentHealthDto {
  return {
    state: "ready",
    checkedAt: "2026-12-04T10:00:00.000Z",
    ageMinutes: 5,
    ready: true,
    fails: [],
    warns: [],
    ...overrides,
  } as EnvironmentHealthDto;
}

describe("失败件的环境归因", () => {
  it("只统计能对上检查 id 的失败，按数量排序", () => {
    const groups = environmentFailures([
      job("capcut_unsupported_library"),
      job("capcut_unsupported_library"),
      job("disk_full"),
      job("spec_invalid"),
      job(null),
    ]);
    expect(groups.map((group) => [group.check, group.count])).toEqual([
      ["draft_library", 2],
      ["disk_space", 1],
    ]);
  });

  it("成功的任务不算失败", () => {
    expect(environmentFailures([job(null), job(null)])).toEqual([]);
  });
});

describe("队列头一句话", () => {
  it("没查过预检且失败像环境问题：说「可能」，不说「就是」", () => {
    const line = queueHealthLine({ health: null, jobs: [job("capcut_spawn_failed")] });
    expect(line?.tone).toBe("warning");
    expect(line?.headline).toContain("环境未检查");
    expect(line?.detail).toContain("先跑一次预检");
  });

  it("没查过预检但没有环境类失败：什么都不说", () => {
    expect(queueHealthLine({ health: null, jobs: [job("spec_invalid")] })).toBeNull();
  });

  it("环境坏掉时把环境原因摆前面，并说明队列里有多少失败与它同源", () => {
    const line = queueHealthLine({
      health: health({ state: "blocked", ready: false, fails: [{ id: "draft_library", message: "库里没有 5.9.x 模板" }] }),
      jobs: [job("capcut_unsupported_library"), job("capcut_unsupported_library"), job("ffmpeg_exit")],
    });
    expect(line?.tone).toBe("danger");
    expect(line?.headline).toContain("1 项");
    expect(line?.detail).toContain("库里没有 5.9.x 模板");
    expect(line?.detail).toContain("2 个失败与它同源");
  });

  it("环境坏掉但失败另有原因：明确说「没有直接对应」，不硬套", () => {
    const line = queueHealthLine({
      health: health({ state: "blocked", ready: false, fails: [{ id: "disk_space", message: "磁盘不够" }] }),
      jobs: [job("spec_invalid")],
    });
    expect(line?.detail).toContain("没有直接对应");
  });

  it("过期时带上多久以前，并提示重新预检", () => {
    const line = queueHealthLine({
      health: health({ state: "stale", ageMinutes: 90 }),
      jobs: [job("disk_full")],
    });
    expect(line?.tone).toBe("warning");
    expect(line?.detail).toContain("上次检查 1 小时前");
    expect(line?.detail).toContain("重新预检");
  });

  it("环境正常但历史失败仍存在：说明不是当前环境造成的，别去修没坏的东西", () => {
    const line = queueHealthLine({ health: health({ state: "ready" }), jobs: [job("capcut_unsupported_library")] });
    expect(line?.tone).toBe("warning");
    expect(line?.headline).toContain("环境当前可用");
    expect(line?.detail).toContain("不是当前环境");
  });

  it("环境正常且没有环境类失败：不占位置", () => {
    expect(queueHealthLine({ health: health({ state: "ready" }), jobs: [job("ffmpeg_exit")] })).toBeNull();
  });
});
