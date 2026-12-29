import { useEffect, useState } from "react";
import type { CutPlanSessionDto, SeriesPackagingConfigDto } from "../../../shared/duanju-ipc";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG,
  SAFE_ZONE_PLATFORMS,
  SERIES_BGM_VOLUME_DB,
  normalizeSeriesPackagingConfig,
  summarizeSeriesPackaging,
} from "../../../shared/studio-presets";
import { toSafeUiError } from "../../../shared/ui-error";

export interface SeriesPackagingBarProps {
  session?: CutPlanSessionDto;
  clipCount?: number;
  packaging?: Partial<SeriesPackagingConfigDto> | null;
  packagingConfig?: Partial<SeriesPackagingConfigDto> | null;
  onUpdatePackaging?: (next: SeriesPackagingConfigDto) => Promise<void> | void;
  onPickBgmFile?: () => Promise<string | null>;
  disabledReason?: string;
}

export const SERIES_PACKAGING_SYNC_FIELDS = [
  "dedupIntensity",
  "enableHookTitleBanner",
  "hookTitleStyle",
  "subtitleBurnInStyle",
  "bgmFilePath",
  "bgmVolumeDb",
  "safeZonePlatform",
] as const satisfies readonly (keyof SeriesPackagingConfigDto)[];

export function sameSeriesPackagingFields(left: SeriesPackagingConfigDto, right: SeriesPackagingConfigDto): boolean {
  return SERIES_PACKAGING_SYNC_FIELDS.every((field) => left[field] === right[field]);
}

const dedupOptions = [
  ["off", "关"], ["light", "轻"], ["medium", "中"], ["strong", "强"],
] as const;
const hookOptions = [
  ["viral_yellow", "亮黄"], ["alert_red", "警示红"], ["news_white", "新闻白"], ["cinema_gold", "电影金"],
] as const;
const subtitleOptions = [
  ["off", "关"], ["viral_yellow", "亮黄"], ["clean_white", "纯白"], ["cinema_gold", "电影金"],
] as const;
const safeOptions = [
  ["off", "关闭"], ["douyin", "抖音"], ["kuaishou", "快手"], ["channels", "视频号"],
] as const;

export function SeriesPackagingBar({
  session,
  clipCount,
  packaging,
  packagingConfig,
  onUpdatePackaging,
  onPickBgmFile,
  disabledReason,
}: SeriesPackagingBarProps) {
  const normalized = normalizeSeriesPackagingConfig(packaging ?? packagingConfig ?? session?.packaging ?? DEFAULT_SERIES_PACKAGING_CONFIG);
  const [config, setConfig] = useState<SeriesPackagingConfigDto>(normalized);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pickBusy, setPickBusy] = useState(false);

  useEffect(() => {
    setConfig((current) => sameSeriesPackagingFields(current, normalized) ? current : normalized);
  }, [
    normalized.dedupIntensity,
    normalized.enableHookTitleBanner,
    normalized.hookTitleStyle,
    normalized.subtitleBurnInStyle,
    normalized.bgmFilePath,
    normalized.bgmVolumeDb,
    normalized.safeZonePlatform,
  ]);

  const count = session?.rows.length ?? clipCount ?? 0;
  const summary = summarizeSeriesPackaging(config);
  const update = (patch: Partial<SeriesPackagingConfigDto>) => {
    const next = normalizeSeriesPackagingConfig({ ...config, ...patch });
    setConfig(next);
    setSaveError(null);
    if (!onUpdatePackaging) return;
    setSaving(true);
    void Promise.resolve(onUpdatePackaging(next))
      .catch((err: unknown) => setSaveError(`包装保存失败：${toSafeUiError(err).safeMessage}`))
      .finally(() => setSaving(false));
  };

  const pickBgm = () => {
    if (pickBusy || disabledReason) return;
    setPickBusy(true);
    setSaveError(null);
    const picker = onPickBgmFile
      ? onPickBgmFile()
      : window.muxi.pickFile("选择配乐文件", ["mp3", "wav", "m4a", "aac", "flac"]);
    void Promise.resolve(picker)
      .then((path) => { if (path) update({ bgmFilePath: path }); })
      .catch((err: unknown) => setSaveError(`配乐选择失败：${toSafeUiError(err).safeMessage}`))
      .finally(() => setPickBusy(false));
  };

  const controlDisabled = Boolean(disabledReason);
  return (
    <section className="packaging-bar" aria-label="全局包装条">
      <div className="flex items-center gap-2 shrink-0">
        <strong>全局包装</strong>
        <span className="text-[10.5px] px-2 py-0.5 rounded-full" title="包装只作用于 MP4 导出，剪映草稿保留母本">
          作用于全部 {count} 条 MP4 导出，剪映草稿保持母本无损
        </span>
      </div>
      <label title="整批去重强度">
        <span>去重</span>
        <select value={config.dedupIntensity} disabled={controlDisabled} title={disabledReason ?? "整批去重强度"} onChange={(event) => update({ dedupIntensity: event.target.value as SeriesPackagingConfigDto["dedupIntensity"] })}>
          {dedupOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label title="3 秒开场花字">
        <input type="checkbox" checked={config.enableHookTitleBanner} disabled={controlDisabled} title={disabledReason ?? "开关 3 秒开场花字"} onChange={(event) => update({ enableHookTitleBanner: event.target.checked })} />
        <span>3 秒开场花字</span>
      </label>
      <label title={controlDisabled ? disabledReason : !config.enableHookTitleBanner ? "请先开启 3 秒开场花字" : "开场花字样式"}><span>样式</span><select value={config.hookTitleStyle} disabled={controlDisabled || !config.enableHookTitleBanner} title={controlDisabled ? disabledReason : !config.enableHookTitleBanner ? "请先开启 3 秒开场花字" : "开场花字样式"} onChange={(event) => update({ hookTitleStyle: event.target.value as SeriesPackagingConfigDto["hookTitleStyle"] })}>{hookOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label title={disabledReason ?? "烧录字幕样式"}><span>字幕</span><select value={config.subtitleBurnInStyle} disabled={controlDisabled} title={disabledReason ?? "烧录字幕样式"} onChange={(event) => update({ subtitleBurnInStyle: event.target.value as SeriesPackagingConfigDto["subtitleBurnInStyle"] })}>{subtitleOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <div className="flex flex-wrap items-center gap-1.5 min-w-0" role="group" aria-label="配乐">
        <span>配乐</span>
        <button type="button" className="ios-btn-glass px-2 py-1 rounded-full" disabled={controlDisabled || pickBusy} title={disabledReason ?? "选择配乐文件"} onClick={pickBgm}>{pickBusy ? "选择中…" : config.bgmFilePath ? "更换文件" : "选择文件"}</button>
        {config.bgmFilePath && <span className="max-w-[190px] truncate text-[10.5px]" title={config.bgmFilePath}>{config.bgmFilePath}</span>}
        {config.bgmFilePath && <button type="button" className="ios-btn-glass px-2 py-1 rounded-full" disabled={controlDisabled} title={disabledReason ?? "清空配乐"} onClick={() => update({ bgmFilePath: null })}>清空</button>}
        <input type="range" min={SERIES_BGM_VOLUME_DB.min} max={SERIES_BGM_VOLUME_DB.max} step="1" value={config.bgmVolumeDb} disabled={controlDisabled} title={disabledReason ?? "配乐音量范围 -36 到 6 dB"} aria-label="配乐音量 dB" onChange={(event) => update({ bgmVolumeDb: Number(event.target.value) })} />
        <output className="tabular-nums" aria-label="配乐音量读数">{config.bgmVolumeDb > 0 ? "+" : ""}{config.bgmVolumeDb} dB</output>
      </div>
      <label title={disabledReason ?? "安全区参考平台"}><span>安全区</span><select value={config.safeZonePlatform} disabled={controlDisabled} title={disabledReason ?? "安全区参考平台"} onChange={(event) => update({ safeZonePlatform: event.target.value as SeriesPackagingConfigDto["safeZonePlatform"] })}>{safeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <span className="text-[10.5px] break-words" role="status" title={summary.summary}>{summary.summary}</span>
      {saving && <span className="text-[10.5px]" role="status">保存中…</span>}
      {saveError && <span className="tone-danger text-[10.5px] break-words" role="alert">{saveError}</span>}
      {disabledReason && <span className="tone-warn text-[10.5px] break-words" role="status">{disabledReason}</span>}
      <span className="sr-only">可选安全区平台：{SAFE_ZONE_PLATFORMS.join("、")}</span>
    </section>
  );
}
