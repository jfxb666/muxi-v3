import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeliveryDiagnosticSummary } from "../src/renderer/src/components/DeliveryDiagnosticSummary";
import type { DeliveryDiagnosticsDto } from "../src/shared/schemas/delivery-ipc";

const d = {
  schemaVersion: 1,
  generatedAt: "2026-12-04T10:00:00.000Z",
  app: { version: "0.1.0", platform: "win32", arch: "x64", capcutCliVersion: "0.36.0" },
  plan: { id: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh", planVersion: 2, status: "validated", specSha256: "a".repeat(64), expectedDurationMs: 90000, variantId: "v1", batchId: "b1" },
  job: { id: "job_abcdef123456", target: "jianying", status: "failed", mode: "ensure", attempt: 2, maxAttempts: 3, deliveryKey: "k", errorCode: "capcut_unsupported_library", errorMessage: "库不满足", startedAt: "2026-12-04T09:59:00.000Z", finishedAt: "2026-12-04T10:00:00.000Z", renderJobId: null, draftExportId: null, facts: {}, lastStage: "drafting" },
  checks: [],
  events: [],
  audit: { checked: 3, issues: [] },
  baseline: { samples: 5, medianPortMs: 30000, medianQaMs: 1000, sufficient: true },
  environment: { id: "draft_library", label: "草稿库" },
  lastPreflight: { state: "blocked", checkedAt: "2026-12-04T09:40:00.000Z", ageMinutes: 20, ready: false, fails: [{ id: "draft_library", message: "没有 5.9.x 种子" }], warns: [] },
} as unknown as DeliveryDiagnosticsDto;

describe("诊断摘要组件", () => {
  it("渲染四行标签与结论，并给收起入口", () => {
    const html = renderToStaticMarkup(h(DeliveryDiagnosticSummary, { diagnostics: d, onClose: () => {} }));
    expect(html).toContain("环境归因");
    expect(html).toContain("草稿库（draft_library）");
    expect(html).toContain("当前环境");
    expect(html).toContain("数据自洽");
    expect(html).toContain("耗时");
    expect(html).toContain("收起");
  });
});
