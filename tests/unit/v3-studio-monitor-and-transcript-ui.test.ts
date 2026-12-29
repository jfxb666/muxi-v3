import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CutPlanSessionDto, CutRowDto } from "../../src/shared/duanju-ipc";
import { DEFAULT_SERIES_PACKAGING_CONFIG } from "../../src/shared/studio-presets";
import { StudioMonitorPane } from "../../src/renderer/src/components/StudioMonitorPane";
import { TranscriptQuickCutPanel } from "../../src/renderer/src/components/TranscriptQuickCutPanel";
import { SeriesPackagingBar, sameSeriesPackagingFields } from "../../src/renderer/src/components/SeriesPackagingBar";
import { Step2Review } from "../../src/renderer/src/components/Step2Review";

const noop = () => undefined;
const asyncNoop = async () => undefined;

const row: CutRowDto = {
  no: 1, title: "第一条反转", startAbsSec: 12, endAbsSec: 48, bodyDurationSec: 36,
  outroId: null, outroFileName: null, outroDurationSec: 0, totalDurationSec: 36,
  startEpisodeNum: 1, startLocalSec: 12, endEpisodeNum: 1, endLocalSec: 48,
  openText: "门打开了", endText: "她看见了不该看见的人", openThumbDataUrl: "data:image/png;base64,open",
  endThumbDataUrl: "data:image/png;base64,end", startAnchorId: "a1", endAnchorId: "a2",
  postSpeechGapSec: 0.3, startLeadSec: 0, audioCheckOk: true, audioNote: "ok",
};

const session = {
  sessionId: "test-session", createdAt: "2026-12-29T00:00:00Z", dramaTitle: "测试短剧",
  episodesDir: "episodes", templatePngPath: null, outrosDir: null, draftName: "draft",
  clipCountTarget: 1, minDurationSec: 20, maxDurationSec: 60, plannerUsed: "local_rules",
  subtitleSource: "audio_only", inspection: {
    episodes: [], episodesDir: "episodes", dramaTitle: "测试短剧", totalDurationSec: 100,
    dominantWidth: 1080, dominantHeight: 1920, dominantFps: 30, missingEpisodes: [],
    resolutionWarnings: [], outrosDir: null, outros: [],
  }, overlay: null, anchors: [
    { id: "a0", episodeNum: 1, absStartSec: 4, absEndSec: 8, postSilenceSec: 0, nextVoiceAbsSec: null, text: "前一句", hookScore: 1, cliffhangerScore: 1 },
    { id: "a1", episodeNum: 1, absStartSec: 12, absEndSec: 16, postSilenceSec: 0, nextVoiceAbsSec: null, text: "门打开了", hookScore: 9, cliffhangerScore: 2 },
    { id: "a2", episodeNum: 1, absStartSec: 43, absEndSec: 48, postSilenceSec: 0, nextVoiceAbsSec: null, text: "她看见了不该看见的人", hookScore: 2, cliffhangerScore: 9 },
    { id: "a3", episodeNum: 1, absStartSec: 52, absEndSec: 55, postSilenceSec: 0, nextVoiceAbsSec: null, text: "后一句", hookScore: 1, cliffhangerScore: 1 },
  ], rows: [row], validation: {
    passed: true, clipCount: 1, minTotalSec: 36, maxTotalSec: 36, uniqueOpenings: 1,
    uniqueEndings: 1, maxOpeningReuse: 1, peakSecondCoverage: 1, audioPassCount: 1,
    violations: [], warnings: [],
  }, packaging: DEFAULT_SERIES_PACKAGING_CONFIG,
} as CutPlanSessionDto;

describe("Wave 2B monitor and transcript UI", () => {
  it("renders portrait and landscape monitor orientation with all safe-zone variables", () => {
    const portrait = renderToStaticMarkup(createElement(StudioMonitorPane, {
      session, row, packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, safeZonePlatform: "douyin", enableHookTitleBanner: true, subtitleBurnInStyle: "viral_yellow" },
    }));
    expect(portrait).toContain('data-orientation="');
    expect(portrait).toContain('data-safezone="douyin"');
    expect(portrait).toContain("--studio-safe-top:12%");
    expect(portrait).toContain("--studio-safe-right:16%");
    expect(portrait).toContain("--studio-safe-bottom:25%");
    expect(portrait).toContain("--studio-band-start:62%");
    expect(portrait).toContain("--studio-band-end:72%");
    expect(portrait).toContain("仅监看参考，导出不含参考线");
    for (const style of ["viral_yellow", "alert_red", "cinema_gold", "clean_white"]) {
      const html = renderToStaticMarkup(createElement(StudioMonitorPane, { session, row, packaging: {
        ...DEFAULT_SERIES_PACKAGING_CONFIG, enableHookTitleBanner: true, hookTitleStyle: style as "viral_yellow" | "alert_red" | "cinema_gold" | "news_white", subtitleBurnInStyle: style === "alert_red" ? "clean_white" : style as "viral_yellow" | "clean_white" | "cinema_gold",
      } }));
      expect(html).toContain(`data-style="${style}"`);
    }
    const landscape = { ...session, inspection: { ...session.inspection, dominantWidth: 1920, dominantHeight: 1080 } } as CutPlanSessionDto;
    expect(renderToStaticMarkup(createElement(StudioMonitorPane, { session: landscape, row }))).toContain('data-orientation="landscape"');
  });

  it("falls back to session anchors and exposes lock reasons", () => {
    const html = renderToStaticMarkup(createElement(TranscriptQuickCutPanel, { session, row, locked: true }));
    expect(html).toContain("前一句");
    expect(html).toContain("片内");
    expect(html).toContain("开头");
    expect(html).toContain("悬念尾");
    expect(html).toContain("设为开头");
    expect(html).toContain("当前条已锁定，请先解锁");
    expect(html).toContain("disabled=\"\"");
  });

  it("renders the packaging scope, controls and summary", () => {
    const html = renderToStaticMarkup(createElement(SeriesPackagingBar, { session, packaging: {
      ...DEFAULT_SERIES_PACKAGING_CONFIG, dedupIntensity: "strong", enableHookTitleBanner: true, hookTitleStyle: "news_white", subtitleBurnInStyle: "clean_white", bgmFilePath: "music.wav", safeZonePlatform: "channels",
    } }));
    for (const label of ["作用于全部 1 条 MP4 导出，剪映草稿保持母本无损", "去重", "3 秒开场花字", "亮黄", "警示红", "新闻白", "电影金", "烧录字幕", "配乐", "清空", "关闭", "抖音", "快手", "视频号"]) expect(html).toContain(label);
    expect(html).toContain("强力去重");
    expect(html).toContain("视频号安全区");
  });

  it("compares packaging synchronization by normalized field values", () => {
    const sameValues = { ...DEFAULT_SERIES_PACKAGING_CONFIG };
    expect(sameSeriesPackagingFields(DEFAULT_SERIES_PACKAGING_CONFIG, sameValues)).toBe(true);
    for (const patch of [
      { dedupIntensity: "light" },
      { enableHookTitleBanner: true },
      { hookTitleStyle: "alert_red" },
      { subtitleBurnInStyle: "clean_white" },
      { bgmFilePath: "music.wav" },
      { bgmVolumeDb: -9 },
      { safeZonePlatform: "douyin" },
    ]) {
      expect(sameSeriesPackagingFields(DEFAULT_SERIES_PACKAGING_CONFIG, { ...sameValues, ...patch } as typeof sameValues)).toBe(false);
    }
  });

  it("keeps the split review structure and existing E2E selectors", () => {
    const props: ComponentProps<typeof Step2Review> = {
      session, onBackToStep1: noop, onNextToStep3: noop, onNudge: asyncNoop as ComponentProps<typeof Step2Review>["onNudge"],
      onTitleBlur: asyncNoop as ComponentProps<typeof Step2Review>["onTitleBlur"], onUpdateRows: asyncNoop as ComponentProps<typeof Step2Review>["onUpdateRows"],
      onSpawnVariant: asyncNoop, onSwapEnding: asyncNoop, onDeleteClip: asyncNoop, onExportSingleMp4: asyncNoop,
    };
    const html = renderToStaticMarkup(createElement(Step2Review, props));
    expect(html).toContain("studio-split-workspace");
    expect(html).toContain("监看预览");
    expect(html).toContain("台词快剪");
    expect(html).toContain("《测试短剧》· 1 条排片方案");
    expect(html).toContain('id="muxi-clip-card-1"');
    expect(html).toContain('alt="第 1 条开头画面"');
    expect(html).toContain('alt="第 1 条结尾画面"');
    for (const text of ["看开头 5s", "听开头 4s", "放大查看第 1 条开头原帧", "换个结尾", "衍生新结尾", "删除第 1 条", "下一步：导入剪映草稿"]) expect(html).toContain(text);

    const safeSession = { ...session, packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG, safeZonePlatform: "channels" as const } };
    const safeHtml = renderToStaticMarkup(createElement(Step2Review, { ...props, session: safeSession }));
    expect(safeHtml).toContain('data-safezone="channels"');
    expect(safeHtml).toContain('aria-pressed="true">视频号</button>');
    expect(safeHtml).toContain('<option value="channels" selected="">视频号</option>');
  });
});
