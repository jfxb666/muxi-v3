import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { comparisonNote, previousSuccess } from "../src/renderer/src/lib/delivery-comparison";

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_aaaaaaaa",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "failed",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    planVersion: 2,
    planIsHead: true,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: { code: "ffmpeg_exit", message: "第 2 段失败", retryable: true },
    startedAt: "2026-12-05T08:10:00.000Z",
    finishedAt: "2026-12-05T08:10:41.000Z",
    heartbeatAt: null,
    createdAt: "2026-12-05T08:10:00.000Z",
    updatedAt: "2026-12-05T08:10:41.000Z",
    progress: null,
    timings: { portMs: 41000, qaMs: 0 },
    ...overrides,
  } as DeliveryJobViewDto;
}

describe("上次成功与本次失败的对照", () => {
  it("只认同计划同目标且更早的成功", () => {
    const now = job({ id: "job_now", createdAt: "2026-12-05T09:00:00.000Z" });
    const list = [
      job({ id: "job_prev", status: "succeeded", createdAt: "2026-12-05T08:00:00.000Z" }),
      job({ id: "job_other_target", status: "succeeded", target: "jianying", createdAt: "2026-12-05T08:30:00.000Z" }),
      job({ id: "job_other_plan", status: "succeeded", editPlanId: "plan_zzzzzzzzzzzzzzzzzzzzzzzzzz", createdAt: "2026-12-05T08:40:00.000Z" }),
      job({ id: "job_later", status: "succeeded", createdAt: "2026-12-05T09:30:00.000Z" }),
      job({ id: "job_failed_before", status: "failed", createdAt: "2026-12-05T07:00:00.000Z" }),
    ];
    expect(previousSuccess(list, now)?.id).toBe("job_prev");
    expect(previousSuccess(list, null)).toBeNull();
  });

  it("有多次成功时取最近的那一次", () => {
    const now = job({ id: "job_now", createdAt: "2026-12-05T09:00:00.000Z" });
    const list = [
      job({ id: "job_a", status: "succeeded", createdAt: "2026-12-05T07:00:00.000Z" }),
      job({ id: "job_b", status: "succeeded", createdAt: "2026-12-05T08:30:00.000Z" }),
      job({ id: "job_c", status: "succeeded", createdAt: "2026-12-05T08:00:00.000Z" }),
    ];
    expect(previousSuccess(list, now)?.id).toBe("job_b");
  });

  it("同一内容成功过 → 指向环境，而不是内容", () => {
    const now = job({ id: "job_now" });
    const list = [job({ id: "job_prev", status: "succeeded", specSha256: "a".repeat(64), planVersion: 2, createdAt: "2026-12-05T08:00:00.000Z" })];
    const note = comparisonNote(list, now);
    expect(note).toContain("v2");
    expect(note).toContain("上次成功用时 41s");
    expect(note).toContain("环境或端口");
    expect(note).not.toContain("改坏了");
  });

  it("内容改过 → 先怀疑自己刚改的东西", () => {
    const now = job({ id: "job_now", specSha256: "b".repeat(64) });
    const list = [job({ id: "job_prev", status: "succeeded", specSha256: "a".repeat(64), planVersion: 2, createdAt: "2026-12-05T08:00:00.000Z" })];
    const note = comparisonNote(list, now);
    expect(note).toContain("内容已改");
    expect(note).toContain("改坏了");
  });

  it("指纹缺失时只说有上一次成功，不替用户下结论", () => {
    const now = job({ id: "job_now", specSha256: "" });
    const list = [job({ id: "job_prev", status: "succeeded", specSha256: "a".repeat(64), createdAt: "2026-12-05T08:00:00.000Z", startedAt: null, finishedAt: null })];
    const note = comparisonNote(list, now);
    expect(note).toContain("指纹不全");
    expect(note).not.toContain("环境或端口");
    expect(note).not.toContain("改坏了");
  });

  it("没有上一次成功就没有对照；时间坏掉也不编一个用时", () => {
    expect(comparisonNote([], job({ id: "job_now" }))).toBeNull();
    const now = job({ id: "job_now" });
    const list = [job({ id: "job_prev", status: "succeeded", createdAt: "2026-12-05T08:00:00.000Z", startedAt: null, finishedAt: "2026-12-05T08:00:00.000Z" })];
    expect(comparisonNote(list, now)).not.toContain("用时");
  });
});
