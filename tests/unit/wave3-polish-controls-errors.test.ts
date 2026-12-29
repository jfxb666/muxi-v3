import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CutPlanSessionDto, CutRowDto, DuanjuBridge, MashupClipDto, MashupPlanSessionDto,
} from "../../src/shared/duanju-ipc";
import { EnvSetupModal } from "../../src/renderer/src/components/EnvSetupModal";
import { MashupClipEditor } from "../../src/renderer/src/components/MashupClipEditor";
import { MashupSourceForensicsPanel } from "../../src/renderer/src/components/MashupSourceForensicsPanel";
import { SettingsSheet } from "../../src/renderer/src/components/Modals";
import { ProviderRegistryPanel } from "../../src/renderer/src/components/ProviderRegistryPanel";
import { PublishKitCard } from "../../src/renderer/src/components/PublishKitCard";
import { SeriesClipBoundaries } from "../../src/renderer/src/components/SeriesClipBoundaries";
import { SeriesClipHeader } from "../../src/renderer/src/components/SeriesClipHeader";
import { UpdateCenterModal } from "../../src/renderer/src/components/UpdateCenterModal";
import { WaveformTrimBar } from "../../src/renderer/src/components/WaveformTrimBar";
import { useMashupClipEditor } from "../../src/renderer/src/hooks/useMashupClipEditor";

const noop = () => undefined;
const done = async (): Promise<void> => undefined;
let root: Root | undefined;

// Node 环境用仓库已有的 xmldom 承载弹窗和表单，补足 React 挂载需要的浏览器接口。
// 通过 React 事件触发交互，保留真实的状态更新、异步回调和卸载清理。
async function mount(view: ReactElement, muxi: Partial<DuanjuBridge> = {}) {
  const doc = new DOMImplementation().createDocument(null, "html", null);
  const create = doc.createElement.bind(doc);
  const createNS = doc.createElementNS.bind(doc);
  const makeElement = (name: string, ns?: string) => {
    const element = Object.assign(ns ? createNS(ns, name) : create(name), {
      style: { setProperty: noop }, addEventListener: noop, removeEventListener: noop,
    });
    if (name === "select") {
      Object.defineProperty(element, "options", { get: () => element.getElementsByTagName("option") });
    }
    return element;
  };
  Object.assign(doc, {
    createElement: makeElement, createElementNS: (ns: string, name: string) => makeElement(name, ns),
    body: makeElement("body"), addEventListener: noop, removeEventListener: noop,
  });
  doc.documentElement.appendChild(doc.body);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", {
    document: doc, muxi, HTMLIFrameElement: class {}, addEventListener: noop, removeEventListener: noop,
    setTimeout, clearTimeout,
  });
  root = createRoot(doc.body.appendChild(doc.createElement("div")));
  await act(async () => root?.render(view));
}

afterEach(() => {
  try {
    act(() => root?.unmount());
  } finally {
    root = undefined;
    vi.unstubAllGlobals();
  }
});

function button(name: string) {
  const found = Array.from(document.getElementsByTagName("button")).find((el) =>
    (el.getAttribute("aria-label") || el.textContent?.trim()) === name);
  if (!found) throw new Error(`找不到按钮「${name}」`);
  return found;
}

function expectDisabled(control: Element, reason: string) {
  expect(control.hasAttribute("disabled")).toBe(true);
  expect(control.getAttribute("title")).toContain(reason);
}

function expectHint(control: Element, reason: string) {
  expectDisabled(control, reason);
  const id = control.getAttribute("aria-describedby");
  expect(id && document.getElementById(id)?.textContent).toContain(reason);
}

async function click(name: string) {
  const control = button(name);
  expect(control.hasAttribute("disabled")).toBe(false);
  await act(async () => Simulate.click(control));
}

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("发布运营套件", () => {
  it.each([
    [new Error("导出失败"), "导出失败"],
    ["目录无权限", "目录无权限"],
    [{ message: "导出失败" }, "未知错误"],
  ])("导出时说明按钮和模板的禁用原因，失败后恢复并显示安全提示 (%s)", async (failure, message) => {
    const task = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(PublishKitCard, {
      sessionId: "series", workflowKind: "series", clipCount: 1, description: "发布", onOpenPath: done, onToast,
    }), { exportPublishKit: () => task.promise });
    await click("一键导出发布运营套件");
    expectDisabled(button("正在生成海报与运营表…"), "正在导出发布运营套件");
    expectDisabled(document.getElementsByTagName("select")[0], "正在导出发布运营套件");
    await act(async () => task.reject(failure));
    expect(onToast).toHaveBeenCalledWith(message, "warn");
    expect(button("一键导出发布运营套件").hasAttribute("disabled")).toBe(false);
    expect(document.getElementsByTagName("select")[0].getAttribute("title")).toBe("选择爆款封面自动压字海报模板");
  });
});

describe("波形精修", () => {
  const props = {
    sessionId: "series", workflowKind: "series", clipNo: 5, target: "open", label: "开头", onClose: noop,
  } as const;

  it("区分尚未移动的切点和正在应用的切点", async () => {
    const applying = pending<void>();
    await mount(createElement(WaveformTrimBar, { ...props, onApplySec: () => applying.promise }), {
      getClipWaveform: async () => ({
        windowStartSec: 0, windowEndSec: 2, currentCutSec: 1, sampleStepSec: 0.02,
        speechThresholdNorm: 0.1, peaks: [0, 0.2], minAllowedSec: 0, maxAllowedSec: 2,
      }),
    });
    expectHint(button("应用精准切点"), "请先调整切点");
    await click("+0.02s");
    await click("应用精准切点");
    expectDisabled(button("应用中…"), "正在应用精准切点");
    await act(async () => applying.resolve());
    expect(button("应用精准切点").hasAttribute("disabled")).toBe(false);
  });

  it.each([
    [new Error("目录无权限"), "目录无权限"],
    [{ message: "读取失败" }, "未知错误"],
  ])("直接在波形位置显示安全的提取错误 (%s)", async (failure, message) => {
    await mount(createElement(WaveformTrimBar, { ...props, onApplySec: done }), {
      getClipWaveform: async () => { throw failure; },
    });
    expect(document.body.textContent).toContain(`波形提取失败：${message}`);
  });
});

describe("环境与版本弹窗", () => {
  it("区分检测与安装，在安装期间说明重新检测、单项安装和完成为何不可用", async () => {
    const audit = pending<Awaited<ReturnType<DuanjuBridge["auditRuntimeEnvironment"]>>>();
    const install = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(EnvSetupModal, { open: true, onClose: noop, onEnvironmentUpdated: done, onToast }), {
      auditRuntimeEnvironment: () => audit.promise, onEnvInstallProgress: () => noop,
      installRuntimeEnvironment: () => install.promise,
    });
    expectDisabled(button("重新检测环境"), "正在检测运行环境");
    await act(async () => audit.resolve({
      checkedAt: "", platform: "win32", runtimeDir: "runtime", allAutoReady: false, missingAutoCount: 1,
      components: [{ id: "ffmpeg", status: "missing", name: "FFmpeg", detail: "缺失", autoInstallable: true }],
    }));
    await click("一键自动安装全部缺失项 (1)");
    for (const name of ["重新检测环境", "正在全自动安装…", "自动安装", "完成"]) {
      expectDisabled(button(name), "正在安装运行环境");
    }
    await act(async () => install.reject(new Error("目录无权限")));
    expect(onToast).toHaveBeenCalledWith("目录无权限", "warn");
    expect(document.body.textContent).toContain("目录无权限");
    expect(button("完成").hasAttribute("disabled")).toBe(false);
    expect(button("关闭弹窗")).toBeDefined();
  });

  it("检查和下载更新时各自说明等待原因，失败后可重试", async () => {
    const check = pending<never>();
    const download = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(UpdateCenterModal, {
      open: true, onClose: noop, currentVersion: "1", onUpdateCheckResult: noop, onToast,
      initialCheckResult: {
        status: "update_available", currentVersion: "1", latestVersion: "2", hasUpdate: true, updateTier: "major",
        releaseName: "新版", publishedAt: null, releaseNotes: "", releasePageUrl: "", checkedAt: "",
        installerAsset: { name: "新版", sizeBytes: 0, downloadUrl: "", expectedSha256: "已提供" },
      },
    }), {
      onUpdateDownloadProgress: () => noop, checkForUpdates: () => check.promise,
      downloadAndInstallUpdate: () => download.promise,
    });
    await click("检查 GitHub 更新");
    expectDisabled(button("正在连接 GitHub…"), "正在检查更新");
    await act(async () => check.reject(new Error("网络超时")));
    expect(onToast).toHaveBeenCalledWith("网络超时", "warn");
    await click("一键下载并安装 新版");
    for (const name of ["检查 GitHub 更新", "正在下载更新包…", "关闭"]) {
      expectDisabled(button(name), "正在下载更新包");
    }
    await act(async () => download.reject({ message: "下载失败" }));
    expect(onToast).toHaveBeenCalledWith("未知错误", "warn");
    expect(button("一键下载并安装 新版").hasAttribute("disabled")).toBe(false);
    expect(button("关闭弹窗")).toBeDefined();
  });
});

const row: CutRowDto = {
  no: 5, title: "第五条", startAbsSec: 0, endAbsSec: 120, bodyDurationSec: 120, totalDurationSec: 120,
  startEpisodeNum: 1, startLocalSec: 0, endEpisodeNum: 1, endLocalSec: 120, startAnchorId: null, endAnchorId: null,
  openText: "开头", endText: "结尾", audioCheckOk: true, audioNote: "", startLeadSec: 0.1, postSpeechGapSec: 0.4,
  outroId: null, outroFileName: null, outroDurationSec: 0,
};

function header(reuseCount: number, rows: CutRowDto[], onSpawnVariant = done, onUpdateRows = done) {
  const session: CutPlanSessionDto = {
    sessionId: "series", createdAt: "", dramaTitle: "短剧", episodesDir: "", templatePngPath: null,
    outrosDir: null, draftName: "短剧", clipCountTarget: rows.length, minDurationSec: 90, maxDurationSec: 180,
    plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors: [], rows,
    inspection: {
      episodesDir: "", dramaTitle: "短剧", totalDurationSec: 300, dominantWidth: 720, dominantHeight: 1280,
      dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, episodes: [],
      outros: [{ id: "end", fileName: "片尾", filePath: "", durationSec: 2, width: 720, height: 1280 }],
    },
    validation: {
      passed: true, clipCount: rows.length, minTotalSec: 120, maxTotalSec: 120, uniqueOpenings: rows.length,
      uniqueEndings: rows.length, maxOpeningReuse: reuseCount, peakSecondCoverage: 1, audioPassCount: rows.length,
      violations: [], warnings: [],
    },
  };
  return createElement(SeriesClipHeader, {
    session, row, safeTotal: 300, locked: false, repairing: false, reuseCount, onSpawnVariant,
    onTitleBlur: done, onDeleteClip: done, onExportSingleMp4: done, onUpdateRows,
    toggleLockRow: noop, stopAudioPlayback: noop,
  });
}

describe("原片审片", () => {
  it("片尾切换时保留条号名称并说明正在更新", async () => {
    const task = pending<void>();
    await mount(header(1, [row], done, () => task.promise));
    const select = document.getElementsByTagName("select")[0];
    select.value = "end";
    await act(async () => Simulate.change(select));
    expectDisabled(select, "正在更新片尾");
    expect(select.getAttribute("aria-label")).toBe("第 5 条片尾");
    await act(async () => task.resolve());
    expect(select.hasAttribute("disabled")).toBe(false);
  });

  it("仅在同一开头复用达两条后禁止衍生，删除仍按条号命名", async () => {
    await mount(header(2, [row, { ...row, no: 6 }]));
    expectDisabled(button("衍生新结尾"), "上限（最多 2 条）");
    expect(button("删除第 5 条").hasAttribute("disabled")).toBe(false);
  });

  it("最后一条不能删除，但仍可衍生新结尾", async () => {
    await mount(header(1, [row]));
    expectDisabled(button("删除第 5 条"), "无法删除最后一条");
    expect(button("衍生新结尾").getAttribute("title")).toContain("保留此爆款开头");
  });

  it("衍生期间两个写操作都说明忙碌原因，完成后恢复原有提示", async () => {
    const task = pending<void>();
    await mount(header(1, [row, { ...row, no: 6 }], () => task.promise));
    await click("衍生新结尾");
    expectDisabled(button("衍生新结尾"), "正在更新成片");
    expectDisabled(button("删除第 5 条"), "正在更新成片");
    await act(async () => task.resolve());
    expect(button("删除第 5 条").getAttribute("title")).toBe("删除此条方案");
  });

  it("加载开头试看时不影响结尾试看和原声试听，换尾期间有独立说明", async () => {
    const task = pending<void>();
    await mount(createElement(SeriesClipBoundaries, {
      row, sessionId: "series", onNudge: done, onSwapEnding: () => task.promise,
      waveformTarget: null, setWaveformTarget: noop,
      preview: {
        playingKey: null, loadingAudioKey: null, loadingVideoKey: "5-open", videoPreview: null, lightboxFrame: null,
        loadingFrame: false, closePreview: noop, handleOpenHdFrame: done, handleToggleAudio: done,
        handleOpenVideoPreview: done, stopAudioPlayback: noop,
        inlineVideoPreview: null, loadingInlineVideo: false, handlePlayInlineVideo: done, clearInlineVideo: noop,
      },
    }));
    expectDisabled(button("看开头 5s"), "正在加载开头");
    expect(button("看结尾 5s").getAttribute("title")).toContain("5 秒真实音画");
    expect(button("听开头 4s").hasAttribute("disabled")).toBe(false);
    await click("换个结尾");
    expectDisabled(button("换个结尾"), "正在更换悬念结尾");
    await act(async () => task.resolve());
    expect(button("换个结尾").getAttribute("title")).toContain("保留此开头");
  });
});

const clip: MashupClipDto = {
  no: 5, title: "混剪", orientation: "portrait", targetWidth: 720, targetHeight: 1280, segments: [],
  hookSourceId: "source", bodySourceIds: ["source"], outroId: null, outroFileName: null, totalDurationSec: 130,
  hookDurationSec: 0, midSpliceCount: 0, audioCheckOk: true, audioNote: "", hookText: "前贴", endText: "结尾",
  durationCompliant: true, audioCheckStatus: "pass",
  dedupRecipe: {
    speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 0, eqSaturation: 0,
    filmGrainStrength: 0, addTransitionWhoosh: false, horizontalFlip: false, seed: 1,
  },
  originality: { totalScore: 91, level: "high", breakdown: [], warnings: [] },
};
const mashup: MashupPlanSessionDto = {
  sessionId: "mashup", createdAt: "", dramaTitle: "混剪", revision: 0, workflowKind: "mashup",
  sourcesDir: "", outrosDir: null, draftName: "混剪", depthMode: "deep_remix", aiDegradedReason: "网络超时",
  orientationMode: "auto_group", targetClipCount: 1, minDurationSec: 120, maxDurationSec: 240, plannerUsed: "local_rules",
  splicePoints: [], outros: [], clips: [clip], orientationGroups: [], sources: [],
  validation: {
    passed: true, clipCount: 1, uniqueCombos: 1, uniqueEndings: 1, duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0,
    ctaStrippedCount: 0, avgOriginalityScore: 91, audioPassCount: 1, violations: [], warnings: [],
  },
};

describe("混剪重审与配音", () => {
  const panel = (rerunningAi: boolean, lockedClipNos: number[]) => createElement(MashupSourceForensicsPanel, {
    session: mashup, activeSources: [], showDirectorReport: false, onToggleDirectorReport: noop,
    showSources: false, onToggleSources: noop, rerunMode: "director_deep", onChangeRerunMode: noop,
    rerunningAi, lockedClipNos, unlockedCount: 1 - lockedClipNos.length, playingNote: null,
    onRerunAi: done, onUpdateSourceBoundary: done,
  });

  it("全锁定时告诉用户先解锁，解锁后能重审", async () => {
    await mount(panel(false, [5]));
    expectHint(button("仅重审未锁定 (0 条)"), "全部成片已锁定，请先解锁再重审");
    await act(async () => root?.render(panel(false, [])));
    expect(button("一键重新 AI 导演审核").hasAttribute("disabled")).toBe(false);
  });

  it("重审期间同时说明重审按钮和模式选择框的禁用原因", async () => {
    await mount(panel(true, []));
    expectDisabled(button("正在重新调用 AI…"), "正在重新审核成片");
    expectDisabled(document.getElementsByTagName("select")[0], "正在重新审核成片");
  });

  it("配音合成期间说明忙碌原因，失败后提示并恢复生成按钮", async () => {
    const task = pending<never>();
    const onToast = vi.fn();
    function Editor() {
      const editor = useMashupClipEditor();
      return createElement(MashupClipEditor, {
        session: mashup, clip, editor, sessionMutationBusy: editor.voBusyClip !== null, activeSources: [],
        runSingleMutation: (action) => action(), runUpdateClip: async () => true,
        onSynthesizeVoiceover: () => task.promise, onToast,
      });
    }
    await mount(createElement(Editor));
    await click("生成配音");
    expectDisabled(button("合成中…"), "正在合成第 5 条配音");
    expectDisabled(document.getElementsByTagName("fieldset")[0], "正在合成第 5 条配音");
    await act(async () => task.reject({ message: "合成失败" }));
    expect(onToast).toHaveBeenCalledWith("未知错误", "warn");
    expect(button("生成配音").hasAttribute("disabled")).toBe(false);
  });
});

describe("提供商配置", () => {
  const panel = () => createElement(ProviderRegistryPanel, {
    registry: {
      providers: [{
        id: "provider", name: "提供商", kind: "custom", apiFormat: "openai_chat", baseUrl: "",
        keys: [], activeKeyId: null, models: [], enabled: true,
      }],
      localMagpieDetected: true, localMagpiePath: null,
      routing: { primaryText: null, primaryVision: null, fallbackChain: [] },
    },
    onRegistryUpdated: noop,
  });

  it.each(["添加自定义提供商", "保存此站"])("提供商保存入口「%s」失败后给出提示并解除忙碌", async (name) => {
    const task = pending<never>();
    await mount(panel(), { saveAiProvider: () => task.promise });
    await click(name);
    expectDisabled(button("保存此站"), "正在处理提供商");
    await act(async () => task.reject(new Error("保存失败")));
    expect(document.body.textContent).toContain("保存失败");
    expect(button("保存此站").hasAttribute("disabled")).toBe(false);
  });

  it("区分未勾选和导入中，导入失败后可以再次选择", async () => {
    const task = pending<never>();
    await mount(panel(), {
      detectLocalMagpie: async () => ({
        found: true, configPath: null, message: "检测完成",
        providers: [{
          id: "item", name: "本机提供商", baseUrl: "", hasKey: false, keyMasked: "",
          models: [], visionModels: [], alreadyExists: false,
        }],
      }),
      importLocalMagpie: () => task.promise,
    });
    expect(button("添加自定义提供商")).toBeDefined();
    await click("从本机 Magpie 导入");
    expectHint(button("确认加密导入已选 (0)"), "请先勾选至少 1 个提供商");
    const checkbox = Array.from(document.getElementsByTagName("input")).find(el => el.getAttribute("type") === "checkbox")!;
    checkbox.checked = true;
    await act(async () => Simulate.change(checkbox));
    await click("确认加密导入已选 (1)");
    for (const name of ["从本机 Magpie 导入", "确认加密导入已选 (1)", "保存此站"]) {
      expectDisabled(button(name), "正在处理提供商");
    }
    await act(async () => task.reject(new Error("目录无权限")));
    expect(document.body.textContent).toContain("目录无权限");
    expect(button("确认加密导入已选 (1)").hasAttribute("disabled")).toBe(false);
    expect(button("从本机 Magpie 导入").getAttribute("title")).toContain("勾选后加密导入");
  });

  it("粘贴空白内容仍提示输入，填写后可导入，导入中反馈忙碌", async () => {
    const task = pending<never>();
    await mount(panel(), { importProvidersPayload: () => task.promise });
    await click("链接 / JSON 导入");
    const area = document.getElementsByTagName("textarea")[0];
    area.value = "  ";
    await act(async () => Simulate.change(area));
    expectHint(button("立即解析并导入"), "请先粘贴导入内容");
    area.value = "{}";
    await act(async () => Simulate.change(area));
    await click("立即解析并导入");
    expectDisabled(button("立即解析并导入"), "正在处理提供商");
    await act(async () => task.reject({ message: "导入失败" }));
    expect(document.body.textContent).toContain("未知错误");
  });

  it("拉取模型时只禁用拉取按钮，网络异常也会恢复", async () => {
    const task = pending<never>();
    await mount(panel(), { fetchProviderModels: () => task.promise });
    await click("拉取远端 /models");
    expectDisabled(button("拉取远端 /models"), "正在拉取远端模型");
    expect(button("保存此站").hasAttribute("disabled")).toBe(false);
    await act(async () => task.reject(new Error("网络超时")));
    expect(document.body.textContent).toContain("网络超时");
    expect(button("拉取远端 /models").hasAttribute("disabled")).toBe(false);
  });
});

describe("偏好设置", () => {
  const settings = {
    open: true, initialTab: "prefs", onClose: noop, env: null, settings: null, providerRegistry: null,
    onRegistryUpdated: noop, cfgDraftsRoot: "", setCfgDraftsRoot: noop, cfgOutrosDir: "", setCfgOutrosDir: noop,
    cfgPortraitOutrosDir: "", setCfgPortraitOutrosDir: noop, cfgLandscapeOutrosDir: "", setCfgLandscapeOutrosDir: noop,
    cfgMaxAiJobs: 1, setCfgMaxAiJobs: noop, cfgMaxMediaJobs: 1, setCfgMaxMediaJobs: noop,
    cfgEnableHardwareAccel: false, setCfgEnableHardwareAccel: noop, cfgExportAuditByDefault: false,
    setCfgExportAuditByDefault: noop, cfgFileNamingTemplate: "", setCfgFileNamingTemplate: noop,
    cfgDefaultStartPage: "home", setCfgDefaultStartPage: noop, cfgMashupNamingTemplate: "", setCfgMashupNamingTemplate: noop,
    aiTestStatus: null, onPickDraftsRoot: done, onPickOutrosDir: done, onPickPortraitOutros: done,
    onPickLandscapeOutros: done, onExportDiagnostics: done, onSaveSettings: done,
  } as const;

  it("刷新存储和保存互不阻塞，清理期间两个按钮均说明实际清理范围", async () => {
    const save = pending<void>();
    const storage = pending<Awaited<ReturnType<DuanjuBridge["getStorageHealth"]>>>();
    const clear = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(SettingsSheet, { ...settings, onSaveSettings: () => save.promise, onToast }), {
      getStorageHealth: () => storage.promise, clearAppCaches: () => clear.promise,
    });
    expectDisabled(button("刷新"), "正在刷新存储");
    await click("保存通用偏好");
    expectDisabled(button("正在保存…"), "正在保存设置");
    await act(async () => save.resolve());
    expect(button("保存通用偏好").hasAttribute("disabled")).toBe(false);
    await act(async () => storage.resolve({
      dataDir: "", dbSizeBytes: 0, previewsSizeBytes: 0, cacheSizeBytes: 0, logsSizeBytes: 0,
      totalSizeBytes: 0, sessionCount: 0, jobHistoryCount: 0,
    }));
    await click("清理临时预览");
    expectDisabled(button("清理中…"), "正在清理临时预览");
    expectDisabled(button("清理全部缓存（保留历史与配置）"), "正在清理临时预览");
    await act(async () => clear.reject({ message: "清理失败" }));
    expect(onToast).toHaveBeenCalledWith("未知错误", "warn");
    expect(button("清理临时预览").hasAttribute("disabled")).toBe(false);
    expect(button("关闭弹窗")).toBeDefined();
  });

  it("迁移操作期间说明正在导出或还原，取消不弹警告，业务错误照常提示", async () => {
    const exporting = pending<never>();
    const importing = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(SettingsSheet, { ...settings, onToast }), {
      exportEncryptedBackup: () => exporting.promise, importEncryptedBackup: () => importing.promise,
    });
    const input = Array.from(document.getElementsByTagName("input")).find(el => el.getAttribute("type") === "password")!;
    input.value = button("导出迁移包").textContent ?? "";
    await act(async () => Simulate.change(input));
    await click("导出迁移包");
    expectDisabled(button("加密导出中…"), "正在加密导出迁移包");
    expectDisabled(button("导入还原"), "正在加密导出迁移包");
    await act(async () => exporting.reject(new Error("已取消")));
    expect(onToast).not.toHaveBeenCalled();
    await click("导入还原");
    expectDisabled(button("导出迁移包"), "正在解密还原迁移包");
    expectDisabled(button("解密还原中…"), "正在解密还原迁移包");
    await act(async () => importing.reject("目录无权限"));
    expect(onToast).toHaveBeenCalledWith("目录无权限", "warn");
  });

  it("投流基因库的所有操作都等待当前任务结束", async () => {
    const task = pending<never>();
    const onToast = vi.fn();
    await mount(createElement(SettingsSheet, { ...settings, initialTab: "analytics", onToast }), {
      listHookGenes: async () => [{
        id: "sample", dramaTitle: "短剧", clipTitle: "成片", hookText: "开头", hookCategory: "悬念",
        threeSecRetentionPct: 80, completionRatePct: 60, ctrPct: 10, viewsOrSpend: 10, score: 70, importedAt: "",
      }],
      seedHookGenes: () => task.promise,
      clearHookGenes: async () => { throw new Error("目录无权限"); },
    });
    await click("从历史高分成片提炼种子");
    for (const name of ["导入投流 CSV / TSV 报表", "从历史高分成片提炼种子", "导出回填模板 CSV", "示例数据", "清空基因库 (1)"]) {
      expectDisabled(button(name), "正在处理投流基因");
    }
    await act(async () => task.reject(new Error("提炼失败")));
    expect(onToast).toHaveBeenCalledWith("提炼失败", "warn");
    await click("清空基因库 (1)");
    expect(onToast).toHaveBeenLastCalledWith("目录无权限", "warn");
    expect(button("清空基因库 (1)").hasAttribute("disabled")).toBe(false);
  });

  it.each(["导入投流 CSV / TSV 报表", "示例数据", "导出回填模板 CSV"])("投流操作失败时安全提示并恢复「%s」", async (name) => {
    const onToast = vi.fn();
    const failed = () => Promise.reject({ message: "操作失败" });
    await mount(createElement(SettingsSheet, { ...settings, initialTab: "analytics", onToast }), {
      listHookGenes: async () => [], importAnalyticsCsv: failed, exportAnalyticsTemplate: failed,
    });
    await click(name);
    expect(onToast).toHaveBeenCalledWith("未知错误", "warn");
    expect(button(name).hasAttribute("disabled")).toBe(false);
  });
});
