import { describe, expect, it } from "vitest";

import type { EditPlanViewDto, PreflightResultDto } from "../src/shared/schemas/delivery-ipc";
import {
  JOB_OVERHEAD_MS,
  NOMINAL_BYTES_PER_SECOND,
  budgetLine,
  diskFreeFromPreflight,
  estimateBudget,
  formatDiskBytes,
  formatSpan,
} from "../src/renderer/src/lib/delivery-budget";

function plan(id: string, expectedDurationMs: number): EditPlanViewDto {
  return { id, expectedDurationMs, status: "validated", planVersion: 1, isHead: true, checks: [] } as unknown as EditPlanViewDto;
}

function preflight(free: number | undefined): PreflightResultDto {
  return {
    editPlanId: "plan_a",
    ready: true,
    estimatedBytes: 1000,
    checkedAt: "2026-12-05T00:00:00.000Z",
    checks: [
      { id: "capcut_cli", label: "CLI", status: "pass", message: "ok" },
      free === undefined
        ? { id: "disk_space", label: "磁盘余量", status: "warn", message: "读不到" }
        : { id: "disk_space", label: "磁盘余量", status: "pass", message: "ok", evidence: { free } },
    ],
  };
}

describe("并发预算", () => {
  it("串行时长含每任务固定开销", () => {
    const budget = estimateBudget([plan("a", 90_000), plan("b", 60_000)], { freeBytes: 1024 ** 3 });
    expect(budget.jobs).toBe(2);
    expect(budget.totalDurationMs).toBe(150_000);
    expect(budget.serialMs).toBe(150_000 + 2 * JOB_OVERHEAD_MS);
  });

  it("字节数按粗估码率折算", () => {
    const budget = estimateBudget([plan("a", 30_000)]);
    expect(budget.estimatedBytes).toBe(Math.round(30 * NOMINAL_BYTES_PER_SECOND));
  });

  it("余量未知时不猜结论", () => {
    const budget = estimateBudget([plan("a", 30_000)], { freeBytes: null });
    expect(budget.verdict).toBe("unknown");
    expect(budgetLine(budget)).toContain("磁盘余量未知");
  });

  it("超过空闲空间判 over，占一半以上判 tight，其余 ok", () => {
    const bytes = estimateBudget([plan("a", 30_000)]).estimatedBytes;
    expect(estimateBudget([plan("a", 30_000)], { freeBytes: bytes - 1 }).verdict).toBe("over");
    expect(estimateBudget([plan("a", 30_000)], { freeBytes: bytes * 1.2 }).verdict).toBe("tight");
    expect(estimateBudget([plan("a", 30_000)], { freeBytes: bytes * 3 }).verdict).toBe("ok");
  });

  it("坏期望时长不计入，不产生 NaN", () => {
    const budget = estimateBudget([plan("a", Number.NaN), plan("b", -1), plan("c", 10_000)], { freeBytes: 10 ** 9 });
    expect(budget.totalDurationMs).toBe(10_000);
    expect(Number.isFinite(budget.estimatedBytes)).toBe(true);
  });

  it("空选择不出结论", () => {
    expect(budgetLine(estimateBudget([], { freeBytes: 1024 }))).toBeNull();
    expect(estimateBudget([]).verdict).toBe("unknown");
  });

  it("磁盘余量只从 disk_space 证据里取", () => {
    expect(diskFreeFromPreflight(preflight(5 * 1024 ** 3))).toBe(5 * 1024 ** 3);
    expect(diskFreeFromPreflight(preflight(undefined))).toBeNull();
    expect(diskFreeFromPreflight(null)).toBeNull();
  });

  it("字节与时长格式化", () => {
    expect(formatDiskBytes(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(formatDiskBytes(5 * 1024 ** 2)).toBe("5.0 MB");
    expect(formatDiskBytes(2048)).toBe("2.0 KB");
    expect(formatDiskBytes(Number.NaN)).toBe("未知");
    expect(formatSpan(45_000)).toBe("45 秒");
    expect(formatSpan(180_000)).toBe("3 分");
    expect(formatSpan(200_000)).toBe("3 分 20 秒");
    expect(formatSpan(0)).toBe("0 秒");
  });

  it("预算行按结论换措辞", () => {
    const bytes = estimateBudget([plan("a", 30_000)]).estimatedBytes;
    expect(budgetLine(estimateBudget([plan("a", 30_000)], { freeBytes: bytes - 1 }))).toContain("分批交付");
    expect(budgetLine(estimateBudget([plan("a", 30_000)], { freeBytes: bytes * 1.2 }))).toContain("挤占");
    expect(budgetLine(estimateBudget([plan("a", 30_000)], { freeBytes: bytes * 3 }))).toContain("余量充足");
  });
});
