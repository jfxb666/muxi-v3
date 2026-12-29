import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BackgroundJobDto, CutPlanSessionDto, CutRowDto, EnvironmentStatusDto, MashupPlanSessionDto } from "../../src/shared/duanju-ipc";
import { buildDeliveryPreflight, summarizePreflightChecks } from "../../src/renderer/src/components/DeliveryPreflightPanel";

import { Mp4DeliveryReport } from "../../src/renderer/src/components/ExportQcSummaryList";
import { RunLogStages, safeRunText } from "../../src/renderer/src/components/RunLogDrawer";
import { describeJob, JobDock } from "../../src/renderer/src/components/JobDock";
import { MashupStep3Deliver } from "../../src/renderer/src/components/MashupStep3Deliver";
import { Step3Deliver } from "../../src/renderer/src/components/Step3Deliver";

const noop = () => {};
const done = async () => {};
const buttons = (html: string) => html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
const buttonWith = (html: string, text: string) => buttons(html).find((b) => b.includes(text)) ?? "";
function expectDescribed(html: string, button: string) {
  const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html).toContain(`id="${id}"`);
}

const env = {
  ffmpegAvailable: true, ffprobeAvailable: true, jianyingRunning: false,
  jianyingExePath: "editor.exe", hardwareEncoder: "libx264", detectedDraftsRoot: "drafts",
} as EnvironmentStatusDto;

function row(no: number, patch: Partial<CutRowDto> = {}): CutRowDto {
  return {
    no, title: `成片 ${no}`, startAbsSec: no * 150, endAbsSec: no * 150 + 120,
    bodyDurationSec: 120, totalDurationSec: 120, outroId: null, outroFileName: null, outroDurationSec: 0,
    startEpisodeNum: 1, startLocalSec: no * 150, endEpisodeNum: 1, endLocalSec: no * 150 + 120,
    openText: `开头${no}`, endText: `结尾${no}`, startAnchorId: null, endAnchorId: null,
    postSpeechGapSec: 1, startLeadSec: 0, audioCheckOk: true, audioNote: "",
    health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" },
    ...patch,
  };
}

function series(rows = [row(1), row(2), row(3)]): CutPlanSessionDto {
  return {
    rows, sessionId: "series", dramaTitle: "样片", draftName: "样片", createdAt: "",
    episodesDir: "episodes", templatePngPath: null, outrosDir: null, clipCountTarget: rows.length,
    minDurationSec: 100, maxDurationSec: 180, plannerUsed: "local_rules", subtitleSource: "audio_only",
    overlay: null, anchors: [],
    inspection: {
      episodesDir: "episodes", dramaTitle: "样片", totalDurationSec: 30000, dominantWidth: 1080,
      dominantHeight: 1920, dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
      episodes: [{ episodeNum: 1, fileName: "1.mp4", filePath: "episode.mp4", durationSec: 30000,
        absStartSec: 0, width: 1080, height: 1920, fps: 30, hasAudio: true }],
    },
    validation: {
      passed: true, uniqueEndings: rows.length, maxOpeningReuse: 1, violations: [], warnings: [],
      clipCount: rows.length, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: rows.length,
      peakSecondCoverage: 1, audioPassCount: rows.length,
    },
  };
}

function mashup(): MashupPlanSessionDto {
  return {
    workflowKind: "mashup", depthMode: "deep_remix", orientationMode: "auto_group", plannerUsed: "local_rules",
    outrosDir: null, splicePoints: [], orientationGroups: [{ orientation: "portrait", count: 2 }],
    sessionId: "mashup", dramaTitle: "样片", draftName: "样片", createdAt: "", sourcesDir: "inputs",
    sources: [{ id: "source", filePath: "源.mp4" }] as MashupPlanSessionDto["sources"], outros: [], enableOutro: false,
    minDurationSec: 120, maxDurationSec: 240, targetClipCount: 3, planWarnings: ["独立前贴不足"],
    clips: [1, 2].map((no) => ({
      no, title: `混剪 ${no}`, audioCheckOk: true, health: row(no).health, totalDurationSec: 120, durationCompliant: true,
      outroId: null, originality: { totalScore: 90 }, segments: [{ role: "body", filePath: "源.mp4" }],
    })) as MashupPlanSessionDto["clips"],
    validation: {
      passed: true, uniqueCombos: 2, uniqueEndings: 2, violations: [], warnings: [], avgOriginalityScore: 90,
      clipCount: 2, duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0, ctaStrippedCount: 0, audioPassCount: 2,
    },
  };
}

const ready = {
  session: series(), env, draftsRootInput: "drafts", draftNameInput: "样片", selectedClipNos: [1, 2, 3],
  includeAuditBundle: true,
};

describe("交付预检", () => {
  it("已有素材、环境和体检均通过时可写草稿，MP4 在提交时选择目录", () => {
    const { draft, selected } = buildDeliveryPreflight(ready);
    expect(summarizePreflightChecks(draft.checks)).toMatchObject({ canDeliver: true, warnings: 0 });
    expect(draft.disabledReason).toBeUndefined();
    expect(selected.disabledReason).toBeUndefined();
    expect(selected.checks).toContainEqual(expect.objectContaining({ label: "输出目录", detail: expect.stringContaining("选择") }));
  });

  it("整批重复结尾阻断草稿与整批 MP4，试导只拦截命中冲突的条目", () => {
    const session = series([row(1), row(2, { endText: "结尾1" }), row(3)]);
    const blocked = buildDeliveryPreflight({ ...ready, session, selectedClipNos: [2, 3] });
    for (const scope of [blocked.draft, blocked.all, blocked.selected]) {
      expect(scope.disabledReason).toContain("整批校验未通过");
      expect(scope.disabledReason).toContain("1、2");
    }
    expect(blocked.trialReason(1)).toContain("整批");
    expect(blocked.trialReason(3)).toBeUndefined();
    const trial = buildDeliveryPreflight({ ...ready, session, selectedClipNos: [3] });
    expect(trial.selected.disabledReason).toBeUndefined();
    expect(trial.selected.checks).toContainEqual(expect.objectContaining({ id: "plan", status: "warning" }));
  });

  it("环境未检、工具缺失和任务占用均有明确原因，已入队不产生成功回执", () => {
    expect(buildDeliveryPreflight({ ...ready, env: null }).selected.disabledReason).toContain("环境");
    const missing = buildDeliveryPreflight({ ...ready, env: { ...env, ffprobeAvailable: false } });
    expect(missing.trialReason(1)).toContain("FFprobe");
    const busy = buildDeliveryPreflight({ ...ready, busyReason: "正在复检，请稍候" });
    expect(busy.draft.disabledReason).toContain("复检");
    expect(busy.trialReason(3)).toContain("复检");
    const queued = buildDeliveryPreflight({ ...ready, mp4QueuedNotice: { outputDir: "out", count: 1 } });
    expect(queued.all.disabledReason).toContain("排队");
    expect(queued.receipts).toHaveLength(0);
    expect(queued.draft.disabledReason).toBeUndefined();
  });

  it("剪映运行、旧体检缺失只警告，草稿路径缺失不影响独立 MP4", () => {
    const warning = buildDeliveryPreflight({
      ...ready, session: series([row(1, { health: undefined })]), selectedClipNos: [1],
      env: { ...env, jianyingRunning: true },
    });
    expect(warning.draft.checks.filter((check) => check.status === "warning").map((check) => check.label))
      .toEqual(expect.arrayContaining(["成片体检", "剪映"]));
    expect(warning.draft.disabledReason).toBeUndefined();
    const noPath = buildDeliveryPreflight({ ...ready, draftsRootInput: "  " });
    expect(noPath.draft.disabledReason).toContain("草稿根目录");
    expect(noPath.selected.disabledReason).toBeUndefined();
    expect(buildDeliveryPreflight({ ...ready, selectedClipNos: [9] }).selected.disabledReason).toContain("重新选择");
  });

  it("原片页的预检、回执和操作共用范围，错误原因可见且试导不受其他勾选条目影响", () => {
    const session = series([row(1), row(2), row(3)]);
    session.validation = { ...session.validation, passed: false, violations: ["第 1/2 条锚点重复"] };
    const html = renderToStaticMarkup(createElement(Step3Deliver, {
      ...ready, session, draftResult: null,
      mp4Result: { outputDir: "成片目录", exportedFiles: [
        { filePath: "3.mp4", clipNo: 3, durationSec: 120, reused: true },
      ] },
      busyLabel: null, jianyingNotice: null, refreshingJianying: false, closingJianying: false,
      setDraftNameInput: noop, setDraftsRootInput: noop, setIncludeAuditBundle: noop, onBackToStep2: noop,
      onRefreshJianyingStatus: done, onCloseJianying: done, onLaunchJianying: done, onPickDraftsRoot: done,
      onExportJianying: done, onExportAllMp4: done, onExportMp4: done, onOpenPath: done,
    }));
    for (const target of ["jianying", "mp4", "audit_bundle"]) expect(html).toContain(`value="${target}"`);
    expect(html).toContain("整批校验阻断");
    expect(html).toContain("成功 1（其中复用 1）");
    for (const text of ["立即写入剪映草稿", "后台渲染已选", "渲染全部"]) {
      const button = buttonWith(html, text);
      expect(button).toContain('disabled=""');
      expect(button).toContain("整批校验未通过");
      expectDescribed(html, button);
    }
    const trials = buttons(html).filter((b) => b.includes("试导此条"));
    expect(trials).toHaveLength(3);
    expectDescribed(html, trials[0]);
    expect(trials[1]).toContain('disabled=""');
    expect(trials[2]).not.toContain('disabled=""');
  });

  it("空选和空批次不能交付，未知条号违规覆盖全部条目", () => {
    const empty = buildDeliveryPreflight({ ...ready, selectedClipNos: [] });
    expect(empty.selected.disabledReason).toContain("选择成片");
    expect(empty.all.disabledReason).toBeUndefined();
    expect(buildDeliveryPreflight({ ...ready, session: series([]), selectedClipNos: [] }).draft.disabledReason).toBeTruthy();
    const session = series();
    session.validation.violations = ["第 1 条超限", "无法定位的整批硬规则"];
    expect(buildDeliveryPreflight({ ...ready, session }).trialReason(3)).toContain("整批");
  });

  it("旧混剪没有时长标记时按已保存的下限和允许顺延时长检查", () => {
    const session = mashup();
    delete session.clips[0].durationCompliant;
    session.clips[0].totalDurationSec = 10;
    expect(buildDeliveryPreflight({ ...ready, session }).draft.disabledReason).toContain("时长");
    session.clips[0].totalDurationSec = 250;
    expect(buildDeliveryPreflight({ ...ready, session }).draft.disabledReason).toBeUndefined();
    session.durationMode = "target_exact";
    session.targetDurationSec = 150;
    session.durationToleranceSec = 10;
    expect(buildDeliveryPreflight({ ...ready, session }).draft.disabledReason).toContain("时长");
  });

  it("混剪时长红线覆盖整批，缺少已引用的片尾只拦截涉及的成片，片尾未启用可交付", () => {
    const session = mashup();
    const ok = buildDeliveryPreflight({ ...ready, session, selectedClipNos: [1] });
    expect(ok.selected.disabledReason).toBeUndefined();
    expect(ok.draft.checks).toContainEqual(expect.objectContaining({ label: "片尾", status: "pass" }));
    session.clips[1].outroId = "missing";
    const missing = buildDeliveryPreflight({ ...ready, session, selectedClipNos: [1] });
    expect(missing.draft.disabledReason).toContain("片尾");
    expect(missing.trialReason(2)).toContain("片尾");
    expect(missing.selected.disabledReason).toBeUndefined();
    session.clips[1].durationCompliant = false;
    expect(buildDeliveryPreflight({ ...ready, session, selectedClipNos: [1] }).selected.disabledReason).toContain("时长");
  });

  it("混剪页保留规划器的短缺诊断，整批唯一性冲突禁用所有试导并解释原因", () => {
    const session = mashup();
    session.validation.uniqueEndings = 1;
    const html = renderToStaticMarkup(createElement(MashupStep3Deliver, {
      ...ready, session, draftResult: null, mp4Result: null, mp4QueuedNotice: null, exporting: false,
      setDraftNameInput: noop, setDraftsRootInput: noop, setIncludeAuditBundle: noop, onBackToStep2: noop,
      onRefreshJianying: done, onCloseJianying: done, onLaunchJianying: done, onPickDraftsRoot: done,
      onExportJianying: done, onExportMp4: done, onOpenPath: done,
    }));
    expect(html).toContain("独立前贴不足");
    expect(html).toContain("唯一结尾仅 1/2");
    expect(html).toContain("交付前检查单");
    for (const text of ["立即写入剪映混剪草稿", "后台渲染已选", "试导此条"]) {
      const button = buttonWith(html, text);
      expect(button).toContain('disabled=""');
      expectDescribed(html, button);
    }
  });
});

describe("后台任务", () => {
  const base: BackgroundJobDto = {
    jobId: "job", sessionId: "series", dramaTitle: "样片", episodesDir: "inputs", stage: "mp4",
    kind: "export_mp4", percent: 25, message: "编码中", status: "running", elapsedMs: 300, createdAt: "",
    canRetry: true,
  };

  it("运行和排队任务可取消，完成后只能查看或移除，保留的 canRetry 不会启用重试", () => {
    expect(describeJob(base)).toMatchObject({ label: "处理中", canRetry: false, canCancel: true });
    expect(describeJob({ ...base, status: "queued", queuePosition: 3 }))
      .toMatchObject({ label: "排队", detail: "排队中（第 3 位）", canRetry: false, canCancel: true });
    expect(describeJob({ ...base, status: "completed" }))
      .toMatchObject({ label: "已完成", canRetry: false, canCancel: false });
    const html = renderToStaticMarkup(createElement(JobDock, {
      jobs: [base, { ...base, jobId: "2", status: "failed" }, { ...base, jobId: "3", status: "queued" }],
      hiddenWhileHudOpen: false, batchExporting: false, batchExportResult: null, onOpenSession: noop,
      onOpenLog: noop, onCancelJob: noop, onRetryJob: done, onDismissJob: noop, onBatchExportCompleted: done, onOpenPath: done,
    }));
    for (const label of ["处理中 1", "排队 1", "失败 1"]) expect(html).toContain(label);
  });

  it("失败和中断任务仅在有恢复能力时可重试，不暴露路径、凭据或堆栈", () => {
    const failed = { ...base, status: "failed" as const, error: "渲染中断 password=占位值 C:\\media\\internal.mp4\n    at fn()" };
    const view = describeJob(failed);
    expect(view).toMatchObject({ label: "失败", canCancel: false, canRetry: true });
    expect(view.detail).toContain("渲染中断");
    expect(view.detail).not.toMatch(/占位值|internal|at fn/);
    expect(describeJob({ ...failed, canRetry: false }).retryDisabledReason).toContain("重新");
    expect(describeJob({ ...failed, status: "interrupted" }).canRetry).toBe(true);
    expect(describeJob(failed, "other").canRetry).toBe(false);
    expect(describeJob({ ...failed, status: "cancelled" }).canRetry).toBe(false);
  });
});

describe("运行日志", () => {
  it("失败阶段展示已有诊断标识且详情默认收起，旧记录不产生虚构 ID", () => {
    const html = renderToStaticMarkup(createElement(RunLogStages, { stages: [
      { stage: "export", status: "failed", elapsedMs: 200, summary: "写入失败 password=占位值",
        metrics: { errorCode: "output_path_conflict", diagnosticId: "diag-test" } },
      { stage: "probe", status: "done", elapsedMs: 100, summary: "已探测" },
    ] }));
    expect(html).toContain("失败");
    expect(html).toContain("output_path_conflict");
    expect(html.match(/诊断 ID/g)).toHaveLength(1);
    expect(html).toContain("diag-test");
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]* open|占位值/);
    expect(safeRunText("故障\n    at fn()\n访问 https://example.invalid/hidden")).not.toMatch(/hidden|at fn/);
  });
});

describe("交付回执", () => {
  it("质检失败项可跳回对应条目，未检和复用单独计数，旧汇总不能掩盖逐条失败", () => {
    const html = renderToStaticMarkup(createElement(Mp4DeliveryReport, {
      workflow: "series", onOpenPath: done, onLocateClip: noop,
      result: {
        outputDir: "成片", qcSummary: { total: 2, passed: 2, warned: 0, failed: 0 },
        exportedFiles: [
          { clipNo: 1, filePath: "旧稿.mp4", durationSec: 120, reused: true },
          { clipNo: 2, filePath: "异常.mp4", durationSec: 120, qc: {
            status: "fail", hasAudio: false, hasVideo: true, fileSizeBytes: 20000, actualDurationSec: 120,
            expectedDurationSec: 120, durationDeltaSec: 0, blackFrameCount: 0, blackDurationSec: 0,
            longSilenceCount: 0, issues: ["缺少音频"], checkedAt: "",
          } },
        ],
      },
    }));
    expect(html).toContain("异常 1");
    expect(html).toContain("未质检 1");
    expect(html).toContain("复用 1");
    expect(html).not.toContain("全通过");
    expect(buttonWith(html, "定位第 2 条")).toBeTruthy();
    expect(buttonWith(html, "定位第 1 条")).toBeFalsy();
  });
});
