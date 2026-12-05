import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryQueue } from "../src/renderer/src/components/DeliveryQueue";
import { failureBreakdown } from "../src/renderer/src/lib/delivery-failure-breakdown";

function job(overrides: Partial<DeliveryJobViewDto>): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "queued",
    mode: "ensure",
    attempt: 0,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-04T09:59:40.000Z",
    updatedAt: "2026-12-04T09:59:40.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

function render(jobs: DeliveryJobViewDto[], selectedPlanId = "", filter: string | null = null): string {
  return renderToStaticMarkup(
    h(DeliveryQueue, {
      jobs,
      busy: "",
      selectedPlanId,
      onRetryAll: () => {},
      onSelectPlan: () => {},
      filter,
      onFilter: () => {},
    }),
  );
}

const failed = job({
  id: "job_failed",
  status: "failed",
  attempt: 1,
  error: { code: "ffmpeg_exit", message: "第 2 段渲染失败", retryable: true },
});
const succeeded = job({ id: "job_ok", status: "succeeded", target: "jianying", attempt: 1 });
const queued = job({ id: "job_queued", status: "queued" });

describe("交付队列：空与统计", () => {
  it("没有任务时整块不渲染，避免面板底部出现空框", () => {
    expect(render([])).toBe("");
  });

  it("统计给出进行中/失败/成功/总数，四个数字都在", () => {
    const html = render([queued, failed, succeeded]);
    expect(html).toContain("进行中 1");
    expect(html).toContain("失败 1");
    expect(html).toContain("成功 1");
    expect(html).toContain("共 3");
  });
});

describe("交付队列：一键重试的入口", () => {
  it("有可重试失败件时出现按钮，并写明条数", () => {
    const html = render([failed, succeeded]);
    expect(html).toContain("重试可重试的失败件（1）");
  });

  it("次数用尽后按钮不出现——点它也不会有任何效果", () => {
    const exhausted = job({
      id: "job_exhausted",
      status: "failed",
      attempt: 3,
      error: { code: "ffmpeg_exit", message: "又挂了", retryable: true },
    });
    const html = render([exhausted]);
    expect(html).not.toContain("重试可重试的失败件");
    expect(html).toContain("失败 1");
  });

  it("不可重试的错误不计入一键重试", () => {
    const fatal = job({
      id: "job_fatal",
      status: "failed",
      attempt: 1,
      error: { code: "disk_full", message: "磁盘满", retryable: false },
    });
    expect(render([fatal])).not.toContain("重试可重试的失败件");
  });
});

describe("交付队列：每行说清是哪条、哪一侧、为什么停", () => {
  it("行内显示计划短号与目标标签，MP4 与剪映可区分", () => {
    const html = render([failed, succeeded]);
    expect(html).toContain("…8nj3yh");
    expect(html).toContain(">MP4</span>");
    expect(html).toContain(">剪映</span>");
  });

  it("失败行带错误标题与第几次尝试，不只写「失败」", () => {
    const html = render([failed]);
    // 失败行的 headline 是「MP4 失败（第 1/3 次）」，detail 是该错误码的处置结论
    expect(html).toContain("第 1/3 次");
    expect(html).toContain("ffmpeg_exit：第 2 段渲染失败");
  });

  it("排队行说明还没开始，而不是显示一个假的进度", () => {
    const html = render([queued]);
    expect(html).toContain("排队中");
    expect(html).not.toContain("%");
  });
});

describe("按原因聚合的筛选", () => {
  it("失败件按原因聚合成 chip，并给出「其中 N 个是…」的一句话", () => {
    const html = render([
      job({ id: "j1", status: "failed", error: { code: "capcut_unsupported_library", message: "库不满足", retryable: false } }),
      job({ id: "j2", status: "failed", error: { code: "capcut_unsupported_library", message: "库不满足", retryable: false } }),
      job({ id: "j3", status: "failed", error: { code: "ffmpeg_exit", message: "退出码 1", retryable: true } }),
    ]);
    expect(html).toContain("failure-breakdown");
    expect(html).toContain("3 个失败，其中 2 个是草稿库，另有 1 个其它原因");
    expect(html).toContain("草稿库 2");
    expect(html).toContain("ffmpeg_exit 1");
  });

  it("选中某一类时只渲染该类失败件，并提供「显示全部」", () => {
    const html = render(
      [
        job({ id: "j1", status: "failed", error: { code: "capcut_unsupported_library", message: "库不满足", retryable: false } }),
        job({ id: "j2", status: "failed", error: { code: "ffmpeg_exit", message: "退出码 1", retryable: true } }),
      ],
      "",
      "env:draft_library",
    );
    expect(html).toContain("显示全部（2）");
    expect(html).toContain("库不满足");
    expect(html).not.toContain("退出码 1");
  });

  it("没有失败时不显示聚合行", () => {
    expect(render([job({ id: "j1", status: "succeeded", error: null })])).not.toContain("failure-breakdown");
  });
});

function withReadLimit(jobs: DeliveryJobViewDto[], readLimit: number): string {
  return renderToStaticMarkup(
    h(DeliveryQueue, {
      jobs,
      busy: "",
      selectedPlanId: "",
      onRetryAll: () => {},
      onSelectPlan: () => {},
      filter: null,
      onFilter: () => {},
      readLimit,
      nowMs: Date.parse("2026-12-05T00:00:00.000Z"),
    } as never),
  );
}

describe("队列读满时说清还有更早的没读", () => {
  it("条数正好等于上限时表头提示", () => {
    const jobs = [job({ id: "j1" }), job({ id: "j2" })];
    const html = withReadLimit(jobs, 2);
    expect(html).toContain("queue-truncated");
    expect(html).toContain("只读最近 2 条，更早的没读");
  });

  it("少于上限时不提示", () => {
    const html = withReadLimit([job({ id: "j1" })], 40);
    expect(html).not.toContain("queue-truncated");
  });

  it("不传上限时不提示（调用方没声明限制就别说限制）", () => {
    const html = render([job({ id: "j1" })]);
    expect(html).not.toContain("queue-truncated");
  });
});

describe("队列按计划分组（§26.136）", () => {
  it("同一方案的两条任务之间出现组头，单条任务不出现", () => {
    const markup = render([
      job({ id: "job_a1", editPlanId: "plan_same", planVersion: 3, planIsHead: true }),
      job({ id: "job_a2", editPlanId: "plan_same", planVersion: 3, planIsHead: true, target: "jianying" }),
      job({ id: "job_b1", editPlanId: "plan_other", planVersion: 2, planIsHead: true }),
    ]);
    const headers = markup.split('data-testid="queue-group"').length - 1;
    expect(headers).toBe(1);
    expect(markup).toContain("v3 · 2 条");
  });

  it("全部是单条任务时一个组头都不画（组头只解决「看不出是一伙」的问题）", () => {
    const markup = render([job({ id: "job_x", editPlanId: "plan_x" }), job({ id: "job_y", editPlanId: "plan_y" })]);
    expect(markup).not.toContain('data-testid="queue-group"');
  });
});

describe("筛选栈（§26.139）", () => {
  it("开着筛选时用一句话说清「筛了几层、都在筛什么」，并给一次清除", () => {
    const failed = job({
      id: "job_fail",
      status: "failed",
      error: { code: "ffmpeg_exit", message: "第 3 段渲染失败", retryable: true },
    });
    const keys = failureBreakdown([failed]);
    const markup = render([failed], "", keys[0]?.key ?? null);
    expect(markup).toContain('data-testid="filter-stack"');
    expect(markup).toContain("筛选：");
    expect(markup).toContain('data-testid="filter-clear-all"');
  });

  it("没有筛选时不出现筛选栈（空话不该占一行）", () => {
    expect(render([job({ id: "job_plain" })])).not.toContain('data-testid="filter-stack"');
  });
});

describe("筛选后的覆盖度（§26.140）", () => {
  it("筛掉一部分时，筛选栈里带上「队列 N 条中 M 条在显示」", () => {
    const failed = job({ id: "job_fail", status: "failed", error: { code: "ffmpeg_exit", message: "第 3 段渲染失败", retryable: true } });
    const ok = job({ id: "job_ok", editPlanId: "plan_other", status: "succeeded" });
    const keys = failureBreakdown([failed]);
    const markup = render([failed, ok], "", keys[0]?.key ?? null);
    expect(markup).toContain("队列 2 条中 1 条在显示");
  });
});
