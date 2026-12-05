import { describe, expect, it } from "vitest";
import { crossScopeNote, deliveryScopeLabel } from "../src/renderer/src/lib/delivery-scope-note";
import { summarizeProjectDelivery } from "../src/renderer/src/lib/delivery-project-summary";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(overrides: Partial<DeliveryJobViewDto>): DeliveryJobViewDto {
  return {
    id: "job",
    projectId: "p1",
    editPlanId: "plan_1",
    target: "mp4",
    status: "failed",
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
    error: { code: "ffmpeg_exit", message: "boom", retryable: true },
    startedAt: "2026-12-05T10:00:00.000Z",
    finishedAt: "2026-12-05T10:00:10.000Z",
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:10.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

describe("同一页面两套数字的边界（§26.54）", () => {
  it("交付任务为 0 时明说「还没有交付任务」，而不是报 0 条", () => {
    expect(deliveryScopeLabel(summarizeProjectDelivery([]))).toBe("还没有交付任务");
  });

  it("有任务时给出数量与范围", () => {
    const summary = summarizeProjectDelivery([job({}), job({ id: "job2", status: "succeeded" })]);
    expect(deliveryScopeLabel(summary)).toBe("交付任务 2 条");
  });

  it("渲染失败与交付失败同时存在时，把两类分开说", () => {
    const note = crossScopeNote(2, 1);
    expect(note).toContain("渲染失败 2 条");
    expect(note).toContain("交付失败 1 条");
    expect(note).toContain("互不包含");
  });

  it("只有一边有失败时，解释另一边为空不是异常", () => {
    expect(crossScopeNote(3, 0)).toContain("另一项为空是正常的");
    expect(crossScopeNote(0, 2)).toContain("另一项为空是正常的");
  });

  it("两边都没失败就不多说一句", () => {
    expect(crossScopeNote(0, 0)).toBeNull();
  });
});

describe("任务页把渲染失败数量传进去（§26.54）", () => {
  it("卡片接受 renderFailed 并渲染跨范围说明，页面把「失败 / 取消」传给它", async () => {
    const { readFileSync } = await import("node:fs");
    const card = readFileSync("src/renderer/src/components/ProjectDeliverySummaryCard.tsx", "utf8");
    expect(card).toContain("renderFailed = 0");
    expect(card).toContain('data-testid="cross-scope-note"');
    const page = readFileSync("src/renderer/src/pages/TasksPage.tsx", "utf8");
    expect(page).toContain("<ProjectDeliverySummaryCard projectId={projectId} renderFailed={taskSummary.failed} />");
  });
});
