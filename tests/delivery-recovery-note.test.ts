import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { recoveryNote } from "../src/renderer/src/lib/delivery-queue";

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    mode: "ensure",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "succeeded",
    attempt: 2,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    planVersion: 1,
    planIsHead: true,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    startedAt: "2026-12-05T08:00:00.000Z",
    finishedAt: "2026-12-05T08:00:10.000Z",
    heartbeatAt: null,
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:00:10.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

describe("「这次好了」是怎么好的", () => {
  it("重试后成功时，说清从第几次失败恢复、上次什么原因", () => {
    const note = recoveryNote(
      job({ facts: { recoveredFrom: { attempt: 1, errorCode: "ffmpeg_exit", at: "2026-12-05T07:59:00.000Z" } } }),
    );
    expect(note).toContain("第 1 次失败");
    expect(note).toContain("ffmpeg_exit");
  });

  it("第一次就成功不写这句——没有恢复可言", () => {
    expect(recoveryNote(job({ attempt: 1, facts: { durationMs: 90000 } }))).toBeNull();
  });

  it("失败中的任务不写恢复说明（还没恢复）", () => {
    expect(
      recoveryNote(job({ status: "failed", facts: { recoveredFrom: { attempt: 1, errorCode: "x", at: null } } })),
    ).toBeNull();
  });

  it("旧的失败事件没记原因时，说「未记录」而不是编一个码", () => {
    const note = recoveryNote(job({ facts: { recoveredFrom: { attempt: 2, errorCode: null, at: null } } }));
    expect(note).toContain("未记录");
  });

  it("事实字段坏掉时不崩、也不显示半句话", () => {
    expect(recoveryNote(job({ facts: { recoveredFrom: { attempt: "1" } } }))).toBeNull();
    expect(recoveryNote(job({ facts: { recoveredFrom: null } }))).toBeNull();
  });
});
