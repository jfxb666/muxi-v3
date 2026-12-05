import { describe, expect, it } from "vitest";
import {
  describeRetryOutcome,
  artifactPathOf,
  planVersionLabel,
  queueLine,
  queueSummary,
  siblingJob,
  siblingNote,
  retryableFailedJobs,
} from "../src/renderer/src/lib/delivery-queue";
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
    heartbeatAt: "2026-12-04T01:00:04.000Z",
    planVersion: 3,
    planIsHead: true,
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

  it("版本标签：链头是 vN，历史版本点明「历史」，未知不猜", () => {
    expect(planVersionLabel(3, true)).toBe("v3");
    expect(planVersionLabel(3, false)).toBe("v3（历史）");
    expect(planVersionLabel(null, null)).toBe("版本未知");
  });

  it("队列行带可渲染的版本标签", () => {
    expect(queueLine(job({ status: "failed", planVersion: 2, planIsHead: false })).versionLabel).toBe("v2（历史）");
    expect(queueLine(job({ status: "succeeded", planVersion: 4 })).versionLabel).toBe("v4");
  });

  it("产物路径只认任务自己的 facts，且只有成功件才给", () => {
    const mp4 = job({ status: "succeeded", target: "mp4", facts: { outputPath: "D:/out/a.mp4" } });
    expect(artifactPathOf(mp4)).toBe("D:/out/a.mp4");

    const draft = job({ status: "succeeded", target: "jianying", facts: { draftPath: "D:/drafts/x" } });
    expect(artifactPathOf(draft)).toBe("D:/drafts/x");

    // 失败件即使残留了路径也不给：那个文件没有过一致性检查。
    expect(artifactPathOf(job({ status: "failed", facts: { outputPath: "D:/out/a.mp4" } }))).toBeNull();
    // 空串、错类型的值都不算路径。
    expect(artifactPathOf(job({ status: "succeeded", facts: { outputPath: "  " } }))).toBeNull();
    expect(artifactPathOf(job({ status: "succeeded", facts: { outputPath: 42 } }))).toBeNull();
    expect(artifactPathOf(job({ status: "succeeded", facts: null }))).toBeNull();
  });

  it("兄弟目标取同计划另一目标的最近一条", () => {
    const mp4 = job({ id: "j1", target: "mp4", createdAt: "2026-12-04T01:00:00.000Z" });
    const oldDraft = job({ id: "j2", target: "jianying", status: "failed", createdAt: "2026-12-04T01:00:01.000Z" });
    const newDraft = job({ id: "j3", target: "jianying", status: "succeeded", createdAt: "2026-12-04T01:00:05.000Z" });
    const other = job({ id: "j4", editPlanId: "plan_zzzzzzzzzzzzzzzzzzzzzzzzzz", target: "jianying" });

    expect(siblingJob([mp4, oldDraft, newDraft, other], mp4)?.id).toBe("j3");
  });

  it("兄弟目标标签带语气：一个成功一个失败时两边都能看出对方", () => {
    const mp4 = job({ id: "j1", target: "mp4", status: "succeeded" });
    const draft = job({ id: "j2", target: "jianying", status: "failed" });

    const noteForMp4 = siblingNote([mp4, draft], mp4);
    expect(noteForMp4).toMatchObject({ target: "jianying", label: "剪映 失败", tone: "danger" });

    const noteForDraft = siblingNote([mp4, draft], draft);
    expect(noteForDraft).toMatchObject({ target: "mp4", label: "MP4 成功", tone: "mint" });
  });

  it("没有兄弟任务时不给注记，也不编一个「未开始」", () => {
    const mp4 = job({ id: "j1", target: "mp4" });
    expect(siblingJob([mp4], mp4)).toBeNull();
    expect(siblingNote([mp4], mp4)).toBeNull();
  });

  it("同计划的第三条任务不会串到别的计划上", () => {
    const a = job({ id: "j1", editPlanId: "plan_aaaaaaaaaaaaaaaaaaaaaaaaaa", target: "mp4" });
    const b = job({ id: "j2", editPlanId: "plan_bbbbbbbbbbbbbbbbbbbbbbbbbb", target: "jianying" });
    expect(siblingJob([a, b], a)).toBeNull();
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

  it("可重试候选与后端判定一致：retryable 且次数未用尽", () => {
    const jobs = [
      job({ id: "a", status: "failed", attempt: 1, error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
      job({ id: "b", status: "failed", attempt: 3, error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
      job({ id: "c", status: "failed", attempt: 1, error: { code: "spec_invalid", message: "x", retryable: false } }),
      job({ id: "d", status: "succeeded" }),
      job({ id: "e", status: "cancelled" }),
    ];
    expect(retryableFailedJobs(jobs).map((item) => item.id)).toEqual(["a"]);
  });

  it("没有失败件时批量重试返回「没有可重试」而不是空字符串", () => {
    expect(describeRetryOutcome({ retried: [], skipped: [] })).toBe("没有可重试的失败任务");
  });

  it("批量重试的描述把「重排几条」与「为什么跳过」都说清楚", () => {
    const text = describeRetryOutcome({
      retried: ["a", "b"],
      skipped: [
        { jobId: "c", reason: "attempts_exhausted" },
        { jobId: "d", reason: "not_retryable" },
        { jobId: "e", reason: "not_retryable" },
      ],
    });
    expect(text).toContain("已重新排队 2 条");
    expect(text).toContain("跳过 1 条（次数已用尽：先修根因");
    expect(text).toContain("跳过 2 条（重跑也不会变：按错误码处理");
  });
});
