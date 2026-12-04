import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { breakdownLine, failureBreakdown, filterByGroup, toggleGroupFilter } from "../src/renderer/src/lib/delivery-failure-breakdown";

let seq = 0;
function job(code: string | null, overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  seq += 1;
  return {
    id: "job_" + seq,
    projectId: "p1",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: code === null ? "succeeded" : "failed",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k" + seq,
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: {},
    error: code ? { code, message: code, retryable: false } : null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as unknown as DeliveryJobViewDto;
}

describe("按原因聚合失败", () => {
  it("环境类按环境项归组，非环境类按错误码归组，成功件不计", () => {
    const groups = failureBreakdown([
      job("capcut_unsupported_library"),
      job("capcut_unsupported_library"),
      job("source_hash_mismatch"),
      job("ffmpeg_exit"),
      job(null),
    ]);
    expect(groups.map((group) => [group.key, group.count])).toEqual([
      ["env:draft_library", 2],
      // 同为 1 个时「可修的」环境项在前，再按分组键稳定排序
      ["env:sources_present", 1],
      ["code:ffmpeg_exit", 1],
    ]);
    expect(groups.find((group) => group.key === "env:draft_library")?.fixable).toBe(true);
    expect(groups.find((group) => group.key === "code:ffmpeg_exit")?.fixable).toBe(false);
  });

  it("没有错误码的失败件归到 unknown，而不是被吞掉", () => {
    const groups = failureBreakdown([job(null, { status: "failed", error: null })]);
    expect(groups).toEqual([
      { key: "code:unknown", label: "unknown", count: 1, fixable: false, codes: ["unknown"] },
    ]);
  });

  it("同数量时：可修的排前面，再按标签稳定排序", () => {
    const groups = failureBreakdown([job("ffmpeg_exit"), job("disk_full"), job("capcut_spawn_failed")]);
    expect(groups.map((group) => group.key)).toEqual(["env:capcut_cli", "env:disk_space", "code:ffmpeg_exit"]);
    // 三个都是 1 个：两个环境项按 key 排（capcut_cli < disk_space），非环境类垫底
  });

  it("汇总一句话：只有一类时说「全部是」，多类时给出主因与其余", () => {
    expect(breakdownLine([])).toBeNull();
    expect(breakdownLine(failureBreakdown([job("disk_full"), job("disk_full")]))).toBe("2 个失败，全部是磁盘余量");
    expect(
      breakdownLine(failureBreakdown([job("disk_full"), job("disk_full"), job("ffmpeg_exit")]))
    ).toBe("3 个失败，其中 2 个是磁盘余量，另有 1 个其它原因");
  });
});

describe("筛选与取消筛选", () => {
  it("点一次筛上，再点同一类取消", () => {
    expect(toggleGroupFilter(null, "env:draft_library")).toBe("env:draft_library");
    expect(toggleGroupFilter("env:draft_library", "env:draft_library")).toBeNull();
    expect(toggleGroupFilter("env:draft_library", "code:ffmpeg_exit")).toBe("code:ffmpeg_exit");
  });

  it("筛选只留该组失败件；取消筛选回到全量", () => {
    const jobs = [job("capcut_unsupported_library"), job("ffmpeg_exit"), job(null)];
    expect(filterByGroup(jobs, "env:draft_library").map((item) => item.error?.code)).toEqual([
      "capcut_unsupported_library",
    ]);
    expect(filterByGroup(jobs, null)).toHaveLength(3);
  });
});
