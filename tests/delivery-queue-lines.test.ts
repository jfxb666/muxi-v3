import { describe, expect, it } from "vitest";
import { queueLine, queueSummary } from "../src/renderer/src/lib/delivery-queue";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

/**
 * 队列行解释的唯一职责：把一行的机器语义翻成一句话，且不撒谎。
 *
 * 重点不是措辞，而是三件容易出错的事：
 * 1. 「还能不能重试」只由后端 retryable + 剩余次数决定（前端不另立规则）；
 * 2. 进行中必须带尝试次数，否则「卡住」和「第一次跑」长得一样；
 * 3. 没有耗时就写「无耗时记录」，不能显示 0ms 冒充很快。
 */

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_abcdefghijklmnopqrstuvwxyz",
    target: "mp4",
    status: "succeeded",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k",
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    startedAt: "2026-12-04T01:00:00.000Z",
    finishedAt: "2026-12-04T01:00:05.000Z",
    createdAt: "2026-12-04T01:00:00.000Z",
    updatedAt: "2026-12-04T01:00:05.000Z",
    progress: null,
    timings: { portMs: 4000, qaMs: 500 },
    ...overrides,
  };
}

describe("队列行解释", () => {
  it("成功件显示总耗时", () => {
    const line = queueLine(job());
    expect(line.headline).toContain("已交付");
    expect(line.detail).toContain("4.5s");
    expect(line.tone).toBe("mint");
  });

  it("成功但没有耗时记录时不假装很快", () => {
    const line = queueLine(job({ timings: null }));
    expect(line.detail).toBe("（无耗时记录）");
  });

  it("失败件带尝试次数与「可以重试」", () => {
    const line = queueLine(
      job({
        status: "failed",
        attempt: 2,
        error: { code: "ffmpeg_exit", message: "第 2 段渲染失败", retryable: true },
      })
    );
    expect(line.headline).toContain("第 2/3 次");
    expect(line.detail).toContain("可以重试");
    expect(line.tone).toBe("danger");
  });

  it("次数用尽或不可重试时给出「需要先处理」", () => {
    const exhausted = queueLine(
      job({ status: "failed", attempt: 3, error: { code: "ffmpeg_exit", message: "x", retryable: true } })
    );
    expect(exhausted.detail).toContain("需要先处理");

    const notRetryable = queueLine(
      job({ status: "failed", attempt: 1, error: { code: "spec_invalid", message: "y", retryable: false } })
    );
    expect(notRetryable.detail).toContain("需要先处理");
  });

  it("取消件说明它不是失败", () => {
    const line = queueLine(job({ status: "cancelled" }));
    expect(line.headline).toContain("已取消");
    expect(line.detail).toContain("不是失败");
  });

  it("进行中带阶段、百分比与尝试次数", () => {
    const line = queueLine(
      job({ status: "running", attempt: 2, progress: { stage: "rendering", percent: 42, at: "2026-12-04T01:00:02.000Z" } })
    );
    expect(line.headline).toContain("rendering");
    expect(line.headline).toContain("42%");
    expect(line.detail).toContain("第 2/3 次");
  });

  it("排队中明确说尚未开始", () => {
    const line = queueLine(job({ status: "queued", attempt: 0, progress: null }));
    expect(line.detail).toBe("排队中，尚未开始");
  });

  it("计划短号取 id 尾部，便于区分相邻版本", () => {
    const line = queueLine(job({ editPlanId: "plan_aaaaaaaaaaaaaaaaaaaaaaaaaa" }));
    expect(line.planShort).toBe("aaaaaa");
    expect(line.planId).toBe("plan_aaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("摘要只做计数，不改变列表本身", () => {
    const jobs = [
      job({ id: "a", status: "running" }),
      job({ id: "b", status: "verifying" }),
      job({ id: "c", status: "failed" }),
      job({ id: "d", status: "succeeded" }),
      job({ id: "e", status: "cancelled" }),
      job({ id: "f", status: "queued" }),
    ];
    expect(queueSummary(jobs)).toEqual({ total: 6, active: 3, failed: 1, succeeded: 1, cancelled: 1 });
  });
});
