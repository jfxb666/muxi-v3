import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchExportCompletedSessions } from "../../src/main/duanju/batch-session-exporter";
import { exportSessionToMp4 } from "../../src/main/duanju/cut-series";
import { auditExportedMp4, summarizeExportQc } from "../../src/main/duanju/export-qc";
import { exportMashupSessionToMp4 } from "../../src/main/duanju/mashup-series";
import { saveMashupSession, savePlanSession, setStoreDataDirForTests } from "../../src/main/storage/app-store";
import { AppToastHost, batchExportToast } from "../../src/renderer/src/App";
import type { BatchExportCompletedInputDto, ExportMp4ResultDto } from "../../src/shared/duanju-ipc";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("../../src/main/duanju/cut-series", () => ({ exportSessionToMp4: vi.fn() }));
vi.mock("../../src/main/duanju/mashup-series", () => ({ exportMashupSessionToMp4: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn,
}));

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-qc-"));
  setStoreDataDirForTests(path.join(dir, "userData"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  setStoreDataDirForTests(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("MP4 成片质检", () => {
  async function startScan(duration = "10", expectedDurationSec = 10) {
    vi.useFakeTimers();
    const filePath = path.join(dir, "clip.mp4");
    fs.writeFileSync(filePath, Buffer.alloc(2048));
    const probe = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    const scan = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn() });
    scan.kill.mockImplementation(() => scan.emit("close", null));
    spawn.mockReturnValueOnce(probe).mockReturnValueOnce(scan);

    const controller = new AbortController();
    const pending = auditExportedMp4({ filePath, expectedDurationSec, signal: controller.signal });
    probe.stdout.emit("data", Buffer.from(JSON.stringify({
      streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }],
      format: { duration },
    })));
    probe.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    return { controller, pending, scan };
  }

  it.each(["超时", "失败", "已取消"])("音画轨、时长均正常，黑屏扫描%s仍提示人工复看", async (reason) => {
    const { controller, pending, scan } = await startScan();
    if (reason === "失败") scan.emit("close", 1);
    else if (reason === "已取消") controller.abort();
    else await vi.advanceTimersByTimeAsync(15_000);

    const qc = await pending;
    expect(qc.status).toBe("warn");
    expect(qc.issues).toContainEqual(expect.stringMatching(new RegExp(`黑屏.*${reason}.*人工复看`)));
  });

  it("即使短片的时长偏差未超限，也不能把未读到时长视为通过", async () => {
    const { pending, scan } = await startScan("N/A", 2);
    scan.emit("close", 0);
    const qc = await pending;
    expect(qc.status).toBe("warn");
    expect(qc.issues).toContainEqual(expect.stringContaining("时长"));
  });

  it("扫描记录超长时，不能遗漏早期黑屏并报告通过", async () => {
    const { pending, scan } = await startScan();
    scan.stderr.emit("data", Buffer.from("black_start:0 black_end:6 black_duration:6\n"));
    scan.stderr.emit("data", Buffer.alloc(100_000, " "));
    scan.emit("close", 0);
    const qc = await pending;
    expect(qc.status).not.toBe("pass");
    expect(qc.issues).toContainEqual(expect.stringContaining("黑屏"));
  });
});

function saveBatchSession({ sessionId, workflowKind }: BatchExportCompletedInputDto["items"][number]) {
  const base = {
    sessionId, dramaTitle: sessionId, draftName: sessionId, createdAt: new Date().toISOString(),
    plannerUsed: "local_rules" as const, minDurationSec: 10, maxDurationSec: 20, outrosDir: null,
  };
  const validation = { passed: true, clipCount: 0, audioPassCount: 0, violations: [], warnings: [] };
  if (workflowKind === "series") {
    savePlanSession({
      ...base, episodesDir: dir, templatePngPath: null, clipCountTarget: 1, subtitleSource: "audio_only",
      overlay: null, anchors: [], rows: [],
      inspection: {
        episodesDir: dir, dramaTitle: sessionId, episodes: [], totalDurationSec: 10, dominantWidth: 1080,
        dominantHeight: 1920, dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
      },
      validation: {
        ...validation, minTotalSec: 0, maxTotalSec: 0, uniqueOpenings: 0, uniqueEndings: 0,
        maxOpeningReuse: 0, peakSecondCoverage: 0,
      },
    });
  } else {
    saveMashupSession({
      ...base, workflowKind, sourcesDir: dir, depthMode: "hook_swap", orientationMode: "auto_group",
      targetClipCount: 1, sources: [], splicePoints: [], outros: [], clips: [], orientationGroups: [],
      validation: {
        ...validation, uniqueCombos: 0, duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0,
        ctaStrippedCount: 0, avgOriginalityScore: 95,
      },
    });
  }
}

function exportResult(outputDir: string, qcSummary: NonNullable<ExportMp4ResultDto["qcSummary"]>): ExportMp4ResultDto {
  return {
    outputDir,
    qcSummary,
    exportedFiles: Array.from({ length: qcSummary.total }, (_, i) => ({
      clipNo: i + 1, filePath: path.join(outputDir, `${i + 1}.mp4`), durationSec: 10,
    })),
  };
}

describe("批量 MP4 交付", () => {
  it("旧回执中标为通过的扫描超时仍计入警告并出现在异常明细", async () => {
    const item = { sessionId: "reused", workflowKind: "series" } as const;
    saveBatchSession(item);
    const outputDir = path.join(dir, item.sessionId);
    const exportedFiles: ExportMp4ResultDto["exportedFiles"] = [{
      clipNo: 1, filePath: path.join(outputDir, "existing.mp4"), durationSec: 10, reused: true,
      qc: {
        status: "pass", actualDurationSec: 10, expectedDurationSec: 10, durationDeltaSec: 0,
        fileSizeBytes: 4096, hasVideo: true, hasAudio: true, blackFrameCount: 0, blackDurationSec: 0,
        longSilenceCount: 0, issues: ["轻量画面扫描超时已跳过"], checkedAt: "2026-12-27T10:00:00Z",
      },
    }];
    const qcSummary = summarizeExportQc(exportedFiles);
    expect(qcSummary).toEqual({ total: 1, passed: 0, warned: 1, failed: 0 });
    vi.mocked(exportSessionToMp4).mockResolvedValueOnce({ outputDir, exportedFiles, qcSummary });
    const result = await batchExportCompletedSessions({ target: "mp4", outputDir: dir, items: [item] });
    expect(batchExportToast(result).tone).toBe("info");
    expect(fs.readFileSync(result.summaryReportPath, "utf8")).toMatch(/existing\.mp4.*扫描超时/);
  });

  it("没有质检汇总时按逐条结果回退，总表可定位失败或未核验的文件", async () => {
    const item = { sessionId: "legacy", workflowKind: "series" } as const;
    saveBatchSession(item);
    const outputDir = path.join(dir, "legacy");
    const filePath = path.join(outputDir, "missing.mp4");
    const unchecked = path.join(outputDir, "unchecked.mp4");
    const qc = await auditExportedMp4({ filePath, expectedDurationSec: 10 });
    vi.mocked(exportSessionToMp4).mockResolvedValueOnce({
      outputDir,
      exportedFiles: [
        { clipNo: 1, filePath, durationSec: 10, qc },
        { clipNo: 2, filePath: unchecked, durationSec: 10 },
      ],
    });
    const result = await batchExportCompletedSessions({ target: "mp4", outputDir: dir, items: [item] });
    expect(result.results[0]).toMatchObject({
      ok: false, targetPath: outputDir, qcSummary: { total: 2, failed: 1, warned: 1, passed: 0 },
    });
    const md = fs.readFileSync(result.summaryReportPath, "utf8");
    expect(md).toMatch(/missing\.mp4.*文件缺失/);
    expect(md).toMatch(/unchecked\.mp4.*未核验/);
  });

  it.each(["series", "mashup"] as const)("通过、警告、失败各一部，%s 质检失败保留输出路径且不计入成功", async (workflowKind) => {
    const items: BatchExportCompletedInputDto["items"] = [
      { sessionId: "good", workflowKind: "series" },
      { sessionId: "warn", workflowKind: "mashup" },
      { sessionId: "bad", workflowKind },
    ];
    items.forEach(saveBatchSession);
    const good = exportResult(path.join(dir, "good"), { total: 1, passed: 1, warned: 0, failed: 0 });
    const warn = exportResult(path.join(dir, "warn"), { total: 2, passed: 0, warned: 2, failed: 0 });
    const bad = exportResult(path.join(dir, "bad"), { total: 3, passed: 1, warned: 1, failed: 1 });
    vi.mocked(exportSessionToMp4).mockResolvedValueOnce(good).mockResolvedValueOnce(bad);
    vi.mocked(exportMashupSessionToMp4).mockResolvedValueOnce(warn).mockResolvedValueOnce(bad);
    const progress = vi.fn();

    const result = await batchExportCompletedSessions({ target: "mp4", outputDir: dir, items }, progress);

    expect(result).toMatchObject({ totalCount: 3, successCount: 2, failedCount: 1 });
    expect(result.results).toMatchObject([
      { ok: true, qcSummary: good.qcSummary },
      { ok: true, qcSummary: warn.qcSummary },
      { ok: false, qcSummary: bad.qcSummary, targetPath: bad.outputDir, clipCount: 3 },
    ]);
    expect(result.results[2].error).toMatch(/质检未通过.*1 条失败.*1 条警告.*1 条通过/);
    const md = fs.readFileSync(result.summaryReportPath, "utf8");
    expect(md).toContain("成功 **2** · 失败 **1**");
    expect(md).toMatch(/《warn》.*2 条警告/);
    expect(md).toMatch(/《bad》.*❌ 失败/);
    expect(md).toContain(bad.outputDir);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      message: expect.stringMatching(/成功 2.*失败 1.*警告 3 条/),
    }));
    expect(batchExportToast(result)).toMatchObject({
      tone: "info", message: expect.stringMatching(/成功 2 部.*失败 1 部.*警告 3 条/),
    });
  });
});

describe("批量交付提示", () => {
  it.each([
    { successCount: 2, failedCount: 0, warned: 0, tone: "success" },
    { successCount: 1, failedCount: 1, warned: 0, tone: "info" },
    { successCount: 0, failedCount: 2, warned: 0, tone: "error" },
    { successCount: 2, failedCount: 0, warned: 3, tone: "info" },
    { successCount: 0, failedCount: 2, warned: 1, tone: "error" },
  ])("成功 $successCount 部，失败 $failedCount 部，警告 $warned 条显示 $tone", ({ successCount, failedCount, warned, tone }) => {
    const qcSummary = warned > 0
      ? { total: warned + 1, passed: successCount ? 1 : 0, failed: successCount ? 0 : 1, warned }
      : undefined;
    const results = Array.from({ length: 2 }, (_, i) => ({
      sessionId: String(i), dramaTitle: String(i), ok: i < successCount,
      qcSummary: i === 0 ? qcSummary : undefined,
    }));
    const toast = batchExportToast({ successCount, failedCount, totalCount: 2, results, outputRoot: dir, summaryReportPath: "" });
    expect(toast.tone).toBe(tone);
    expect(toast.message).toContain(`成功 ${successCount} 部`);
    expect(toast.message).toContain(`失败 ${failedCount} 部`);
    if (warned) expect(toast.message).toContain(`警告 ${warned} 条`);
    else expect(toast.message).not.toContain("警告");
    const html = renderToStaticMarkup(createElement(AppToastHost, { toasts: [{ id: "batch", ...toast }] }));
    expect(html).toContain(toast.message);
    if (tone === "success") expect(html).toContain("--ios-green-text");
    else expect(html).not.toContain("--ios-green-text");
    if (tone === "error") {
      expect(html).toContain("--ios-red-text");
      expect(html).toContain('role="alert"');
    }
  });
});
