import { createElement, type ComponentProps } from "react";
import type { EnvironmentStatusDto } from "../../src/shared/duanju-ipc";
import { Step1Inputs } from "../../src/renderer/src/components/Step1Inputs";
import { HomeLaunchpad } from "../../src/renderer/src/components/HomeLaunchpad";
import { MashupStep1Inputs } from "../../src/renderer/src/components/MashupStep1Inputs";
import { useMuxiWorkflow } from "../../src/renderer/src/hooks/useMuxiWorkflow";
import { projectSeriesSnapshot, selectCurrentInspection } from "../../src/renderer/src/hooks/useUnifiedProjectState";
import { deriveStepFromStage } from "../../src/shared/workflow-state";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildStep1Issues } from "../../src/renderer/src/components/GateBlockerBanner";
import {
  readStep1Mode, resolveStep1Visibility, saveStep1Mode, Step1AdvancedSettings, WorkflowShell,
} from "../../src/renderer/src/components/WorkflowShell";

describe("Step 1 生产模式", () => {
  it("默认收起高级设置，专业模式展开，切回快速时保留已填写的高级输入", () => {
    expect(resolveStep1Visibility().advancedOpen).toBe(false);
    const input = createElement("input", { defaultValue: "保留手动剧名" });
    for (const mode of ["quick", "pro", "quick"] as const) {
      const html = renderToStaticMarkup(createElement(Step1AdvancedSettings, { mode }, input));
      expect(html).toContain("高级设置");
      expect(html).toContain('value="保留手动剧名"');
      expect(html.includes('open=""')).toBe(mode === "pro");
    }
  });
});

it("共用模式偏好，损坏的值或存储读写异常也能使用快速模式", () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  try {
    expect(readStep1Mode()).toBe("quick");
    saveStep1Mode("pro");
    expect(saved.get("muxi.ui.step1.mode")).toBe("pro");
    expect(readStep1Mode()).toBe("pro");
    saved.set("muxi.ui.step1.mode", "unknown");
    expect(readStep1Mode()).toBe("quick");
    const denied = () => { throw new Error("storage unavailable"); };
    vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
    expect(readStep1Mode()).toBe("quick");
    expect(() => saveStep1Mode("pro")).not.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});

const engine = { ffmpegAvailable: true, ffprobeAvailable: true, ocrAvailable: true, whisperAvailable: true };
const ready = { sourceDir: "D:/剧目", env: engine, workflow: "series" } as const;

describe("Step 1 门禁", () => {
  it.each([
    [{ sourceDir: "  " }, "原片"],
    [{ workflow: "mashup" as const, sourceDir: "" }, "同剧素材"],
    [{ enableTemplate: true, templatePngPath: "  " }, "模板"],
    [{ enableOutro: true, outroPaths: ["", " "] }, "片尾"],
    [{ env: { ...engine, ffmpegAvailable: false } }, "FFmpeg"],
    [{ env: { ...engine, ffprobeAvailable: false } }, "FFprobe"],
    [{ env: { ...engine, ocrAvailable: false, whisperAvailable: false } }, "OCR"],
    [{ env: null }, "环境"],
  ] as const)("缺少 %s 时说明阻断原因", (patch, reason) => {
    expect(buildStep1Issues({ ...ready, ...patch })).toContainEqual(expect.objectContaining({
      severity: "blocker", reason: expect.stringContaining(reason),
    }));
  });
  it("只要求已开启的可选素材，混剪接受独立横竖屏片尾", () => {
    expect(buildStep1Issues(ready)).toEqual([]);
    expect(buildStep1Issues({
      ...ready, enableTemplate: true, templatePngPath: "D:/剧名.png", enableOutro: true, outroPaths: ["D:/尾"],
    })).toEqual([]);
    expect(buildStep1Issues({
      ...ready, workflow: "mashup", enableOutro: true, outroPaths: ["", "", "D:/横屏"],
    })).toEqual([]);
  });
  it("OCR 和 Whisper 可互为兜底，原片视觉直看可跳过字幕识别", () => {
    for (const env of [{ ...engine, whisperAvailable: false }, { ...engine, ocrAvailable: false }]) {
      expect(buildStep1Issues({ ...ready, env }).some((issue) => issue.severity === "blocker")).toBe(false);
    }
    expect(buildStep1Issues({
      ...ready, skipSubtitles: true, env: { ...engine, ocrAvailable: false, whisperAvailable: false },
    })).toEqual([]);
  });
});

const env: EnvironmentStatusDto = {
  ...engine, appVersion: "test", ffmpegPath: "", ffprobePath: "", detectedDraftsRoot: "",
  jianyingRunning: false, jianyingExePath: null, aiConfigured: false, aiVendorLabel: "", aiModel: "",
  aiCapability: "text_chat", aiVisionVerified: null,
};
const noop = () => undefined;

function SeriesForm(overrides: Partial<ComponentProps<typeof Step1Inputs>>) {
  const wf = useMuxiWorkflow();
  return createElement(Step1Inputs, {
    ...wf, env, episodesDir: ready.sourceDir, customDramaTitle: "保留剧名", clipCount: 9,
    onInspect: wf.triggerInspect, onPreviewOverlay: wf.triggerOverlayPreview, onClearOverlay: wf.clearOverlay,
    onPickEpisodesDir: wf.handlePickEpisodesDir, onPickTemplatePng: wf.handlePickTemplatePng,
    onPickOutrosDir: wf.handlePickOutrosDir, onCreateDemo: wf.handleCreateDemo,
    onGeneratePlan: wf.handleGeneratePlan, onOpenSettings: noop, ...overrides,
  });
}

function expectGenerationBlocked(html: string, action: string, reason: string) {
  const button = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)?.find((node) => node.includes(action));
  expect(button).toContain('disabled=""');
  expect(button).toContain(`title="${reason}"`);
  const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html.split(`id="${id}"`)[1]?.split("<")[0]).toContain(`>${reason}`);
}

describe("原片输入与生成", () => {
  it("快速模式只露出素材、条数和档位，专业模式保留同一份输入", () => {
    for (const mode of ["quick", "pro", "quick"]) {
      vi.stubGlobal("localStorage", { getItem: () => mode });
      try {
        const html = renderToStaticMarkup(createElement(SeriesForm, { templatePngPath: "保留模板.png" }));
        const [core, advanced] = html.split("<details");
        expect(core).toContain('aria-label="生产模式"');
        for (const field of ["短剧分集原片文件夹", "自定义生成条数", "单条时长快捷档位"]) expect(core).toContain(field);
        expect(core).toContain('value="9"');
        expect(advanced.split(">")[0].includes('open=""')).toBe(mode === "pro");
        for (const field of ["保留剧名", "保留模板.png", "最短时长（分钟）", "排片分布策略", "分析模式", "批量排片"]) {
          expect(core).not.toContain(field);
          expect(advanced).toContain(field);
        }
        expect(html.split("</details>").at(-1)).toContain("一键智能排片");
        expect(html).not.toContain('role="alert"');
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });
  it("折叠区内缺模板或有前台任务时，按钮关联到可见的修复提示", () => {
    const template = renderToStaticMarkup(createElement(SeriesForm, { enableTemplate: true }));
    expectGenerationBlocked(template, "一键智能排片", "已开启模板叠加，请选择 PNG 模板或关闭叠加");
    expect(template.split("</details>").at(-1)).toContain("设置模板");
    const busy = renderToStaticMarkup(createElement(SeriesForm, { busyLabel: "正在生成演示素材" }));
    expectGenerationBlocked(busy, "一键智能排片", "正在生成演示素材");
  });
});

function MashupForm(overrides: Partial<ComponentProps<typeof MashupStep1Inputs>>) {
  const asyncNoop = async () => undefined;
  return createElement(MashupStep1Inputs, {
    env, sourcesDir: ready.sourceDir, setSourcesDir: noop, customDramaTitle: "混剪剧名", setCustomDramaTitle: noop,
    outrosDir: "", setOutrosDir: noop, portraitOutrosDir: "", setPortraitOutrosDir: noop,
    landscapeOutrosDir: "", setLandscapeOutrosDir: noop, enableOutro: false, setEnableOutro: noop,
    outroSelectionMode: "auto", setOutroSelectionMode: noop, depthMode: "deep_remix", setDepthMode: noop,
    orientationMode: "auto_group", setOrientationMode: noop, aiQualityMode: "fast_rules", setAiQualityMode: noop,
    splicePolicy: "smart_compatible", setSplicePolicy: noop, durationMode: "strict_range", setDurationMode: noop,
    clipCount: 12, setClipCount: noop, minDurationSec: 120, setMinDurationSec: noop, maxDurationSec: 240,
    setMaxDurationSec: noop, softMaxOverrunSec: 20, setSoftMaxOverrunSec: noop, targetDurationSec: 180,
    setTargetDurationSec: noop, durationToleranceSec: 15, setDurationToleranceSec: noop,
    enableTransitionWhoosh: false, setEnableTransitionWhoosh: noop, useAiRanking: false, setUseAiRanking: noop,
    inspection: null, inspecting: false, batchFolders: [], selectedBatchPaths: [], setSelectedBatchPaths: noop,
    batchMessage: null, assetBank: [], selectedExtraHookIds: [], setSelectedExtraHookIds: noop,
    onRefreshAssetBank: asyncNoop, onInspect: asyncNoop, onPickSourcesDir: asyncNoop, onPickBatchRootDir: asyncNoop,
    onPickOutrosDir: asyncNoop, onPickPortraitOutros: asyncNoop, onPickLandscapeOutros: asyncNoop,
    onGeneratePlan: asyncNoop, onEnqueueBatchJobs: asyncNoop, onAddAssetToBank: asyncNoop,
    onDeleteAssetFromBank: asyncNoop, onOpenSettings: noop, ...overrides,
  });
}

describe("混剪输入与生成", () => {
  it("快速模式保留来源、片尾、目标条数、画幅与时长档位，收起包装与精确控制", () => {
    const html = renderToStaticMarkup(createElement(MashupForm, { durationMode: "target_exact", targetDurationSec: 222 }));
    const [core, advanced] = html.split("<details");
    for (const item of ["快速模式", "素材目录", "使用片尾", "目标混剪条数", "画幅策略", "推荐全能"]) {
      expect(core.includes(item), item).toBe(true);
    }
    expect(advanced.split(">")[0]).not.toContain('open=""');
    for (const item of ["混剪剧名", "时长控制模式", 'value="222"', "满血 AI 导演", "中段换源策略", "前贴/片尾库"]) {
      expect(core.includes(item), item).toBe(false);
      expect(advanced).toContain(item);
    }
    expect(html.split("</details>").at(-1)).toContain("启动");
  });

  it("混剪目录为空时禁用按钮，关联补充素材的说明", () => {
    const html = renderToStaticMarkup(createElement(MashupForm, { sourcesDir: "" }));
    expectGenerationBlocked(html, "启动", "请先选择同剧素材目录");
  });
});

describe("原片只读投影与兼容 API", () => {
  it("保留原有导航、表单、重排与任务接口，额外提供独立阶段", () => {
    function Probe() {
      const wf = useMuxiWorkflow();
      expect(wf).toMatchObject({
        activeView: "home", step: 1, stage: "idle", session: null, episodesDir: "", inspection: null,
        errorBanner: null, jobs: [], settings: null, foregroundJobId: null,
      });
      for (const action of [
        wf.setActiveView, wf.setStep, wf.triggerInspect, wf.handleGeneratePlan, wf.handleRerunSeriesAi,
        wf.handleLoadRecent, wf.setErrorBanner, wf.handleExportMp4, wf.handleExportJianying, wf.handleRetryJob,
        wf.handleOpenRunLog, wf.handleCancelJob, wf.handleDismissJob,
      ]) expect(action).toBeTypeOf("function");
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
  });

  it("探测和排片投影到第一步，审片和交付各自有独立步骤", () => {
    const projection = projectSeriesSnapshot({ session: null, episodesDir: ready.sourceDir, inspecting: true });
    expect(projection.run.stage).toBe("inspecting");
    expect(projection.step).toBe(1);
    expect(deriveStepFromStage("planning")).toBe(1);
    expect(deriveStepFromStage("review")).toBe(2);
    expect(deriveStepFromStage("exporting")).toBe(3);
    expect(deriveStepFromStage("delivered")).toBe(3);
  });
});

describe("工作流壳层", () => {
  const base = {
    step: 1 as const, inspected: false, hasSession: false, onStepChange: noop, onHome: noop, onClearError: noop,
    tasks: createElement("aside", null, "任务与日志"),
  };
  it("首页保留任务和可关闭的全局错误，隐藏项目导航", () => {
    const html = renderToStaticMarkup(createElement(WorkflowShell, {
      ...base, activeView: "home", errorBanner: "素材读取失败",
    }, "首页双入口"));
    for (const item of ["首页双入口", "任务与日志", "素材读取失败", "关闭错误提示"]) expect(html).toContain(item);
    expect(html).not.toContain("工作流步骤");
    expect(html.indexOf("</main>")).toBeLessThan(html.indexOf("任务与日志"));
  });

  it.each(["series", "mashup"] as const)("%s 无方案时只开放第一步，返回首页入口可用", (activeView) => {
    const html = renderToStaticMarkup(createElement(WorkflowShell, { ...base, activeView }, "输入区"));
    expect(html).toContain(activeView === "series" ? "短剧切片" : "多源混剪");
    expect(html).toContain("新建项目");
    expect(html).toContain("首页");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain("生成方案后可审片");
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("输入区");
  });

  it("已有方案时尊重用户所选步骤，允许从交付返回审片", () => {
    const html = renderToStaticMarkup(createElement(WorkflowShell, {
      ...base, activeView: "series", step: 3, inspected: true, hasSession: true, projectName: "保留项目",
    }));
    expect(html).toContain("保留项目");
    expect(html).not.toContain('disabled=""');
    expect(html.match(/已完成/g)).toHaveLength(2);
    expect(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)?.find((button) => button.includes("导出")))
      .toContain('aria-current="step"');
  });
});

it("首页入口说明可继续的项目和步骤，缺 FFprobe 时不报本地引擎就绪", () => {
  const html = renderToStaticMarkup(createElement(HomeLaunchpad, {
    env: { ...env, ffprobeAvailable: false }, recentSessions: [], jobs: [],
    seriesResume: { title: "手动锁定的原片", step: 2 }, mashupResume: { title: "待导出的混剪", step: 3 },
    onEnterSeries: noop, onEnterMashup: noop, onOpenSettings: noop, onOpenRecent: noop, onOpenEnvSetup: noop,
  }));
  expect(html.includes("继续审片 · 手动锁定的原片")).toBe(true);
  expect(html.includes("继续交付 · 待导出的混剪")).toBe(true);
  expect(html).toContain("待配置");
});

it("原片和混剪更换目录时立即隐藏旧检查结果，兼容 Windows 大小写与斜杠", () => {
  const series = { episodesDir: "D:/Cuts/One" };
  const mashup = { sourcesDir: "D:/Sources" };
  expect(selectCurrentInspection(" d:\\cuts\\ONE\\ ", series)).toBe(series);
  expect(selectCurrentInspection("D:/Cuts/Two", series)).toBeNull();
  expect(selectCurrentInspection("D:/SOURCES/", mashup)).toBe(mashup);
  expect(selectCurrentInspection("", mashup)).toBeNull();
});
