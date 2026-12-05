import { describe, expect, it } from "vitest";
import { diagnosticsSummary } from "../src/shared/diagnostics-summary";

const base = {
  status: "failed",
  errorCode: "ffmpeg_exit",
  environment: null,
  failureDraft: null,
  lastPreflight: null,
  lastReclaimAt: null,
} as const;

describe("诊断包摘要（§26.68）", () => {
  it("失败时先说结论再说下一步", () => {
    const summary = diagnosticsSummary(base);
    expect(summary.headline).toBe("交付失败：渲染中断");
    expect(summary.next).toContain("重试");
    expect(summary.facts).toEqual([]);
  });

  it("成功时没有下一步", () => {
    const summary = diagnosticsSummary({ ...base, status: "succeeded", errorCode: null });
    expect(summary.headline).toBe("交付成功");
    expect(summary.next).toBeNull();
  });

  it("环境类失败把环境项写进下一步，而不是让人反复重试", () => {
    const summary = diagnosticsSummary({ ...base, errorCode: "disk_full", environment: { id: "disk_space", label: "磁盘空间" } });
    expect(summary.next).toContain("磁盘空间");
  });

  it("草稿现场进补证，几轨、差哪条一眼看到", () => {
    const summary = diagnosticsSummary({
      ...base,
      failureDraft: { draftPath: "/d/X", stage: "structure", tracks: [{ id: "main", entries: 2 }], expected: [{ id: "main", entries: null }, { id: "outro", entries: null }] },
    });
    expect(summary.facts[0]).toContain("少了 outro 轨");
  });

  it("刚清理过与预检过期都要提醒：产物不见了、卡住的项可能变了", () => {
    const summary = diagnosticsSummary({
      ...base,
      lastReclaimAt: "2026-12-05T09:00:00.000Z",
      lastPreflight: { state: "stale", headline: "环境可用" },
    });
    expect(summary.facts.join("\n")).toContain("最近清理过产物");
    expect(summary.facts.join("\n")).toContain("已过期");
  });

  it("不认识的码也给一句人话，并把码带上", () => {
    const summary = diagnosticsSummary({ ...base, errorCode: "some_new_code" });
    expect(summary.headline).toBe("交付以「failed」结束（some_new_code）");
    expect(summary.next).toBeNull();
  });
});
