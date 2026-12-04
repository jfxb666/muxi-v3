import { describe, expect, it } from "vitest";
import type { DeliveryDiagnosticsDto } from "../src/shared/schemas/delivery-ipc";
import { diagnosticSummary } from "../src/renderer/src/lib/delivery-diagnostic-summary";

function diag(overrides: Record<string, unknown> = {}): DeliveryDiagnosticsDto {
  const base = {
    schemaVersion: 1,
    generatedAt: "2026-12-04T10:00:00.000Z",
    app: { version: "0.1.0", platform: "win32", arch: "x64", capcutCliVersion: "0.36.0" },
    plan: {
      id: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
      planVersion: 2,
      status: "validated",
      specSha256: "a".repeat(64),
      expectedDurationMs: 90000,
      variantId: "v1",
      batchId: "b1",
    },
    job: {
      id: "job_1",
      target: "jianying",
      status: "failed",
      mode: "ensure",
      attempt: 2,
      maxAttempts: 3,
      deliveryKey: "k",
      errorCode: "capcut_unsupported_library",
      errorMessage: "草稿库不满足前置",
      startedAt: "2026-12-04T09:59:00.000Z",
      finishedAt: "2026-12-04T10:00:00.000Z",
      renderJobId: null,
      draftExportId: null,
      facts: {},
      lastStage: "drafting",
    },
    checks: [],
    events: [],
    fingerprint: {
      status: "consistent",
      items: [{ id: "spec_sha", status: "pass", message: "任务与计划指向同一份 CEP" }],
    },
    audit: { checked: 3, issues: [] },
    baseline: { samples: 5, medianPortMs: 30000, medianQaMs: 1000, sufficient: true },
    environment: { id: "draft_library", label: "草稿库" },
    lastPreflight: { state: "blocked", checkedAt: "2026-12-04T09:40:00.000Z", ageMinutes: 20, ready: false, fails: [{ id: "draft_library", message: "没有 5.9.x 种子" }], warns: [] },
  };
  return { ...base, ...overrides } as unknown as DeliveryDiagnosticsDto;
}

function line(summary: ReturnType<typeof diagnosticSummary>, key: string) {
  const found = summary.find((item) => item.key === key);
  if (!found) throw new Error("missing line " + key);
  return found;
}

describe("诊断摘要四行", () => {
  it("环境类失败：第一行指出具体环境项，第二行说当前环境有问题", () => {
    const summary = diagnosticSummary(diag());
    expect(line(summary, "environment").value).toBe("草稿库（draft_library）");
    expect(line(summary, "environment").tone).toBe("danger");
    expect(line(summary, "preflight").value).toContain("有问题 1 项");
    expect(line(summary, "preflight").value).toContain("20 分钟前");
  });

  it("非环境类失败：明确写「与环境无关」，不让用户去修环境", () => {
    const summary = diagnosticSummary(
      diag({ environment: null, job: { ...diag().job, errorCode: "ffmpeg_exit" } })
    );
    expect(line(summary, "environment").value).toBe("与环境无关（ffmpeg_exit）");
    expect(line(summary, "environment").tone).toBe("neutral");
  });

  it("没查过预检时说「未检查」，不说「正常」", () => {
    const summary = diagnosticSummary(diag({ lastPreflight: null }));
    expect(line(summary, "preflight").value).toBe("未检查");
    expect(line(summary, "preflight").tone).toBe("neutral");
  });

  it("审计有问题时如实计入", () => {
    const summary = diagnosticSummary(diag({ audit: { checked: 3, issues: [{ kind: "cancelled_with_artifact", jobId: "job_1", message: "取消却挂了产物" }] } }));
    expect(line(summary, "audit").value).toBe("1 处不一致");
    expect(line(summary, "audit").tone).toBe("danger");
  });

  it("样本不足时不说倍数", () => {
    const summary = diagnosticSummary(diag({ baseline: { samples: 1, medianPortMs: null, medianQaMs: null, sufficient: false } }));
    expect(line(summary, "timing").value).toContain("还没有可比的历史");
  });

  it("耗时与平时对比：60 秒 vs 31 秒 = 1.9 倍，并标成偏慢", () => {
    const summary = diagnosticSummary(diag());
    expect(line(summary, "timing").value).toBe("60s · 平时 31s（1.9 倍）");
    expect(line(summary, "timing").tone).toBe("warning");
  });

  it("缺起止时间时说没有完整时间，不编 0 秒", () => {
    const summary = diagnosticSummary(diag({ job: { ...diag().job, finishedAt: null } }));
    expect(line(summary, "timing").value).toBe("没有完整的起止时间");
  });

  it("五行顺序固定：环境 → 当前环境 → 指纹 → 数据 → 耗时", () => {
    expect(diagnosticSummary(diag()).map((item) => item.key)).toEqual([
      "environment",
      "preflight",
      "fingerprint",
      "audit",
      "timing",
    ]);
  });
});
describe("交付指纹摘要（§25.127）", () => {
  const withFingerprint = (fingerprint: unknown) => diag({ fingerprint });

  it("自洽时明确写「任务 = 计划」，而不是只说「正常」", () => {
    const entry = line(diagnosticSummary(withFingerprint({
      status: "consistent",
      items: [{ id: "spec_sha", status: "pass", message: "任务与计划指向同一份 CEP" }],
    })), "fingerprint");
    expect(entry.value).toBe("自洽（任务 = 计划）");
    expect(entry.tone).toBe("mint");
  });

  it("漂移时说清是哪一项、两个值差在哪", () => {
    const entry = line(diagnosticSummary(withFingerprint({
      status: "drifted",
      items: [{ id: "spec_sha", status: "fail", message: "任务记录的 CEP 指纹与计划当前指纹不同（任务交付的是旧版本，或计划被改写）" }],
    })), "fingerprint");
    expect(entry.value).toContain("不一致");
    expect(entry.value).toContain("旧版本");
    expect(entry.tone).toBe("danger");
  });

  it("无法核对时给 warning，不冒充通过", () => {
    const entry = line(diagnosticSummary(withFingerprint({
      status: "unknown",
      items: [{ id: "delivery_key", status: "warn", message: "无法从计划重算交付键" }],
    })), "fingerprint");
    expect(entry.value).toContain("无法核对");
    expect(entry.tone).toBe("warning");
  });

  it("DNS 字段缺失时给 neutral，不崩", () => {
    const entry = line(diagnosticSummary(withFingerprint(undefined)), "fingerprint");
    expect(entry.value).toBe("没有可核对的字段");
    expect(entry.tone).toBe("neutral");
  });
});
