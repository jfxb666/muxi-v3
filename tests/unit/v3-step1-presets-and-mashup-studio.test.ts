import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SCENARIO_PRESETS, type CutPlanSessionDto, type MashupClipDto, type MashupPlanSessionDto } from "../../src/shared/duanju-ipc";
import { DeliverySelection } from "../../src/renderer/src/components/DeliverySelection";
import { Step3Deliver } from "../../src/renderer/src/components/Step3Deliver";
import { MashupStep3Deliver } from "../../src/renderer/src/components/MashupStep3Deliver";
import { ScenarioPresetSelector } from "../../src/renderer/src/components/ScenarioPresetSelector";
import { Step1Inputs } from "../../src/renderer/src/components/Step1Inputs";
import { MashupStep1Inputs } from "../../src/renderer/src/components/MashupStep1Inputs";
import { MashupStep2Review } from "../../src/renderer/src/components/MashupStep2Review";
import { useMuxiWorkflow } from "../../src/renderer/src/hooks/useMuxiWorkflow";

const noop = () => {};
const done = async () => {};

function clip(no: number, changes: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no, title: `混剪 ${no}`, orientation: "portrait", targetWidth: 1080, targetHeight: 1920,
    hookSourceId: "hook", bodySourceIds: ["body"], outroId: null, outroFileName: null,
    totalDurationSec: 140, hookDurationSec: 3, midSpliceCount: 0, audioCheckOk: true, audioNote: "",
    hookText: "开场对白", endText: `悬念 ${no}`, durationCompliant: true, audioCheckStatus: "pass",
    dedupRecipe: {
      speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 1, eqSaturation: 1,
      filmGrainStrength: 0, addTransitionWhoosh: false, horizontalFlip: false, seed: no,
    },
    segments: (["hook", "body"] as const).map((role) => ({
      role, sourceId: role, fileName: `${role}.mp4`, filePath: `${role}.mp4`, trimStartSec: 0,
      trimEndSec: role === "hook" ? 3 : 137, durationSec: role === "hook" ? 3 : 137,
      sourceWidth: 1080, sourceHeight: 1920, gainDb: 0,
    })),
    originality: { totalScore: 90, level: "high", breakdown: [], warnings: [] },
    ...changes,
  };
}

function mashupSession(clips: MashupClipDto[]): MashupPlanSessionDto {
  return {
    sessionId: "mashup", workflowKind: "mashup", createdAt: "", dramaTitle: "样片", draftName: "样片",
    sourcesDir: "素材", outrosDir: null, depthMode: "deep_remix", orientationMode: "auto_group",
    targetClipCount: clips.length, minDurationSec: 120, maxDurationSec: 240, plannerUsed: "local_rules",
    clips, sources: [], splicePoints: [], outros: [], orientationGroups: [],
    validation: {
      passed: true, clipCount: clips.length, uniqueCombos: clips.length, uniqueEndings: clips.length,
      duplicateSourcesSkipped: 0, blackBarSourcesFixed: 0, ctaStrippedCount: 0, avgOriginalityScore: 90,
      audioPassCount: clips.length, violations: [], warnings: [],
    },
  };
}

it("选导拦截原因贴近复选框，仍允许移除已选的异常条目", () => {
  const html = renderToStaticMarkup(createElement(DeliverySelection, {
    clips: [clip(1), clip(2)], selected: [1], onSelect: noop, onToggle: noop, onTrial: done,
    trialReason: () => "请先修复接缝",
  }));
  const inputs = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  expect(inputs).toHaveLength(2);
  expect(inputs[0]).not.toContain("disabled=");
  expect(inputs[1]).toContain('disabled=""');
  expect(inputs[1]).toContain('title="请先修复接缝"');
  const id = inputs[1].match(/aria-describedby="([^"]+)"/)?.[1];
  expect(html.split(`id="${id}"`)[1]?.split("<")[0]).toContain(">请先修复接缝");
});

function SeriesInputs() {
  const wf = useMuxiWorkflow();
  return createElement(Step1Inputs, {
    ...wf, activePresetId: "douyin_ad_burst",
    packagingConfig: { ...SCENARIO_PRESETS[0].series.packaging, dedupIntensity: "strong" },
    onInspect: done, onPreviewOverlay: done, onClearOverlay: noop, onPickEpisodesDir: done,
    onPickTemplatePng: done, onPickOutrosDir: done, onCreateDemo: done, onGeneratePlan: done, onOpenSettings: noop,
  });
}

function MashupInputs() {
  return createElement(MashupStep1Inputs, {
    ...SCENARIO_PRESETS[1].mashup, activePresetId: "kuaishou_matrix_remix", env: null,
    sourcesDir: "", setSourcesDir: noop, customDramaTitle: "", setCustomDramaTitle: noop,
    enableOutro: false, setEnableOutro: noop, outrosDir: "", setOutrosDir: noop,
    portraitOutrosDir: "", setPortraitOutrosDir: noop, landscapeOutrosDir: "", setLandscapeOutrosDir: noop,
    outroSelectionMode: "auto", setOutroSelectionMode: noop, orientationMode: "auto_group", setOrientationMode: noop,
    aiQualityMode: "fast_rules", setAiQualityMode: noop, useAiRanking: false, setUseAiRanking: noop,
    splicePolicy: "smart_compatible", setSplicePolicy: noop, enableTransitionWhoosh: false, setEnableTransitionWhoosh: noop,
    targetDurationSec: 180, setTargetDurationSec: noop, durationToleranceSec: 15, setDurationToleranceSec: noop,
    setClipCount: noop, setMinDurationSec: noop, setMaxDurationSec: noop, setSoftMaxOverrunSec: noop,
    setDurationMode: noop, setDepthMode: noop, inspection: null, inspecting: false, batchFolders: [],
    batchMessage: null, selectedBatchPaths: [], setSelectedBatchPaths: noop, assetBank: [],
    selectedExtraHookIds: [], setSelectedExtraHookIds: noop,
    onRefreshAssetBank: done, onInspect: done, onPickSourcesDir: done, onPickBatchRootDir: done,
    onPickOutrosDir: done, onPickPortraitOutros: done, onPickLandscapeOutros: done, onGeneratePlan: done,
    onEnqueueBatchJobs: done, onAddAssetToBank: done, onDeleteAssetFromBank: done, onOpenSettings: noop,
  });
}

describe("混剪分屏审片", () => {
  const review = {
    playingNote: null, videoPreview: null, loadingVideoPreview: false, rerunningAi: false,
    onBackToStep1: noop, onNextToStep3: noop, onOpenRunLog: noop, onRerunAi: done,
    onUpdateSourceBoundary: done, onUpdateClip: done, onPreviewAudio: done, onPreviewVideo: done,
    onCloseVideoPreview: noop, onBatchUpdateClips: done,
  };

  it.each([
    ["off", "关闭"], ["douyin", "抖音"], ["kuaishou", "快手"], ["channels", "视频号"],
  ] as const)("安全区 %s 只按下对应按钮，并与监看画框及参考线同步", (platform, label) => {
    const html = renderToStaticMarkup(createElement(MashupStep2Review, {
      ...review, session: mashupSession([clip(1)]), initialSafeZonePlatform: platform,
    }));
    const monitor = html.split('class="studio-monitor-stage"')[1];
    const group = monitor.match(/<div[^>]*aria-label="安全区参考线"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(group).toContain('role="group"');
    const choices = group.match(/<button\b[^>]*>[^<]+<\/button>/g) ?? [];
    expect(choices).toHaveLength(4);
    for (const option of choices) {
      const pressed = option.includes(`>${label}<`);
      expect(option).toContain(`aria-pressed="${pressed}"`);
      expect(option).toContain(`tabindex="${pressed ? 0 : -1}"`);
    }
    expect(choices.filter((choice) => choice.includes('aria-pressed="true"'))).toHaveLength(1);
    const frame = monitor.match(/<div[^>]*class="studio-phone-frame"[^>]*>/)?.[0];
    expect(frame).toContain(`data-safezone="${platform}"`);
    expect(monitor.includes("studio-safezone-hud")).toBe(platform !== "off");
  });

  it("首个可见条目同步高亮和监看，使用目标画幅、平台参考线与本条花字", () => {
    const current = clip(7, { midSpliceCount: 1, openThumbDataUrl: "opening.jpg" });
    current.segments.push({ ...current.segments[1], role: "body_splice", sourceId: "relay" });
    current.dedupRecipe.enableHookTitleBanner = true;
    current.dedupRecipe.hookTitleText = "逆转时刻";
    current.dedupRecipe.hookTitleStyle = "alert_red";
    const html = renderToStaticMarkup(createElement(MashupStep2Review, {
      ...review, session: mashupSession([current, clip(8)]),
    }));
    expect(html).toContain('class="studio-split-workspace"');
    expect(html).toMatch(/<article[^>]*id="muxi-mashup-card-7"[^>]*aria-current="true"/);
    const monitor = html.split('class="studio-monitor-stage"')[1];
    for (const text of ["studio-phone-frame", 'data-orientation="portrait"', "opening.jpg",
      "studio-safezone-hud", "--studio-safe-top:12%", "--studio-safe-right:16%", "--studio-safe-bottom:25%",
      "--studio-band-start:62%", "--studio-band-end:72%", "关闭", "抖音", "快手", "视频号",
      "前贴", "正片", "接力", "结尾", "studio-live-banner", 'data-style="alert_red"', "逆转时刻"]) {
      expect(monitor).toContain(text);
    }
    for (const part of ["前贴接缝", "中途接力", "悬念结尾"]) {
      for (const action of ["试听", "试看"]) expect(monitor).toContain(`aria-label="${action}${part}`);
    }
  });

  it("横片不显示已关闭的参考线或花字，无法接力与正在生成的试看都有说明", () => {
    const html = renderToStaticMarkup(createElement(MashupStep2Review, {
      ...review, initialSafeZonePlatform: "off", loadingVideoPreview: true,
      session: mashupSession([clip(2, { orientation: "landscape", targetWidth: 1920, targetHeight: 1080 })]),
    }));
    const monitor = html.split('class="studio-monitor-stage"')[1];
    expect(monitor).toContain('data-orientation="landscape"');
    expect(monitor).toContain('data-safezone="off"');
    expect(monitor).not.toMatch(/studio-live-banner|studio-safezone-hud/);
    for (const name of ["试听中途接力", "试看前贴接缝", "试看悬念结尾"]) {
      const button = monitor.match(/<button[^>]*>/g)?.find((tag) => tag.includes(name));
      expect(button).toContain('disabled=""');
      const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(monitor).toContain(`id="${id}"`);
      expect(button).toContain("title=");
    }
  });

  it("没有可见条目时清空监看和预览操作", () => {
    const html = renderToStaticMarkup(createElement(MashupStep2Review, {
      ...review, session: mashupSession([]),
    }));
    const monitor = html.split('class="studio-monitor-stage"')[1];
    expect(monitor).toContain("暂无可监看的混剪条目");
    expect(monitor).not.toMatch(/studio-phone-frame|studio-live-banner|试听前贴接缝|试看悬念结尾/);
  });
});

describe("交付页的 MP4 配方", () => {
  const shared = {
    env: null, draftsRootInput: "草稿", draftNameInput: "样片", includeAuditBundle: false,
    setDraftNameInput: noop, setDraftsRootInput: noop, setIncludeAuditBundle: noop, draftResult: null,
    mp4Result: null, mp4QueuedNotice: null, onPickDraftsRoot: done, onBackToStep2: noop, onCloseJianying: done,
    onLaunchJianying: done, onExportJianying: done, onExportMp4: done, onOpenPath: done,
  };

  it("原片只显示会话的生效包装，区分剪映母本并隐藏本机配乐路径", () => {
    const session: CutPlanSessionDto = {
      sessionId: "series", createdAt: "", dramaTitle: "样片", draftName: "样片", clipCountTarget: 1,
      episodesDir: "素材", outrosDir: null, templatePngPath: null, minDurationSec: 120, maxDurationSec: 240,
      plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors: [],
      inspection: {
        episodesDir: "素材", dramaTitle: "样片", totalDurationSec: 300, dominantWidth: 720, dominantHeight: 1280,
        dominantFps: 30, missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [], episodes: [],
      },
      rows: [{
        no: 1, title: "原片", startAbsSec: 0, endAbsSec: 150, bodyDurationSec: 150, totalDurationSec: 150,
        outroId: null, outroFileName: null, outroDurationSec: 0, startEpisodeNum: 1, startLocalSec: 0,
        endEpisodeNum: 1, endLocalSec: 150, openText: "开场", endText: "收尾", startAnchorId: null,
        endAnchorId: null, postSpeechGapSec: 1, startLeadSec: 0, audioCheckOk: true, audioNote: "",
      }],
      validation: {
        passed: true, clipCount: 1, uniqueOpenings: 1, uniqueEndings: 1, maxOpeningReuse: 1,
        minTotalSec: 150, maxTotalSec: 150, peakSecondCoverage: 1, audioPassCount: 1, violations: [], warnings: [],
      },
      scenarioPresetId: "jianying_clean_master",
      packaging: { ...SCENARIO_PRESETS[1].series.packaging, bgmFilePath: "配乐样例.wav", bgmVolumeDb: -12 },
    };
    const render = () => renderToStaticMarkup(createElement(Step3Deliver, {
      ...shared, session, busyLabel: null, jianyingNotice: null, refreshingJianying: false,
      closingJianying: false, onRefreshJianyingStatus: done, onExportAllMp4: done,
    }));
    const html = render();
    for (const text of ["当前 MP4 包装与去重清单", "中度去重", "开场花字·警示红", "字幕·亮黄", "配乐 -12 dB",
      "快手安全区", "剪映草稿保持无损母本，包装仅应用于 MP4 正片", "选择要渲染的成片", "试导此条", "立即写入剪映草稿"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("配乐样例.wav");
    delete session.packaging;
    expect(render()).toContain("原片无包装");
  });

  it("混剪按整批实际启用的配方计数，排除空白路径和只有文案的配音", () => {
    const first = clip(1, { bgmFilePath: "配乐样例.wav", voiceoverText: "待合成" });
    first.dedupRecipe = {
      ...first.dedupRecipe, enableSmartFrameDrop: true, enableFlashTransition: true, enableHookTitleBanner: true,
    };
    const second = clip(2, { bgmFilePath: " ", voiceoverFilePath: "配音样例.wav" });
    second.dedupRecipe.enableFlashTransition = true;
    const html = renderToStaticMarkup(createElement(MashupStep3Deliver, {
      ...shared, session: mashupSession([first, second, clip(3)]), exporting: false, onRefreshJianying: done,
    }));
    for (const text of ["当前 MP4 包装与去重清单", "智能抽帧 1 条", "闪白转场 2 条", "开场花字 1 条",
      "配乐 BGM 1 条", "配音 1 条", "安全区参考线", "选择目录并后台渲染已选 3 条"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/配[乐音]样例\.wav/);
  });
});

describe("投流场景", () => {
  it("快速模式保留场景、模式切换和原有排片入口，默认不加模板和片尾", () => {
    const series = renderToStaticMarkup(createElement(SeriesInputs));
    const mashup = renderToStaticMarkup(createElement(MashupInputs));
    for (const html of [series, mashup]) {
      const core = html.split("<details")[0];
      expect(core).toContain('aria-label="生产模式"');
      expect(core).toContain("专业模式");
      expect(core.match(/data-preset-id=/g)).toHaveLength(4);
    }
    for (const text of ["放入短剧素材，一键自动成片", "一键填入演示短剧素材", "前段 7:3", "一键智能排片"]) {
      expect(series).toContain(text);
    }
    for (const name of ["启用或关闭 9:16 模板叠加", "启用或关闭竖屏片尾轮换"]) {
      const toggle = series.match(/<button[^>]*role="switch"[^>]*>/g)?.find((item) => item.includes(name));
      expect(toggle).toContain('aria-checked="false"');
    }
    const launch = series.split('aria-label="短剧排片确认"')[1];
    expect(launch).toContain("抖音付费投流爆款");
    expect(launch).toContain("强力去重");
    for (const text of ['data-testid="mashup-step1"', "时长硬约束控制台", "满血 AI 导演（推荐）"]) {
      expect(mashup).toContain(text);
    }
    expect(mashup).toMatch(/<button[^>]*aria-pressed="true"[^>]*>不使用片尾<\/button>/);
    const mixLaunch = mashup.split('aria-label="混剪排片确认"')[1];
    for (const text of ["快手高燃矩阵去重", "20 条混剪", "02:00 – 04:00", "20 秒", "深度去重"]) {
      expect(mixLaunch).toContain(text);
    }
  });

  it.each(["series", "mashup"] as const)("%s 显示四个场景及对应工作流的条数和时长，只选中当前场景", (workflow) => {
    const html = renderToStaticMarkup(createElement(ScenarioPresetSelector, {
      workflow, activePresetId: "kuaishou_matrix_remix", onSelect: noop,
    }));
    const cards = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    const ranges = ["3–5 分钟", "2–4 分钟", "4–6 分钟", "3–5 分钟"];
    expect(html).toContain('class="scenario-preset-grid"');
    expect(cards).toHaveLength(4);
    for (const [i, preset] of SCENARIO_PRESETS.entries()) {
      const card = cards[i];
      expect(card).toContain("scenario-preset-card");
      expect(card).toContain(`data-preset-id="${preset.id}"`);
      expect(card).toContain(`aria-pressed="${preset.id === "kuaishou_matrix_remix"}"`);
      for (const text of [preset.label, preset.tagline, ...preset.highlights]) expect(card).toContain(text);
      expect(card).toContain(`${preset[workflow].clipCount} 条 · ${ranges[i]}`);
      expect(card).not.toMatch(/条 · \d+–\d+ 秒/);
    }
  });
});
