import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { environmentSkipCodes, retryButtonLabel, retrySplit } from "../src/renderer/src/lib/delivery-retry-env";
import type { EnvEscalation } from "../src/renderer/src/lib/delivery-env-escalation";

function job(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "j1",
    projectId: "p1",
    editPlanId: "plan_a",
    target: "jianying",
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
    facts: null,
    error: { code: "capcut_lint_failed", message: "m", retryable: true },
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-05T09:00:00.000Z",
    updatedAt: "2026-12-05T09:00:00.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

const ESCALATION: EnvEscalation = {
  checkId: "draft_library",
  label: "草稿库",
  failures: 3,
  headline: "草稿库一直没修好",
  action: "整理草稿库",
};

describe("重试前先认环境（§26.30）", () => {
  it("只把落在该环境项上的错误码挑出来", () => {
    const jobs = [
      job({ id: "a", error: { code: "capcut_unsupported_library", message: "m", retryable: false } }),
      job({ id: "b", error: { code: "capcut_lint_failed", message: "m", retryable: true } }),
      job({ id: "c", error: { code: "ffmpeg_exit", message: "m", retryable: true } }),
    ];
    expect(environmentSkipCodes(jobs, ESCALATION)).toEqual(["capcut_unsupported_library"]);
  });

  it("没有升级信号时不跳任何东西——不能凭猜把失败挡在门外", () => {
    const jobs = [job({ error: { code: "capcut_unsupported_library", message: "m", retryable: true } })];
    expect(environmentSkipCodes(jobs, null)).toEqual([]);
    expect(retrySplit(jobs, null)).toEqual({ retryable: 1, blocked: 0, skipCodes: [] });
  });

  it("次数用尽或本就不可重试的，不算进 blocked（它们另有原因）", () => {
    const jobs = [
      job({ id: "a", attempt: 3, error: { code: "capcut_unsupported_library", message: "m", retryable: true } }),
      job({ id: "b", error: { code: "capcut_lint_failed", message: "m", retryable: false } }),
      job({ id: "c", error: { code: "ffmpeg_exit", message: "m", retryable: true } }),
    ];
    const split = retrySplit(jobs, ESCALATION);
    expect(split).toEqual({ retryable: 1, blocked: 0, skipCodes: ["capcut_unsupported_library"] });
  });

  it("按钮把「跳过几条」写在脸上，全被挡住时直接说重试无效", () => {
    expect(retryButtonLabel({ retryable: 2, blocked: 0, skipCodes: [] })).toBe("重试可重试的失败件（2）");
    expect(retryButtonLabel({ retryable: 2, blocked: 1, skipCodes: ["x"] })).toBe("重试 2 条（跳过 1 条环境类）");
    expect(retryButtonLabel({ retryable: 0, blocked: 2, skipCodes: ["x"] })).toBe("先修环境（2 条被挡住，重试无效）");
    expect(retryButtonLabel({ retryable: 0, blocked: 0, skipCodes: [] })).toBe("重试失败件");
  });
});
