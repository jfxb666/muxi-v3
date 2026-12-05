import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { buildCheckReport, checkStatusCounts, copyText, evidenceText, failedCheckLines } from "../src/renderer/src/lib/delivery-report";

const job = {
  id: "job_12345678",
  editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
  target: "mp4",
  status: "failed",
  attempt: 2,
  maxAttempts: 3,
  specSha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
  error: { code: "ffmpeg_exit", message: "第 3 段渲染失败（c.mp4 4000-9000ms）：Invalid data", retryable: true },
  timings: { portMs: 620, qaMs: 12 },
  progress: { stage: "rendering", percent: 42, at: "2026-12-04T04:00:00.000Z" },
  checks: [
    { id: "mp4_file_exists", level: "A", status: "pass", message: "成片存在" },
    { id: "mp4_duration", level: "A", status: "fail", message: "成片时长超出容差", evidence: { expectedMs: 2200, actualMs: 2253, toleranceMs: 162 } },
    { id: "mp4_frame_source_match", level: "A", status: "warn", message: "只核了 2/3 段" },
    { id: "draft_lint", level: "B", status: "fail", message: "结构不合法", evidence: "lint: exit 1" },
  ],
} as unknown as DeliveryJobViewDto;

describe("检查证据摊平", () => {
  it("对象摊成 k=v 用空格分隔，数组用逗号，空值为 null", () => {
    expect(evidenceText({ expectedMs: 2200, toleranceMs: 162 })).toBe("expectedMs=2200 toleranceMs=162");
    expect(evidenceText(["./a.mp4", "./b.mp4"])).toBe("./a.mp4, ./b.mp4");
    expect(evidenceText(null)).toBeNull();
    expect(evidenceText("")).toBeNull();
    expect(evidenceText({})).toBeNull();
  });

  it("嵌套对象与布尔值也能摊平，不抛错", () => {
    expect(evidenceText({ range: { minMs: 30, maxMs: 180 }, ok: false })).toBe("range=minMs=30 maxMs=180 ok=false");
  });

  it("只挑出 fail 的检查，并带上摊平后的证据", () => {
    const failures = failedCheckLines(job.checks);
    expect(failures.map((line) => line.id)).toEqual(["mp4_duration", "draft_lint"]);
    expect(failures[0]!.evidence).toContain("actualMs=2253");
    expect(failures[1]!.evidence).toBe("lint: exit 1");
  });

  it("计数只认 pass/warn/fail，未知状态不计入任何一档", () => {
    const counts = checkStatusCounts([
      { id: "a", level: "A", status: "pass", message: "" },
      { id: "b", level: "A", status: "warn", message: "" },
      { id: "c", level: "A", status: "skipped", message: "" },
    ] as DeliveryJobViewDto["checks"]);
    expect(counts).toEqual({ pass: 1, warn: 1, fail: 0 });
  });
});

describe("可粘贴的检查报告", () => {
  it("首行是固定标题，便于人一眼认出这段文本的用途", () => {
    expect(buildCheckReport(job).split("\n")[0]).toBe("[CEP 交付检查报告]");
  });

  it("报告里带任务、计划、错误码的可重试性与失败证据", () => {
    const report = buildCheckReport(job);
    expect(report).toContain("任务: job_12345678");
    expect(report).toContain("计划: plan_q7fk3m2pa4xb6t5rczwd8nj3yh");
    expect(report).toContain("ffmpeg_exit [可重试]");
    expect(report).toContain("1) mp4_duration [A] 成片时长超出容差");
    expect(report).toContain("证据: expectedMs=2200 actualMs=2253 toleranceMs=162");
  });

  it("报告长度稳定：spec 只截 16 位，尝试次数写完整", () => {
    const report = buildCheckReport(job);
    expect(report).toContain("spec: a1b2c3d4e5f60718…");
    expect(report).toContain("状态: failed（第 2/3 次尝试）");
  });

  it("没有失败项时仍给出通过计数，不写空的失败段", () => {
    const clean = { ...job, status: "succeeded", error: null, checks: job.checks.slice(0, 1) } as DeliveryJobViewDto;
    const report = buildCheckReport(clean);
    expect(report).toContain("检查: 通过 1 · 警告 0 · 失败 0");
    expect(report).not.toContain("失败项:");
  });
});

describe("复制兜底", () => {
  it("没有 navigator.clipboard 时返回 false，而不是抛错", () => {
    const original = (globalThis as { navigator?: unknown }).navigator;
    try {
      Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
      return copyText("x").then((ok) => expect(ok).toBe(false));
    } finally {
      Object.defineProperty(globalThis, "navigator", { value: original, configurable: true });
    }
  });

  it("clipboard 抛错时返回 false，界面据此提示手动选", () => {
    const original = (globalThis as { navigator?: unknown }).navigator;
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } },
        configurable: true,
      });
      return copyText("x").then((ok) => expect(ok).toBe(false));
    } finally {
      Object.defineProperty(globalThis, "navigator", { value: original, configurable: true });
    }
  });

  it("错误详情里有草稿现场时，报告写明几轨与条目分布", () => {
    const withDraft = {
      ...job,
      error: { code: "capcut_lint_failed", message: "多时间线结构自查未通过", retryable: true },
      facts: { errorDetails: { draftPath: "/d/MUXI-9", stage: "structure", tracks: [{ id: "main", entries: 2 }] } },
    } as unknown as DeliveryJobViewDto;
    expect(buildCheckReport(withDraft)).toContain("失败时草稿: 失败时草稿 1 轨（停在 structure 检查）：main 2 条");
  });
});
