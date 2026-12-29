import { DOMImplementation } from "@xmldom/xmldom";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG, getScenarioPreset, type CutPlanSessionDto, type DuanjuBridge,
} from "../../src/shared/duanju-ipc";
import { useMashupWorkflow } from "../../src/renderer/src/hooks/useMashupWorkflow";
import { useMuxiWorkflow } from "../../src/renderer/src/hooks/useMuxiWorkflow";
import { useSeriesPreview } from "../../src/renderer/src/hooks/useSeriesPreview";

let root: Root | undefined;
const noop = () => undefined;

// 仅挂载工作流，保留 React 的状态更新、effect 和清理时序。IPC 和浏览器存储全部隔离。
async function mountHook<T>(useWorkflow: () => T, bridge: Partial<DuanjuBridge> = {}) {
  const doc = new DOMImplementation().createDocument(null, "html", null);
  Object.assign(doc.documentElement, { dataset: {}, addEventListener: noop });
  Object.assign(doc, { addEventListener: noop });
  const muxi = {
    getEnvironment: async () => ({ ffmpegAvailable: true, ffprobeAvailable: true }),
    getSettings: async () => ({ draftsRoot: "", defaultOutrosDir: "" }),
    listRecentSessions: async () => [],
    onProgress: () => noop,
    ...bridge,
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { document: doc, muxi, HTMLIFrameElement: class {} });
  let current: T;
  function Probe() {
    current = useWorkflow();
    return null;
  }
  root = createRoot(doc.documentElement);
  const render = () => act(async () => root?.render(createElement(Probe)));
  await render();
  return { read: () => current, render };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: noop });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

it.each([
  [null, "dark"], ["unknown", "dark"], ["light", "light"], ["dark", "dark"], ["anime", "anime"],
])("启动时主题偏好 %s 解析为 %s", async (saved, theme) => {
  vi.stubGlobal("localStorage", { getItem: () => saved, setItem: noop });
  const { read } = await mountHook(useMuxiWorkflow);
  expect(read().theme).toBe(theme);
  expect(document.documentElement.dataset.resolvedTheme).toBe(theme);
});

it("存储读写被禁用时仍以暗色启动", async () => {
  const denied = () => { throw new Error("存储不可用"); };
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
  const { read } = await mountHook(useMuxiWorkflow);
  expect(read().theme).toBe("dark");
});

it("切片预设保留已填素材和分析模式，并把包装及预设带入排片任务", async () => {
  const enqueuePlanJob = vi.fn().mockResolvedValue({ jobId: "plan" });
  const { read } = await mountHook(useMuxiWorkflow, { enqueuePlanJob, saveSettings: vi.fn().mockResolvedValue({}) });
  expect(read().scenarioPresetId).toBeNull();
  expect(read().packagingConfig).toEqual(DEFAULT_SERIES_PACKAGING_CONFIG);
  act(() => {
    read().setEpisodesDir("原片");
    read().setCustomDramaTitle("测试剧");
    read().setTemplatePngPath("模板.png");
    read().setEnableTemplate(true);
    read().setOutrosDir("片尾");
    read().setEnableOutro(true);
    read().setAnalysisMode("local_offline");
  });
  act(() => read().applyScenarioPreset("kuaishou_matrix_remix"));
  const packaging = getScenarioPreset("kuaishou_matrix_remix").series.packaging;
  expect(read()).toMatchObject({
    scenarioPresetId: "kuaishou_matrix_remix", packagingConfig: packaging, clipCount: 20,
    minDurationMin: 2, maxDurationMin: 4, pacingStrategy: "front_70_30",
  });
  await act(() => read().handleGeneratePlan());
  expect(enqueuePlanJob).toHaveBeenCalledWith(expect.objectContaining({
    episodesDir: "原片", customDramaTitle: "测试剧", templatePngPath: "模板.png", outrosDir: "片尾",
    enableTemplate: true, enableOutro: true, analysisMode: "local_offline", clipCount: 20,
    minDurationSec: 120, maxDurationSec: 240, scenarioPresetId: "kuaishou_matrix_remix", packaging,
  }));
});

it("混剪切换预设联动秒数、深度、弹性上限和安全区，保留片尾、剧名和 AI 选择", async () => {
  const { read } = await mountHook(() => useMashupWorkflow({
    onError: noop, onStartBackgroundJob: noop, onRefreshRecents: async () => {},
  }));
  expect(read()).toMatchObject({ mashupPresetId: null, mashupSafeZonePlatform: "douyin" });
  act(() => {
    read().setSourcesDir("混剪素材");
    read().setCustomDramaTitle("测试剧");
    read().setEnableOutro(true);
    read().setOutrosDir("通用");
    read().setPortraitOutrosDir("竖屏");
    read().setLandscapeOutrosDir("横屏");
    read().setUseAiRanking(false);
    read().setAiQualityMode("fast_rules");
  });
  act(() => read().applyMashupScenarioPreset("kuaishou_matrix_remix"));
  expect(read().durationMode).toBe("staggered_ladder");
  act(() => read().applyMashupScenarioPreset("channels_story_long"));
  expect(read()).toMatchObject({
    mashupPresetId: "channels_story_long", mashupSafeZonePlatform: "channels",
    clipCount: 10, minDurationSec: 240, maxDurationSec: 360, durationMode: "strict_range",
    depthMode: "long_mine", softMaxOverrunSec: 30, sourcesDir: "混剪素材", customDramaTitle: "测试剧",
    enableOutro: true, outrosDir: "通用", portraitOutrosDir: "竖屏", landscapeOutrosDir: "横屏",
    useAiRanking: false, aiQualityMode: "fast_rules",
  });
});

const session: CutPlanSessionDto = {
  sessionId: "series", createdAt: "", dramaTitle: "短剧", draftName: "草稿", episodesDir: "原片",
  templatePngPath: null, outrosDir: null, clipCountTarget: 1, minDurationSec: 120, maxDurationSec: 240,
  plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors: [],
  inspection: {
    episodesDir: "原片", dramaTitle: "短剧", episodes: [], totalDurationSec: 200,
    dominantWidth: 1080, dominantHeight: 1920, dominantFps: 30, missingEpisodes: [],
    resolutionWarnings: [], outrosDir: null, outros: [],
  },
  rows: [{
    no: 1, title: "成片", startAbsSec: 0, endAbsSec: 150, bodyDurationSec: 150, totalDurationSec: 150,
    outroId: null, outroFileName: null, outroDurationSec: 0, startEpisodeNum: 1, startLocalSec: 0,
    endEpisodeNum: 1, endLocalSec: 150, openText: "开场", endText: "悬念", startAnchorId: "a", endAnchorId: "b",
    postSpeechGapSec: 0.4, startLeadSec: 0, audioCheckOk: true, audioNote: "",
  }],
  validation: {
    passed: true, clipCount: 1, minTotalSec: 150, maxTotalSec: 150, uniqueOpenings: 1, uniqueEndings: 1,
    maxOpeningReuse: 1, peakSecondCoverage: 1, audioPassCount: 1, violations: [], warnings: [],
  },
  scenarioPresetId: "douyin_ad_burst", packaging: getScenarioPreset("douyin_ad_burst").series.packaging,
};

it.each(["包装", "改字", "跳切"])("%s仅在保存成功后更新会话并使已有两种交付过期", async (edit) => {
  const { sessionId, scenarioPresetId } = session;
  const packaging = { ...DEFAULT_SERIES_PACKAGING_CONFIG, bgmVolumeDb: -10 };
  const updated = {
    ...session, packaging: edit === "包装" ? packaging : session.packaging,
    rows: [{ ...session.rows[0], ...(edit === "改字" && { openText: "变更" }), ...(edit === "跳切" && { endAnchorId: "c" }) }],
  };
  const save = vi.fn().mockResolvedValue(updated);
  const getClipTranscriptWindow = vi.fn().mockResolvedValue({ sessionId, clipNo: 1, anchors: [] });
  const { read } = await mountHook(useMuxiWorkflow, {
    loadSession: async () => session, getClipTranscriptWindow,
    listJobs: vi.fn().mockResolvedValue([{
      kind: "export_mp4", sessionId, jobId: "mp4", status: "completed",
      mp4Result: { outputDir: "导出", exportedFiles: [{}] },
    }]),
    refreshJianyingStatus: async () => ({ running: false, executablePath: null }),
    exportJianyingDraft: vi.fn().mockResolvedValue({ draftPath: "草稿", timelineCount: 1, verify: { ok: true } }),
    updateSeriesPackaging: edit === "包装" ? save : undefined,
    updateAnchorText: edit === "改字" ? save : undefined,
    jumpClipToAnchor: edit === "跳切" ? save : undefined,
  });
  await act(async () => { await read().handleLoadRecent(sessionId); });
  expect(read().scenarioPresetId).toBe(scenarioPresetId);
  expect(read().packagingConfig).toEqual(session.packaging);
  await act(() => read().handleExportJianying());
  await expect(read().loadClipTranscriptWindow(1)).resolves.toMatchObject({ clipNo: 1 });
  expect(getClipTranscriptWindow).toHaveBeenCalledWith({ sessionId, clipNo: 1 });
  expect(read().draftResult).toBeTruthy();
  expect(read().mp4Result).toBeTruthy();
  expect(read().staleTargets).toBe("");
  if (edit === "包装") {
    await act(() => read().handleUpdateSeriesPackaging(packaging));
    expect(save).toHaveBeenCalledWith({ sessionId, packaging, scenarioPresetId });
  } else if (edit === "改字") {
    await act(() => read().handleUpdateAnchorText("a", "变更"));
    expect(save).toHaveBeenCalledWith({ sessionId, anchorId: "a", text: "变更" });
  } else {
    await act(() => read().handleJumpClipToAnchor(1, "c", "end"));
    expect(save).toHaveBeenCalledWith({ sessionId, clipNo: 1, anchorId: "c", target: "end" });
  }
  expect(read().session).toEqual(updated);
  expect(read().packagingConfig).toEqual(updated.packaging);
  expect(read().staleTargets).toBe("剪映草稿、MP4");
  expect(read().draftResult).toBeNull();
  expect(read().mp4Result).toBeNull();
});

it("旧会话恢复默认包装和空预设，上一会话迟到的编辑不能覆盖当前会话", async () => {
  const legacy = { ...session, sessionId: "legacy", packaging: undefined, scenarioPresetId: undefined };
  let finish!: (result: CutPlanSessionDto) => void;
  const { read } = await mountHook(useMuxiWorkflow, {
    loadSession: async (id) => id === "legacy" ? legacy : session,
    updateSeriesPackaging: () => new Promise((resolve) => { finish = resolve; }),
    updateAnchorText: async () => { throw { message: "内部异常" }; },
  });
  await act(async () => { await read().handleLoadRecent("series"); });
  let request!: Promise<void>;
  act(() => { request = read().handleUpdateSeriesPackaging(DEFAULT_SERIES_PACKAGING_CONFIG); });
  await act(async () => { await read().handleLoadRecent("legacy"); });
  await act(async () => {
    finish({ ...session, packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, bgmVolumeDb: 6 } });
    await request;
  });
  expect(read().session).toEqual(legacy);
  expect(read().packagingConfig).toEqual(DEFAULT_SERIES_PACKAGING_CONFIG);
  expect(read().scenarioPresetId).toBeNull();
  await act(async () => {
    await expect(read().handleUpdateAnchorText("a", "台词")).rejects.toThrow("未知错误");
  });
  expect(read().staleTargets).toBe("");
});

const video = { label: "开头试看", videoDataUrl: "preview", width: 360, height: 640, durationSec: 5 };

it("监看台与音频、弹窗争用同一个播放器，迟到的内嵌响应不能抢回播放权", async () => {
  const pause = vi.fn();
  vi.stubGlobal("Audio", class { play = async () => {}; pause = pause; removeAttribute = noop; });
  let resolveFirst!: (result: typeof video) => void;
  const previewClipVideo = vi.fn().mockImplementationOnce(() =>
    new Promise((resolve) => { resolveFirst = resolve; })).mockResolvedValue(video);
  const { read } = await mountHook(() => useSeriesPreview("series"), {
    previewClipVideo, previewClipAudio: vi.fn().mockResolvedValue({ audioDataUrl: "audio" }),
  });
  const row = session.rows[0];
  await act(() => read().handleToggleAudio(row, "end"));
  let first!: Promise<void>;
  act(() => { first = read().handlePlayInlineVideo(1, "open"); });
  expect(pause).toHaveBeenCalledOnce();
  expect(read().loadingInlineVideo).toBe(true);
  expect(previewClipVideo).toHaveBeenCalledWith({ sessionId: "series", clipNo: 1, part: "open" });
  await act(() => read().handleOpenVideoPreview(row, "end"));
  await act(async () => { resolveFirst(video); await first; });
  expect(read().videoPreview).toEqual(video);
  expect(read().loadingInlineVideo).toBe(false);
  expect(read().inlineVideoPreview).toBeNull();
  await act(() => read().handlePlayInlineVideo(1, "end"));
  expect(read().videoPreview).toBeNull();
  expect(read().inlineVideoPreview).toEqual(video);
  act(() => read().clearInlineVideo());
  expect(read().inlineVideoPreview).toBeNull();
});

it("切换会话后清空监看台，切回同一会话或卸载也不接收旧请求", async () => {
  let id = "A";
  const warn = vi.fn();
  let reject!: (reason: Error) => void;
  const previewClipVideo = vi.fn().mockResolvedValueOnce(video)
    .mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  const { read, render } = await mountHook(() => useSeriesPreview(id, warn), { previewClipVideo });
  await act(() => read().handlePlayInlineVideo(1, "open"));
  id = "B";
  await render();
  expect(read().inlineVideoPreview).toBeNull();
  for (const unmount of [false, true]) {
    let task!: Promise<void>;
    act(() => { task = read().handlePlayInlineVideo(1, "end"); });
    if (unmount) {
      act(() => root?.unmount());
      root = undefined;
    } else {
      id = "A";
      await render();
      id = "B";
      await render();
      expect(read().loadingInlineVideo).toBe(false);
    }
    await act(async () => { reject(new Error("读取失败")); await task; });
    expect(warn).not.toHaveBeenCalled();
  }
});

it("首页、两套预设、监看台和台词快剪接入已有工作流，工具栏不显示内部名称", () => {
  const app = fs.readFileSync("src/renderer/src/App.tsx", "utf8");
  const review = fs.readFileSync("src/renderer/src/components/Step2Review.tsx", "utf8");
  expect(app).not.toMatch(/04 静音闸门|04 音频修正/);
  expect(app.includes("偏好设置与 AI 模型中心 (Ctrl+,)")).toBe(true);
  for (const binding of [
    "onStartWithPreset=", "wf.applyScenarioPreset(", "activePresetId={wf.scenarioPresetId}",
    "onApplyScenarioPreset={wf.applyScenarioPreset}", "packagingConfig={wf.packagingConfig}",
    "onUpdatePackaging={wf.handleUpdateSeriesPackaging}", "onLoadTranscriptWindow={wf.loadClipTranscriptWindow}",
    "onUpdateAnchorText={wf.handleUpdateAnchorText}", "onJumpClipToAnchor={wf.handleJumpClipToAnchor}",
    "activePresetId={mashup.mashupPresetId}", "onApplyScenarioPreset={mashup.applyMashupScenarioPreset}",
    "initialSafeZonePlatform={mashup.mashupSafeZonePlatform}",
  ]) expect(app.includes(binding), binding).toBe(true);
  expect((app + review).match(/useSeriesPreview\(/g)).toHaveLength(1);
  for (const name of ["inlineVideoPreview", "loadingInlineVideo", "handlePlayInlineVideo", "clearInlineVideo"]) {
    expect(review.includes(`preview.${name}`), name).toBe(true);
  }
});

it("v3.0.0 打包 E2E 保留暗色首屏、场景卡和分屏审片门禁，设置入口不泄漏内部名称", () => {
  const spec = fs.readFileSync("e2e/packaged-three-step.spec.ts", "utf8").replace(/^\s*\/\/.*$/gm, "");
  const startup = spec.split(".click()")[0];
  expect(startup.includes(`expect(page.locator('html[data-resolved-theme="dark"]')).toBeVisible()`)).toBe(true);
  expect(startup.includes('expect(homePresets.locator(".scenario-preset-card")).toHaveCount(4)')).toBe(true);
  for (const gate of [
    'page.locator(".studio-split-workspace")', "expect(workspace).toBeVisible()",
    'desk.getByRole("region", { name: "监看预览" })', "expect(stage).toBeVisible()",
    'name: "安全区参考平台"', "await platform.click()", 'toHaveAttribute("data-safezone", id)',
    'stage.locator(".studio-safezone-hud")).toHaveCount(id === "off" ? 0 : 1)',
    'name: "全局包装条" })).toContainText("全局包装")',
    'desk.getByRole("tab", { name: "台词快剪" }).click()', "expect(transcript).toBeVisible()",
    'getByTestId("magpie-provider-panel")).toBeVisible(',
  ]) expect(spec.includes(gate), gate).toBe(true);
  expect(/Magpie/i.test(fs.readFileSync("src/renderer/src/App.tsx", "utf8"))).toBe(false);
  expect(fs.readFileSync("src/renderer/src/components/ProviderRegistryPanel.tsx", "utf8")
    .includes('data-testid="magpie-provider-panel"')).toBe(true);
});

it("混剪智能抽帧每 17 帧只丢 1 帧，按原始时间轴从 0 补齐 30 fps", () => {
  const source = fs.readFileSync("src/main/duanju/mashup-renderer.ts", "utf8");
  expect(source.includes(`"select='gt(mod(n,17),0)'", "fps=30:start_time=0"`)).toBe(true);
  expect(source.includes("select='not(mod(n,17))'")).toBe(false);
});

it("升版脚本只处理真实文件，在隔离副本同步清单、锁文件和当前版本标识", () => {
  const script = "scripts/bump-version.mjs";
  const targets = Array.from(fs.readFileSync(script, "utf8").matchAll(/path\.join\(root, "([^"]+)"\)/g), (m) => m[1]);
  expect(targets.sort()).toEqual(["README.md", "package-lock.json", "package.json"]);
  for (const target of targets) expect(fs.existsSync(target), target).toBe(true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-version-"));
  try {
    fs.mkdirSync(path.join(dir, "scripts"));
    const copy = path.join(dir, script);
    fs.copyFileSync(script, copy);
    const pkg = path.join(dir, "package.json");
    const lock = path.join(dir, "package-lock.json");
    const readme = path.join(dir, "README.md");
    const current = { version: "1.2.3" };
    fs.writeFileSync(pkg, JSON.stringify(current));
    fs.writeFileSync(lock, JSON.stringify({ ...current, packages: { "": current, other: current } }));
    const history = "历史 v1.2.3，其他版本 v1.2.30 和 v0.3.0";
    fs.writeFileSync(readme, `# MUXI 短剧快剪 (v1.2.3)\n> 当前版本是 \`v1.2.3\`。${history}\nout/MUXI-Setup-1.2.3.exe`);
    execFileSync(process.execPath, [copy, "--minor"], { cwd: dir });
    expect(JSON.parse(fs.readFileSync(pkg, "utf8")).version).toBe("1.3.0");
    expect(JSON.parse(fs.readFileSync(lock, "utf8"))).toEqual({
      version: "1.3.0", packages: { "": { version: "1.3.0" }, other: current },
    });
    expect(fs.readFileSync(readme, "utf8")).toBe(
      `# MUXI 短剧快剪 (v1.3.0)\n> 当前版本是 \`v1.3.0\`。${history}\nout/MUXI-Setup-1.3.0.exe`,
    );
    fs.unlinkSync(readme);
    execFileSync(process.execPath, [copy, "1.3.1"], { cwd: dir });
    expect(JSON.parse(fs.readFileSync(pkg, "utf8")).version).toBe("1.3.1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
