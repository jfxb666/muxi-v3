import { describe, expect, it } from "vitest";
import type { EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import {
  NOMINAL_BYTES_PER_SECOND,
  estimateBudget,
  formatDiskBytes,
  formatSpan,
  redoCostLine,
} from "../src/renderer/src/lib/delivery-budget";

describe("漂移时把重做的代价说清楚（§25.135）", () => {
  it("用与批量预算同一套口径给出时长与体积", () => {
    const ms = 48_000;
    const bytes = Math.round((ms / 1000) * NOMINAL_BYTES_PER_SECOND);
    expect(redoCostLine(ms)).toBe(`重做会重新渲染 ${formatSpan(ms)} · 粗估 ${formatDiskBytes(bytes)}`);
  });

  it("与 estimateBudget 的字节估算一致：同一个东西不能用两套经验值解释", () => {
    const plan = { expectedDurationMs: 60_000 } as unknown as EditPlanViewDto;
    const estimate = estimateBudget([plan]);
    const line = redoCostLine(60_000);
    expect(line).toContain(formatDiskBytes(estimate.estimatedBytes));
    expect(line).toContain(formatSpan(60_000));
  });

  it("带固定开销的是串行时长，不是重做时长——重做只报渲染那一段", () => {
    const line = redoCostLine(10_000);
    expect(line).toContain(formatSpan(10_000));
    expect(line).not.toContain(formatSpan(10_000 + 5_000));
  });

  it("时长缺失或非法时保持沉默", () => {
    expect(redoCostLine(null)).toBeNull();
    expect(redoCostLine(undefined)).toBeNull();
    expect(redoCostLine(0)).toBeNull();
    expect(redoCostLine(-1)).toBeNull();
    expect(redoCostLine(Number.NaN)).toBeNull();
  });
});
