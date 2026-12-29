import { HOOK_TITLE_STYLES, type HookTitleStyle, type MashupDepthMode, type PacingStrategy } from "./ipc/common-types";
import type { MashupDedupRecipeDto, MashupDurationMode } from "./ipc/mashup-types";

export const SAFE_ZONE_PLATFORMS = ["off", "douyin", "kuaishou", "channels"] as const;
export type SafeZonePlatform = (typeof SAFE_ZONE_PLATFORMS)[number];
export const SERIES_DEDUP_INTENSITIES = ["off", "light", "medium", "strong"] as const;
export type SeriesDedupIntensity = (typeof SERIES_DEDUP_INTENSITIES)[number];
export const SUBTITLE_BURN_IN_STYLES = ["off", "viral_yellow", "clean_white", "cinema_gold"] as const;
export type SubtitleBurnInStyle = (typeof SUBTITLE_BURN_IN_STYLES)[number];

export interface SeriesPackagingConfigDto {
  dedupIntensity: SeriesDedupIntensity;
  enableHookTitleBanner: boolean;
  hookTitleStyle: HookTitleStyle;
  subtitleBurnInStyle: SubtitleBurnInStyle;
  bgmFilePath: string | null;
  bgmVolumeDb: number;
  safeZonePlatform: SafeZonePlatform;
}

export const DEFAULT_SERIES_PACKAGING_CONFIG: Readonly<SeriesPackagingConfigDto> = Object.freeze({
  dedupIntensity: "off",
  enableHookTitleBanner: false,
  hookTitleStyle: "viral_yellow",
  subtitleBurnInStyle: "off",
  bgmFilePath: null,
  bgmVolumeDb: -16,
  safeZonePlatform: "off",
});

export const SERIES_BGM_VOLUME_DB = { min: -36, max: 6 } as const;

function choice<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.find((option) => option === value) ?? fallback;
}

/** 容错读取历史会话或未填完的表单。IPC 写入另由 seriesPackagingSchema 严格校验。 */
export function normalizeSeriesPackagingConfig(input?: unknown): SeriesPackagingConfigDto {
  const cfg = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const defaults = DEFAULT_SERIES_PACKAGING_CONFIG;
  const path = typeof cfg.bgmFilePath === "string" ? cfg.bgmFilePath.trim() : "";
  const volume = cfg.bgmVolumeDb;
  return {
    dedupIntensity: choice(cfg.dedupIntensity, SERIES_DEDUP_INTENSITIES, defaults.dedupIntensity),
    enableHookTitleBanner: cfg.enableHookTitleBanner === true,
    hookTitleStyle: choice(cfg.hookTitleStyle, HOOK_TITLE_STYLES, defaults.hookTitleStyle),
    subtitleBurnInStyle: choice(cfg.subtitleBurnInStyle, SUBTITLE_BURN_IN_STYLES, defaults.subtitleBurnInStyle),
    bgmFilePath: path && !path.includes("\0") ? path : null,
    bgmVolumeDb: typeof volume === "number" && Number.isFinite(volume)
      ? Math.min(SERIES_BGM_VOLUME_DB.max, Math.max(SERIES_BGM_VOLUME_DB.min, volume))
      : defaults.bgmVolumeDb,
    safeZonePlatform: choice(cfg.safeZonePlatform, SAFE_ZONE_PLATFORMS, defaults.safeZonePlatform),
  };
}

export interface SafeZoneProfile {
  id: SafeZonePlatform;
  label: string;
  topPct: number;
  bottomPct: number;
  rightPct: number;
  /** 以有效画面左上角为原点的纵向区间，off 的 [0, 0] 表示未指定。 */
  subtitleYRangePct: [number, number];
  labels: { top: string; bottom: string; right: string };
}

/** 9:16 投放前的保守参考线，百分数均相对于视频内容区，不含播放器黑边。 */
export const SAFE_ZONE_PROFILES: Record<SafeZonePlatform, SafeZoneProfile> = {
  off: {
    id: "off", label: "关闭", topPct: 0, bottomPct: 0, rightPct: 0,
    subtitleYRangePct: [0, 0],
    labels: { top: "", bottom: "", right: "" },
  },
  douyin: {
    id: "douyin", label: "抖音", topPct: 12, bottomPct: 25, rightPct: 16,
    subtitleYRangePct: [62, 72],
    labels: { top: "顶部导航", bottom: "投流文案与组件", right: "头像与互动栏" },
  },
  kuaishou: {
    id: "kuaishou", label: "快手", topPct: 10, bottomPct: 22, rightPct: 15,
    subtitleYRangePct: [65, 75],
    labels: { top: "顶部导航", bottom: "作者与作品信息", right: "点赞与评论" },
  },
  channels: {
    id: "channels", label: "视频号", topPct: 10, bottomPct: 20, rightPct: 12,
    subtitleYRangePct: [67, 77],
    labels: { top: "顶部导航", bottom: "账号与视频描述", right: "互动按钮" },
  },
};

function defineScenario<Id extends string>(
  id: Id,
  display: {
    label: string;
    tagline: string;
    highlights: readonly [string, string] | readonly [string, string, string];
  },
  series: {
    clipCount: number;
    minDurationMin: number;
    maxDurationMin: number;
    pacingStrategy: PacingStrategy;
    packaging: SeriesPackagingConfigDto;
  },
  mashup: { durationMode: MashupDurationMode; depthMode: MashupDepthMode; softMaxOverrunSec: number },
) {
  // 两个入口共享目标条数、时长区间和监看平台，混剪的安全区仅供 HUD 使用。
  return Object.freeze({
    id,
    label: display.label,
    tagline: display.tagline,
    highlights: Object.freeze(display.highlights),
    series: Object.freeze({ ...series, packaging: Object.freeze(series.packaging) }),
    mashup: Object.freeze({
      clipCount: series.clipCount,
      minDurationSec: series.minDurationMin * 60,
      maxDurationSec: series.maxDurationMin * 60,
      safeZonePlatform: series.packaging.safeZonePlatform,
      ...mashup,
    }),
  });
}

export const SCENARIO_PRESETS = Object.freeze([
  defineScenario(
    "douyin_ad_burst",
    {
      label: "抖音付费投流爆款",
      tagline: "把冲突放在开场，适合快速测试多条抖音广告素材。",
      highlights: ["黄金前段 7:3", "亮黄花字+字幕", "抖音安全区"],
    },
    {
      clipCount: 15, minDurationMin: 3, maxDurationMin: 5, pacingStrategy: "front_70_30",
      packaging: {
        ...DEFAULT_SERIES_PACKAGING_CONFIG,
        dedupIntensity: "light", enableHookTitleBanner: true, hookTitleStyle: "viral_yellow",
        subtitleBurnInStyle: "viral_yellow", safeZonePlatform: "douyin",
      },
    },
    { durationMode: "strict_range", depthMode: "deep_remix", softMaxOverrunSec: 15 },
  ),
  defineScenario(
    "kuaishou_matrix_remix",
    {
      label: "快手高燃矩阵去重",
      tagline: "围绕高能片段批量剪出不同版本，适合快手多账号投放。",
      highlights: ["20 条矩阵", "中度去重+智能抽帧", "快手安全区"],
    },
    {
      clipCount: 20, minDurationMin: 2, maxDurationMin: 4, pacingStrategy: "front_70_30",
      packaging: {
        ...DEFAULT_SERIES_PACKAGING_CONFIG,
        dedupIntensity: "medium", enableHookTitleBanner: true, hookTitleStyle: "alert_red",
        subtitleBurnInStyle: "viral_yellow", safeZonePlatform: "kuaishou",
      },
    },
    { durationMode: "staggered_ladder", depthMode: "deep_remix", softMaxOverrunSec: 20 },
  ),
  defineScenario(
    "channels_story_long",
    {
      label: "视频号/红果沉浸剧情",
      tagline: "给人物关系和剧情转折留足时间，适合连续看剧。",
      highlights: ["4–6 分钟", "全剧均衡选点", "视频号安全区"],
    },
    {
      clipCount: 10, minDurationMin: 4, maxDurationMin: 6, pacingStrategy: "balanced",
      packaging: {
        ...DEFAULT_SERIES_PACKAGING_CONFIG,
        dedupIntensity: "light", enableHookTitleBanner: true, hookTitleStyle: "cinema_gold",
        subtitleBurnInStyle: "clean_white", safeZonePlatform: "channels",
      },
    },
    { durationMode: "strict_range", depthMode: "long_mine", softMaxOverrunSec: 30 },
  ),
  defineScenario(
    "jianying_clean_master",
    {
      label: "剪映精修无损母本",
      tagline: "保留原速原画，把字幕和包装留到剪映精修。",
      highlights: ["原速原画", "无开场花字", "不烧录字幕"],
    },
    {
      clipCount: 15, minDurationMin: 3, maxDurationMin: 5, pacingStrategy: "balanced",
      packaging: { ...DEFAULT_SERIES_PACKAGING_CONFIG },
    },
    { durationMode: "strict_range", depthMode: "hook_swap", softMaxOverrunSec: 0 },
  ),
]);

export type ScenarioPreset = (typeof SCENARIO_PRESETS)[number];
export type ScenarioPresetId = ScenarioPreset["id"];

export function getScenarioPreset(id: ScenarioPresetId): ScenarioPreset;
export function getScenarioPreset(id?: string | null): ScenarioPreset | undefined;
export function getScenarioPreset(id?: string | null): ScenarioPreset | undefined {
  return SCENARIO_PRESETS.find((preset) => preset.id === id);
}

export type SeriesDedupParams = Required<Pick<MashupDedupRecipeDto,
  | "speedRatio" | "zoomRatio" | "eqBrightness" | "eqContrast" | "eqSaturation"
  | "filmGrainStrength" | "enableSmartFrameDrop" | "horizontalFlip"
>>;

const DEDUP_LEVELS = {
  light:  { speedPermille: 5,  zoomPermille: 4,  color: 1, grain: 0 },
  medium: { speedPermille: 20, zoomPermille: 12, color: 2, grain: 2 },
  strong: { speedPermille: 40, zoomPermille: 24, color: 3, grain: 4 },
};

export function resolveSeriesDedupParams(intensity: SeriesDedupIntensity, clipNo: number): SeriesDedupParams {
  if (intensity === "off") {
    return {
      speedRatio: 1, zoomRatio: 1, eqBrightness: 0, eqContrast: 1, eqSaturation: 1,
      filmGrainStrength: 0, enableSmartFrameDrop: false, horizontalFlip: false,
    };
  }
  const index = Number.isSafeInteger(clipNo) && clipNo > 0 ? clipNo - 1 : 0;
  const level = DEDUP_LEVELS[intensity];
  // 11 档速度与 7 档缩放互质，前 40 条组合不重复。千分数计算避免越过 1.05 / 1.03。
  return {
    speedRatio: (1000 + level.speedPermille + index % 11) / 1000,
    zoomRatio: (1000 + level.zoomPermille + index % 7) / 1000,
    eqBrightness: (index % 2 === 0 ? 3 : -3) * level.color / 1000,
    eqContrast: (100 + level.color) / 100,
    eqSaturation: (1000 + 15 * level.color) / 1000,
    filmGrainStrength: level.grain,
    enableSmartFrameDrop: intensity === "medium" || intensity === "strong",
    horizontalFlip: false,
  };
}

const DEDUP_LABELS = { light: "轻度去重", medium: "中度去重", strong: "强力去重" };
const STYLE_LABELS = {
  viral_yellow: "亮黄", alert_red: "警示红", news_white: "新闻白",
  cinema_gold: "电影金", clean_white: "纯白",
};

export function summarizeSeriesPackaging(cfg?: Partial<SeriesPackagingConfigDto> | null): {
  labels: string[];
  summary: string;
} {
  const config = normalizeSeriesPackagingConfig(cfg);
  const labels: string[] = [];
  if (config.dedupIntensity !== "off") labels.push(DEDUP_LABELS[config.dedupIntensity]);
  if (config.enableHookTitleBanner) labels.push(`开场花字·${STYLE_LABELS[config.hookTitleStyle]}`);
  if (config.subtitleBurnInStyle !== "off") labels.push(`字幕·${STYLE_LABELS[config.subtitleBurnInStyle]}`);
  if (config.bgmFilePath) labels.push(`配乐 ${config.bgmVolumeDb} dB`);
  if (config.safeZonePlatform !== "off") labels.push(`${SAFE_ZONE_PROFILES[config.safeZonePlatform].label}安全区`);
  if (labels.length === 0) labels.push("原片无包装");
  return { labels, summary: labels.join(" / ") };
}
