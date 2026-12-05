import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { recreateNote } from "../src/renderer/src/lib/delivery-mode-note";

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_1",
    target: "mp4",
    status: "running",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k",
    specSha256: "a".repeat(64),
    checks: [],
    facts: {},
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    ...overrides,
  } as DeliveryJobViewDto;
}

describe("重建任务的注记", () => {
  it("普通任务不加任何注记", () => {
    expect(recreateNote(job({ mode: "ensure", status: "failed" }))).toBeNull();
  });

  it("重建任务第 1 次就失败：说清「不是偶发」，并指向环境而不是重试", () => {
    const note = recreateNote(job({ mode: "recreate", status: "failed", attempt: 1 }));
    expect(note?.tone).toBe("danger");
    expect(note?.text).toContain("第 1 次尝试就失败");
    expect(note?.text).toContain("预检");
    expect(note?.text).not.toContain("点重试");
  });

  it("重建任务在跑：说明尝试次数是重新计的", () => {
    const note = recreateNote(job({ mode: "recreate", status: "running", attempt: 1, maxAttempts: 3 }));
    expect(note?.tone).toBe("info");
    expect(note?.text).toContain("1/3");
    expect(note?.text).toContain("从头计");
  });

  it("重建任务排队中也提示（用户刚点了「重新生成」）", () => {
    expect(recreateNote(job({ mode: "recreate", status: "queued", attempt: 0 }))?.text).toContain("0/3");
  });

  it("重建任务成功或取消后不再解释来历", () => {
    expect(recreateNote(job({ mode: "recreate", status: "succeeded", attempt: 1 }))).toBeNull();
    expect(recreateNote(job({ mode: "recreate", status: "cancelled" }))).toBeNull();
  });
});

describe("卡片真的渲染它", () => {
  it("卡片里有这个注记的位置，且取自本模块", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../src/renderer/src/components/DeliveryJobCard.tsx"), "utf8");
    expect(source).toContain("recreateNote(job)");
    expect(source).toContain('data-testid="job-mode-note"');
  });
});
