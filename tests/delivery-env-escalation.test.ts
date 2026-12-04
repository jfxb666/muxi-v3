import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { escalateEnvironment, REPEAT_THRESHOLD } from "../src/renderer/src/lib/delivery-env-escalation";

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_" + Math.random().toString(36).slice(2, 10),
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "failed",
    attempt: 1,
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
    error: { code: "disk_full", message: "磁盘不足", retryable: false },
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

function diskFail(hour: number) {
  return job({
    id: `job_disk_${hour}`,
    createdAt: `2026-12-05T0${hour}:00:00.000Z`,
    finishedAt: `2026-12-05T0${hour}:00:10.000Z`,
  });
}

describe("反复失败的环境项升级成一个动作", () => {
  it(`同一项失败到 ${REPEAT_THRESHOLD} 次才升级，两次还只是偶发`, () => {
    expect(escalateEnvironment([diskFail(1), diskFail(2)])).toBeNull();
    const escalation = escalateEnvironment([diskFail(1), diskFail(2), diskFail(3)]);
    expect(escalation?.checkId).toBe("disk_space");
    expect(escalation?.failures).toBe(3);
    expect(escalation?.headline).toContain("3 次");
  });

  it("只算环境类的码；内容类失败再多也不升级", () => {
    const contentFailures = [1, 2, 3, 4].map((index) =>
      job({ id: `job_c${index}`, error: { code: "ffmpeg_exit", message: "段失败", retryable: true } }),
    );
    expect(escalateEnvironment(contentFailures)).toBeNull();
  });

  it("失败之后成功过，就不再升级——环境已经恢复", () => {
    const recovered = job({
      id: "job_ok",
      status: "succeeded",
      error: null,
      createdAt: "2026-12-05T09:00:00.000Z",
      finishedAt: "2026-12-05T09:00:30.000Z",
    });
    expect(escalateEnvironment([diskFail(1), diskFail(2), diskFail(3), recovered])).toBeNull();
  });

  it("有磁盘数字时给量化的腾空数字", () => {
    const escalation = escalateEnvironment([diskFail(1), diskFail(2), diskFail(3)], {
      disk: { requiredBytes: 3_000_000_000, freeBytes: 1_000_000_000, reclaimableBytes: 4_000_000_000 },
    });
    expect(escalation?.action).toContain("至少腾出");
    expect(escalation?.action).toContain("可清理清单");
  });

  it("空间其实够时，明确说「可能不是空间不足」，不误导人去删东西", () => {
    const escalation = escalateEnvironment([diskFail(1), diskFail(2), diskFail(3)], {
      disk: { requiredBytes: 100, freeBytes: 1_000_000, reclaimableBytes: 0 },
    });
    expect(escalation?.action).toContain("可能不是空间不足");
    expect(escalation?.action).not.toContain("腾出");
  });

  it("没有磁盘数字时退化成一句可执行的话，不编数字", () => {
    const escalation = escalateEnvironment([diskFail(1), diskFail(2), diskFail(3)]);
    expect(escalation?.action).toContain("磁盘空间不足");
    expect(escalation?.action).not.toMatch(/\d+ ?(GB|MB)/);
  });

  it("多个环境项都超阈值时，报失败最多的那个", () => {
    const draftFailures = [1, 2, 3, 4].map((index) =>
      job({
        id: `job_d${index}`,
        error: { code: "capcut_unsupported_library", message: "草稿库不兼容", retryable: false },
        finishedAt: `2026-12-05T0${index}:00:10.000Z`,
      }),
    );
    const disk = [diskFail(5), diskFail(6), diskFail(7)];
    expect(escalateEnvironment([...draftFailures, ...disk])?.checkId).toBe("draft_library");
  });

  it("空队列与全是成功时什么都不报", () => {
    expect(escalateEnvironment([])).toBeNull();
    expect(escalateEnvironment([job({ status: "succeeded", error: null })])).toBeNull();
  });
});
