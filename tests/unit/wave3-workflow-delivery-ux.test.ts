import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveEffectiveDurationBounds } from "../../src/main/duanju/mashup-planner";
import { Step3Deliver } from "../../src/renderer/src/components/Step3Deliver";
import {
  BatchDeliveryControls, batchSelectionIssue, completedPlanSessions, selectedPlanSessions,
} from "../../src/renderer/src/components/JobDock";
import { MashupStep3Deliver } from "../../src/renderer/src/components/MashupStep3Deliver";
import { MashupStep1Inputs } from "../../src/renderer/src/components/MashupStep1Inputs";
import { MashupReviewToolbar } from "../../src/renderer/src/components/MashupReviewToolbar";
import { buildReviewTriage, selectReviewItems } from "../../src/renderer/src/components/ReviewTriageBar";
import { sessionDelivery } from "../../src/renderer/src/hooks/session-delivery";
import { handleGenerateMashupPlan, resolveMashupDuration } from "../../src/renderer/src/hooks/useMashupWorkflow";
import { toSafeUiError } from "../../src/shared/ui-error";
import type {
  BackgroundJobDto, CutPlanSessionDto, ExportJianyingDraftResultDto, MashupPlanSessionDto,
} from "../../src/shared/duanju-ipc";

const noop = () => undefined;
const done = async () => undefined;
const common = {
  dramaTitle: "样片", draftName: "样片", createdAt: "", minDurationSec: 120, maxDurationSec: 240,
  plannerUsed: "local_rules" as const, outrosDir: null,
  validation: { passed: true, uniqueEndings: 1, violations: [], warnings: [], clipCount: 1, audioPassCount: 1 },
};
const series: CutPlanSessionDto = {
  ...common, sessionId: "series", episodesDir: "素材", templatePngPath: null, clipCountTarget: 1,
  subtitleSource: "audio_only", overlay: null, anchors: [],
  inspection: {
    episodesDir: "素材", dramaTitle: "样片", totalDurationSec: 300, dominantWidth: 720, dominantHeight: 1280,
    dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [], episodes: [],
  },
  rows: [{
    no: 1, title: "原片", startAbsSec: 0, endAbsSec: 120, bodyDurationSec: 120, totalDurationSec: 120,
    outroId: null, outroFileName: null, outroDurationSec: 0, startEpisodeNum: 1, startLocalSec: 0,
    endEpisodeNum: 1, endLocalSec: 120, openText: "开头", endText: "结尾", startAnchorId: null,
    endAnchorId: null, postSpeechGapSec: 1, startLeadSec: 0, audioCheckOk: true, audioNote: "",
  }],
  validation: { ...common.validation, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: 1,
    maxOpeningReuse: 1, peakSecondCoverage: 1 },
};
const mashup: MashupPlanSessionDto = {
  ...common, sessionId: "mashup", workflowKind: "mashup", depthMode: "deep_remix", orientationMode: "auto_group",
  splicePoints: [], orientationGroups: [{ orientation: "portrait", count: 2 }],
  sourcesDir: "片源", outros: [], targetClipCount: 1,
  sources: ["前贴", "正片"].map(id => ({
    id, fileName: `${id}.mp4`, filePath: `${id}.mp4`, fileSizeBytes: 2048000, durationSec: 180,
    width: 720, height: 1280, fps: 30, bitrateKbps: 2000, hasAudio: true, loudnessLufs: null, truePeakDb: null,
    isDuplicateOfId: null, activeCrop: null, effectiveOrientation: "portrait", qualityScore: 90, qualityTier: "high",
    hookEndSec: 3, hookConfidence: 1, hasDistinctHook: true, hookText: "开头", ctaTrimStartSec: 180,
    ctaDetected: false, ctaText: "", bodyStartSec: 3, bodyEndSec: 180, usableBodySec: 177, isLongCompilation: false,
  })),
  clips: [{
    no: 1, title: "混剪", audioCheckOk: true, totalDurationSec: 120, durationCompliant: true,
    orientation: "portrait", targetWidth: 720, targetHeight: 1280, hookSourceId: "前贴", bodySourceIds: ["正片"],
    hookDurationSec: 3, midSpliceCount: 0, hookText: "开头", endText: "结尾", audioNote: "历史记录",
    outroId: null, outroFileName: null, originality: { totalScore: 90, level: "high", breakdown: [], warnings: [] },
    dedupRecipe: { speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 1, eqSaturation: 1,
      filmGrainStrength: 0, addTransitionWhoosh: false, horizontalFlip: false, seed: 1 },
    segments: [
      { role: "hook", sourceId: "前贴", filePath: "前贴.mp4", fileName: "前贴.mp4", trimStartSec: 0, trimEndSec: 3,
        durationSec: 3, sourceWidth: 720, sourceHeight: 1280, gainDb: 0 },
      { role: "body", sourceId: "正片", filePath: "正片.mp4", fileName: "正片.mp4", trimStartSec: 3, trimEndSec: 120,
        durationSec: 117, sourceWidth: 720, sourceHeight: 1280, gainDb: 0 },
    ],
  }],
  validation: { ...common.validation, uniqueCombos: 1, avgOriginalityScore: 90, duplicateSourcesSkipped: 0,
    blackBarSourcesFixed: 0, ctaStrippedCount: 0 },
};

function deliveryPage(kind: "series" | "mashup", draftResult: ExportJianyingDraftResultDto | null, staleTargets = "") {
  const shared = {
    env: null, draftNameInput: "样片", draftsRootInput: "草稿", includeAuditBundle: false, draftResult,
    mp4Result: null, staleTargets, mp4QueuedNotice: null, setDraftNameInput: noop, setDraftsRootInput: noop,
    setIncludeAuditBundle: noop, onBackToStep2: noop, onCloseJianying: done, onLaunchJianying: done,
    onPickDraftsRoot: done, onExportJianying: done, onExportMp4: done, onOpenPath: done,
  };
  return renderToStaticMarkup(kind === "series"
    ? createElement(Step3Deliver, { ...shared, session: series, busyLabel: null, jianyingNotice: null,
        refreshingJianying: false, closingJianying: false, onRefreshJianyingStatus: done, onExportAllMp4: done })
    : createElement(MashupStep3Deliver, { ...shared, session: mashup, exporting: false, onRefreshJianying: done }));
}

const completed: BackgroundJobDto = {
  jobId: "before", kind: "export_mp4", status: "completed", sessionId: "series",
  dramaTitle: "样片", episodesDir: "素材", stage: "mp4", percent: 100, message: "完成",
  createdAt: "2026-12-27T10:00:00Z", elapsedMs: 600,
  mp4Result: { outputDir: "原成片", exportedFiles: [] },
};

describe("任务坞批量交付", () => {
  const jobs = Array.from({ length: 51 }, (_, index): BackgroundJobDto => ({
    ...completed, kind: index % 2 ? "mashup_plan" : "generate_plan", jobId: `job-${index}`,
    sessionId: `s-${index}`, mp4Result: undefined, episodesDir: `目录-${index}`,
  }));
  const plans = completedPlanSessions([...jobs, jobs[0], completed]);
  const render = (selectedIds: string[] | null) => renderToStaticMarkup(createElement(BatchDeliveryControls, {
    jobs: [...jobs, jobs[0], completed], selectedIds, onSelectionChange: noop,
    batchExporting: false, onBatchExportCompleted: done,
  }));

  it("同名剧按会话去重，默认前 50 部，在提交前说明上限并禁用第 51 部", () => {
    const html = render(null);
    expect(html).toContain("已选 50 / 51 部");
    expect(html).toContain("单批上限 50 部");
    expect(html).toContain("全选前 50 项");
    expect(html).toContain("清空");
    expect(html).toContain("目录-50");
    const inputs = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(51);
    expect(inputs.filter(input => input.includes("checked="))).toHaveLength(50);
    expect(inputs[50]).toContain("disabled=");
    expect(batchSelectionIssue(plans)).toContain("单批上限 50 部");
    expect(batchSelectionIssue(plans.slice(0, 50))).toBeUndefined();
  });

  it("取消勾选释放名额，只提交仍在清单中的所选会话，清空后两种交付都禁用", () => {
    const ids = ["s-1", "s-50", "已移除"];
    expect(selectedPlanSessions(plans, ids)).toEqual([
      { sessionId: "s-1", workflowKind: "mashup" },
      { sessionId: "s-50", workflowKind: "series" },
    ]);
    expect(render(ids)).toContain("已选 2 / 51 部");
    expect(render([])).toContain("已选 0 / 51 部");
    expect(render([]).match(/<button[^>]*disabled=[^>]*>/g)).toHaveLength(2);
    expect(batchSelectionIssue([])).toContain("请至少选择");
  });
});

it("需关注筛选和工具栏都包含历史未复检、未验证、失败、矛盾与时长违规记录", () => {
  const base = mashup.clips[0];
  const session: MashupPlanSessionDto = {
    ...mashup, clips: [
      { ...base, no: 1, audioCheckStatus: "pass" },
      { ...base, no: 2 },
      { ...base, no: 3, audioCheckStatus: "unverified" },
      { ...base, no: 4, audioCheckStatus: "failed", audioCheckOk: false },
      { ...base, no: 5, audioCheckStatus: "pass", audioCheckOk: false },
      { ...base, no: 6, audioCheckStatus: "pass", durationCompliant: false },
    ],
  };
  const { items } = buildReviewTriage(session);
  const visible = selectReviewItems(items, "attention", "");
  expect(visible.map(item => item.no).sort()).toEqual([2, 3, 4, 5, 6]);
  expect(selectReviewItems(items, "attention", "2").map(item => item.no)).toEqual([2]);
  const html = renderToStaticMarkup(createElement(MashupReviewToolbar, {
    session, batchBusy: false, batchProgress: null, expandedClipNos: [], lockedClipNos: [],
    unlockedCount: 6, visibleCount: visible.length, searchQuery: "", filterMode: "attention",
    hasBatchUpdate: true, onRunBatchPatch: done, onToggleExpandAll: noop, onToggleLockAll: noop,
    onSearchChange: noop, onFilterModeChange: noop,
  }));
  expect(html).toContain("需关注 (5)");
  expect(html).toContain("显示 5 / 6 条");
});

describe("混剪时长摘要和启动确认", () => {
  const inputs = {
    env: null, sourcesDir: "素材", setSourcesDir: noop, customDramaTitle: "样片", setCustomDramaTitle: noop,
    outrosDir: "", setOutrosDir: noop, portraitOutrosDir: "", setPortraitOutrosDir: noop,
    landscapeOutrosDir: "", setLandscapeOutrosDir: noop, enableOutro: false, setEnableOutro: noop,
    outroSelectionMode: "auto", setOutroSelectionMode: noop, depthMode: "deep_remix", setDepthMode: noop,
    orientationMode: "auto_group", setOrientationMode: noop, aiQualityMode: "fast_rules", setAiQualityMode: noop,
    splicePolicy: "smart_compatible", setSplicePolicy: noop, setDurationMode: noop, clipCount: 12, setClipCount: noop,
    minDurationSec: 120, setMinDurationSec: noop, maxDurationSec: 240, setMaxDurationSec: noop,
    setSoftMaxOverrunSec: noop, targetDurationSec: 180, setTargetDurationSec: noop,
    durationToleranceSec: 15, setDurationToleranceSec: noop, enableTransitionWhoosh: false,
    setEnableTransitionWhoosh: noop, useAiRanking: false, setUseAiRanking: noop, inspection: null,
    inspecting: false, batchFolders: [], selectedBatchPaths: [], setSelectedBatchPaths: noop, batchMessage: null,
    assetBank: [], selectedExtraHookIds: [], setSelectedExtraHookIds: noop, onRefreshAssetBank: done,
    onInspect: done, onPickSourcesDir: done, onPickBatchRootDir: done, onPickOutrosDir: done,
    onPickPortraitOutros: done, onPickLandscapeOutros: done, onGeneratePlan: done, onEnqueueBatchJobs: done,
    onAddAssetToBank: done, onDeleteAssetFromBank: done, onOpenSettings: noop,
  } satisfies Omit<React.ComponentProps<typeof MashupStep1Inputs>, "durationMode" | "softMaxOverrunSec">;

  it.each([
    ["strict_range", "02:00 – 04:00", "04:20"],
    ["target_exact", "02:45 – 03:15", "03:35"],
    ["staggered_ladder", "02:00 – 04:00", "04:20"],
  ] as const)("%s 同时在控制台与确认栏说明名义区间和有效上限", (durationMode, range, upper) => {
    for (const softMaxOverrunSec of [0, 20]) {
      const html = renderToStaticMarkup(createElement(MashupStep1Inputs, { ...inputs, durationMode, softMaxOverrunSec }));
      const summary = softMaxOverrunSec ? `句尾可顺延至 ${upper}` : `严禁顺延，最晚 ${range.slice(-5)}`;
      const [settings, confirm] = html.split('aria-label="混剪排片确认"');
      for (const section of [settings, confirm]) {
        expect(section).toContain(`名义区间 ${range}`);
        expect(section).toContain(summary);
      }
      expect(confirm).toContain("启动本地排片");
    }
  });

  it.each([[0, 240], [20, 260]])("flexible 顺延 %i 秒时采用 IPC 阶梯档的区间", (softMaxOverrunSec, latest) => {
    const bounds = resolveMashupDuration({ ...inputs, durationMode: "flexible", softMaxOverrunSec });
    expect(bounds).toMatchObject({ lower: 120, upper: 240, latest, request: { durationMode: "staggered_ladder" } });
  });

  it("精准时长的名义上下界都遵守最短时长，避免出现倒置范围", () => {
    const html = renderToStaticMarkup(createElement(MashupStep1Inputs, {
      ...inputs, durationMode: "target_exact", minDurationSec: 210, softMaxOverrunSec: 20,
    }));
    expect(html).toContain("名义区间 03:30 – 03:30");
    expect(html).toContain("句尾可顺延至 03:50");
  });

  it("界面与主进程按同一入队参数计算边界，包括小数取整、最短区间和精准档容差", () => {
    for (const durationMode of ["strict_range", "staggered_ladder", "target_exact"] as const) {
      for (const softMaxOverrunSec of [0, 20]) {
        for (const [minDurationSec, maxDurationSec, targetDurationSec, durationToleranceSec] of [
          [120, 240, 180, 15], [125.5, 130, 120, 5], [210, 240, 180, 10], [120, 240, 300, 8],
        ]) {
          const preview = resolveMashupDuration({
            durationMode, minDurationSec, maxDurationSec, targetDurationSec, durationToleranceSec, softMaxOverrunSec,
          });
          const actual = resolveEffectiveDurationBounds(preview.request);
          expect([preview.lower, preview.upper, preview.latest]).toEqual([
            actual.hardMinSec, actual.rawMaxSec, actual.softUpperSec,
          ]);
        }
      }
    }
  });
});

describe("单剧混剪启动", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    [false, "director_deep"],
    [true, "fast_rules"],
  ] as const)("请求 useAiRanking=%s 和 %s 时，进度与实际离线策略一致", async (useAiRanking, aiQualityMode) => {
    const enqueueMashupPlanJob = vi.fn().mockResolvedValue({ jobId: "local" });
    vi.stubGlobal("window", { muxi: { enqueueMashupPlanJob } });
    const onStartBackgroundJob = vi.fn();
    await handleGenerateMashupPlan({
      sourcesDir: "素材", customDramaTitle: "样片", useAiRanking, aiQualityMode,
    }, { onStartBackgroundJob, onError: noop });
    expect(enqueueMashupPlanJob).toHaveBeenCalledWith(expect.objectContaining({ aiQualityMode: "fast_rules" }));
    expect(onStartBackgroundJob).toHaveBeenCalledWith("local", "正在按本地离线规则编排混剪《样片》…");
  });

  it("入队被拒时提示业务错误，保留全部参数供原样重试并在成功后启动进度", async () => {
    const enqueueMashupPlanJob = vi.fn().mockRejectedValueOnce(new Error("网络超时")).mockResolvedValue({ jobId: "retry" });
    vi.stubGlobal("window", { muxi: { enqueueMashupPlanJob } });
    const callbacks = { onStartBackgroundJob: vi.fn(), onError: vi.fn() };
    const input = {
      sourcesDir: "素材", customDramaTitle: "样片", useAiRanking: true, aiQualityMode: "director_deep" as const,
      enableOutro: true, outrosDir: "片尾", clipCount: 8, extraHookAssetIds: ["前贴"],
      minDurationSec: 120, maxDurationSec: 240, softMaxOverrunSec: 20,
    };
    const initial = structuredClone(input);
    await handleGenerateMashupPlan(input, callbacks);
    expect(callbacks.onError).toHaveBeenLastCalledWith("网络超时");
    expect(callbacks.onStartBackgroundJob).not.toHaveBeenCalled();
    expect(input).toEqual(initial);
    await handleGenerateMashupPlan(input, callbacks);
    expect(enqueueMashupPlanJob).toHaveBeenLastCalledWith(initial);
    expect(callbacks.onError).toHaveBeenLastCalledWith(null);
    expect(callbacks.onStartBackgroundJob).toHaveBeenCalledWith("retry", expect.stringContaining("AI 导演"));
  });
});

describe("同名旧草稿", () => {
  const draft: ExportJianyingDraftResultDto = {
    draftName: "样片", draftPath: "新稿", draftsRoot: "草稿", backedUpEncryptedPath: "备份/明文旧稿",
    timelineCount: 1, totalMinutes: 2, jianyingRunning: false,
    verify: {
      ok: true, timelineCountOk: true, idsConsistent: true, rootEqualsMain: true, allPlaintext: true,
      videoCleanNoGaps: true, audioTracksZero: true, scaleRuleOnePointZero: true, overlayCoversBodyOnly: true,
      overlayEdgeAlphaZero: true, details: [],
    },
  };
  it.each(["series", "mashup"] as const)("%s 展示真实备份目录，复用或未备份时不作提示", (kind) => {
    const html = deliveryPage(kind, draft);
    expect(html).toContain("已备份同名旧草稿");
    expect(html).toContain("备份/明文旧稿");
    expect(html).not.toContain("旧加密草稿");
    const reused = deliveryPage(kind, { ...draft, reused: true });
    expect(reused).toContain("已复用");
    expect(reused).not.toContain("已备份同名旧草稿");
    expect(reused).not.toContain("备份/明文旧稿");
    expect(deliveryPage(kind, { ...draft, backedUpEncryptedPath: null })).not.toContain("已备份同名旧草稿");
  });
});

it.each(["目录不存在", "任务已取消", "网络超时"])("业务报错经安全转换后保留可读信息 %s", (message) => {
  expect(toSafeUiError(new Error(message)).safeMessage).toBe(message);
  expect(toSafeUiError(message).safeMessage).toBe(message);
});

describe("改片后的交付回执", () => {
  it.each(["series", "mashup"] as const)("%s 仅在有过期交付时提示重新导出", (kind) => {
    expect(deliveryPage(kind, null)).not.toContain("方案已修改，需重新导出");
    expect(deliveryPage(kind, null, "MP4")).toContain("方案已修改，需重新导出");
  });

  it.each(["export_mp4", "mashup_mp4"] as const)("%s 兼容四参调用，改片后隐藏旧结果", (kind) => {
    const job = { ...completed, kind };
    expect(sessionDelivery([job], kind, job.sessionId, null)).toEqual({ result: job.mp4Result, notice: null });
    expect(sessionDelivery([job], kind, job.sessionId, null, { stale: true }).result).toBeNull();
  });

  it("旧任务迟到或新任务被移除都不会复活旧结果，重新导出只认本次入队的任务", () => {
    const pending = { jobId: "after", outputDir: "新成片", count: 1 };
    const revision = { stale: true, currentJobIds: new Set([pending.jobId]) };
    const latest = { ...completed, jobId: pending.jobId, mp4Result: { outputDir: "新成片", exportedFiles: [] } };
    const delivery = (job: BackgroundJobDto) =>
      sessionDelivery([job, completed], "export_mp4", "series", pending, revision);
    expect(delivery(completed).result).toBeNull();
    expect(delivery({ ...latest, status: "running", mp4Result: undefined }).notice).toEqual(pending);
    expect(delivery(latest).result?.outputDir).toBe("新成片");
    expect(delivery({ ...latest, status: "failed", mp4Result: undefined }).result).toBeNull();
  });

  it("同一版导出多次，移除最新任务后仍可查看上一个同版结果", () => {
    const first = { ...completed, jobId: "first", mp4Result: { outputDir: "同版第一批", exportedFiles: [] } };
    const retry = { ...completed, jobId: "second", mp4Result: { outputDir: "同版第二批", exportedFiles: [] } };
    const revision = { stale: true, currentJobIds: new Set([first.jobId, retry.jobId]) };
    const report = (jobs: BackgroundJobDto[]) => sessionDelivery(jobs, "export_mp4", "series", null, revision);
    expect(report([retry, first, completed]).result?.outputDir).toBe("同版第二批");
    expect(report([first, completed]).result?.outputDir).toBe("同版第一批");
    expect(report([completed])).toMatchObject({ result: null, stale: true });
  });
});
