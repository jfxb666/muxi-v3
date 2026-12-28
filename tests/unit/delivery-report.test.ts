import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeliveryEncoding } from "../../src/renderer/src/components/DeliverySelection";
import { ExportQcSummaryList } from "../../src/renderer/src/components/ExportQcSummaryList";
import { sessionDelivery } from "../../src/renderer/src/hooks/session-delivery";
import type { BackgroundJobDto, ExportedFileQcDto } from "../../src/shared/duanju-ipc";

const pass: ExportedFileQcDto = {
  status: "pass", actualDurationSec: 121, expectedDurationSec: 121, durationDeltaSec: 0,
  fileSizeBytes: 1048576, hasVideo: true, hasAudio: true, blackFrameCount: 0,
  blackDurationSec: 0, longSilenceCount: 0, issues: [], checkedAt: "2026-12-27T10:00:00Z",
};

describe("file delivery report", () => {
  it("reports pending capability instead of implying hardware acceleration", () => {
    const html = renderToStaticMarkup(createElement(DeliveryEncoding, { env: null }));
    expect(html).toContain("编码器待检测");
    expect(html).not.toContain("GPU");
  });

  it("surfaces failures first and distinguishes missing measurements from passing files", () => {
    const html = renderToStaticMarkup(createElement(ExportQcSummaryList, {
      keyPrefix: "test",
      files: [
        { clipNo: 1, filePath: "good.mp4", durationSec: 121, reused: true, qc: pass },
        { clipNo: 2, filePath: "legacy.mp4", durationSec: 110 },
        { clipNo: 3, filePath: "bad.mp4", durationSec: 121,
          qc: { ...pass, status: "fail", hasAudio: false, issues: ["缺少音轨"], longSilenceCount: 2 } },
      ],
    }));
    expect(html).toContain("bad.mp4");
    expect(html.indexOf("bad.mp4")).toBeLessThan(html.indexOf("good.mp4"));
    expect(html).toContain("缺少音轨");
    expect(html).toContain("未质检");
    expect(html).toContain("已复用");
    expect(html).toContain("长静音 2 处");
  });
});

describe("MP4 job updates", () => {
  const completed: BackgroundJobDto = {
    jobId: "latest", kind: "export_mp4", status: "completed", sessionId: "project",
    dramaTitle: "Test", episodesDir: "output", stage: "mp4", percent: 100, message: "done",
    createdAt: "2026-12-27T10:00:00Z", elapsedMs: 600,
    mp4Result: { outputDir: "newest", exportedFiles: [] },
  };
  const pending = { jobId: "latest", outputDir: "newest", count: 1 };

  it("retains the newest report in a newest-first history when another job updates", () => {
    const older = { ...completed, jobId: "old", mp4Result: { outputDir: "old", exportedFiles: [] } };
    const jobs = [{ ...completed, sessionId: "other" }, completed, older];
    expect(sessionDelivery(jobs, "export_mp4", "project", null).result?.outputDir).toBe("newest");
    expect(sessionDelivery(jobs, "mashup_mp4", "project", null).result).toBeNull();
  });

  it("matches a mashup completion even before enqueue resolves and clears stale queue notices", () => {
    const job = { ...completed, kind: "mashup_mp4" as const };
    expect(sessionDelivery([job], job.kind, job.sessionId, pending)).toEqual({ result: job.mp4Result, notice: null });
    const running = { ...job, status: "running" as const, mp4Result: undefined };
    expect(sessionDelivery([running], job.kind, job.sessionId, pending)).toEqual({ result: null, notice: pending });
    for (const status of ["failed", "cancelled", "interrupted"] as const) {
      expect(sessionDelivery([{ ...running, status }], job.kind, job.sessionId, pending))
        .toEqual({ result: null, notice: null });
    }
  });
});
