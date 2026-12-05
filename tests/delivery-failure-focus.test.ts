import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryJobCard } from "../src/renderer/src/components/DeliveryJobCard";
import { failureFocusText, failureSegmentIndex } from "../src/renderer/src/lib/delivery-failure-focus";

const NOW = Date.parse("2026-12-05T10:00:00.000Z") + 30_000;

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "failed",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: { errorDetails: { segmentIndex: 2, inputPath: "C:/tmp/c.mp4" } },
    error: { code: "ffmpeg_exit", message: "第 3 段渲染失败（c.mp4 0-800ms）：退出码 1", retryable: true },
    startedAt: "2026-12-05T09:59:50.000Z",
    finishedAt: "2026-12-05T09:59:55.000Z",
    createdAt: "2026-12-05T09:59:40.000Z",
    updatedAt: "2026-12-05T09:59:55.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

function render(card: DeliveryJobViewDto, onFixSegment?: () => void): string {
  return renderToStaticMarkup(
    h(DeliveryJobCard, {
      target: "mp4" as const,
      job: card,
      nowMs: NOW,
      busy: "",
      onRetry: () => {},
      onCancel: () => {},
      onRecreate: () => {},
      onDiagnose: () => {},
      onTimeline: () => {},
      onFixSegment,
    })
  );
}

describe("失败详情里的段号（facts.errorDetails.segmentIndex）", () => {
  it("从 facts 里读到 0 起的下标，并给出 1 起的说法", () => {
    expect(failureSegmentIndex(job())).toBe(2);
    expect(failureFocusText(2)).toBe("坏在第 3 段：改这一段再交付，不用整批重来");
  });

  it("不是失败的任务没有段号", () => {
    expect(failureSegmentIndex(job({ status: "succeeded" }))).toBeNull();
  });

  it("没有 facts、没有 details、或段号不是非负整数时，宁可不说", () => {
    expect(failureSegmentIndex(job({ facts: null }))).toBeNull();
    expect(failureSegmentIndex(job({ facts: { errorDetails: null } }))).toBeNull();
    expect(failureSegmentIndex(job({ facts: { errorDetails: { segmentIndex: -1 } } }))).toBeNull();
    expect(failureSegmentIndex(job({ facts: { errorDetails: { segmentIndex: 1.5 } } }))).toBeNull();
    expect(failureSegmentIndex(job({ facts: { errorDetails: { segmentIndex: "3" } } }))).toBeNull();
    expect(failureFocusText(null)).toBeNull();
  });

  it("卡片把段号说出来，并给出「去改这一段」入口", () => {
    const html = render(job(), () => {});
    expect(html).toContain('data-testid="job-fix-segment"');
    expect(html).toContain("坏在第 3 段");
    expect(html).toContain("去改这一段");
  });

  it("没有段号时，卡片不出现这段提示", () => {
    const html = render(job({ facts: null }), () => {});
    expect(html).not.toContain('data-testid="job-fix-segment"');
  });
});
