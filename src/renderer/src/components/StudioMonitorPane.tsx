import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Loader2, Lock, Play, Radio, Unlock, Volume2, Wrench } from "lucide-react";
import type {
  CutPlanSessionDto,
  CutRowDto,
  PreviewClipVideoResultDto,
  SeriesPackagingConfigDto,
} from "../../../shared/duanju-ipc";
import {
  DEFAULT_SERIES_PACKAGING_CONFIG,
  SAFE_ZONE_PROFILES,
  normalizeSeriesPackagingConfig,
  summarizeSeriesPackaging,
  type SafeZonePlatform,
} from "../../../shared/studio-presets";
import { toSafeUiError } from "../../../shared/ui-error";
import { fmtTimecode } from "./AppleUi";

export type InlinePreviewValue = PreviewClipVideoResultDto | string;

export interface StudioMonitorPaneProps {
  session: CutPlanSessionDto;
  row?: CutRowDto | null;
  highlightedNo?: number;
  packaging?: Partial<SeriesPackagingConfigDto> | null;
  packagingConfig?: Partial<SeriesPackagingConfigDto> | null;
  locked?: boolean;
  inlineVideoPreview?: InlinePreviewValue | null;
  loadingInlineVideo?: boolean;
  onPlayInlineVideo?: (clipNo: number, part: "open" | "end") => Promise<InlinePreviewValue | void> | InlinePreviewValue | void;
  onClearInlineVideo?: () => void;
  onSafeZonePlatformChange?: (platform: SafeZonePlatform) => void;
  onListen?: (part: "open" | "end") => void;
  onNudge?: (target: "start" | "end", direction: -1 | 1) => void;
  onSwapEnding?: () => void;
  onToggleLock?: () => void;
  onRepair?: () => void;
  onExportSingleMp4?: () => void;
  disabledReason?: string;
  repairDisabledReason?: string;
}

function asPreviewUrl(value: InlinePreviewValue | null | undefined): string | null {
  return typeof value === "string" ? value : value?.videoDataUrl ?? null;
}

function safePreviewLabel(value: InlinePreviewValue | null | undefined): string {
  return typeof value === "string" ? "内嵌试看" : value?.label ?? "内嵌试看";
}

export function StudioMonitorPane({
  session,
  row,
  highlightedNo,
  packaging,
  packagingConfig,
  locked = false,
  inlineVideoPreview,
  loadingInlineVideo = false,
  onPlayInlineVideo,
  onClearInlineVideo,
  onSafeZonePlatformChange,
  onListen,
  onNudge,
  onSwapEnding,
  onToggleLock,
  onRepair,
  onExportSingleMp4,
  disabledReason,
  repairDisabledReason,
}: StudioMonitorPaneProps) {
  const selectedRow = row ?? session.rows.find((item) => item.no === highlightedNo) ?? session.rows[0] ?? null;
  row = selectedRow;
  packaging = packaging ?? packagingConfig;
  const [internalPreview, setInternalPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [internalLoading, setInternalLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [coverPart, setCoverPart] = useState<"open" | "end">("open");
  const [localSafeZone, setLocalSafeZone] = useState<SafeZonePlatform>(() => normalizeSeriesPackagingConfig(packaging ?? session.packaging).safeZonePlatform);
  const requestId = useRef(0);
  const previousSelection = useRef<{ sessionId: string; clipNo: number | null } | null>(null);
  const config = normalizeSeriesPackagingConfig(packaging ?? session.packaging ?? DEFAULT_SERIES_PACKAGING_CONFIG);
  const selectedSafeZone = onSafeZonePlatformChange ? config.safeZonePlatform : localSafeZone;
  const profile = SAFE_ZONE_PROFILES[selectedSafeZone];
  const isLandscape = session.inspection.dominantWidth > session.inspection.dominantHeight;
  const thumb = coverPart === "open"
    ? row?.openThumbDataUrl || row?.endThumbDataUrl || null
    : row?.endThumbDataUrl || row?.openThumbDataUrl || null;
  const previewUrl = asPreviewUrl(inlineVideoPreview ?? internalPreview);
  const previewLabel = safePreviewLabel(inlineVideoPreview ?? internalPreview);
  const videoBusy = loadingInlineVideo || internalLoading;
  const actionReason = disabledReason ?? (!row ? "请先选择一条成片" : undefined);
  const lockReason = actionReason ?? (!onToggleLock ? "未接入锁定回调" : undefined);
  const repairReason = actionReason ?? repairDisabledReason ?? (!onRepair ? "未接入修复回调" : undefined);
  const safeVars = {
    "--studio-safe-top": `${profile.topPct}%`,
    "--studio-safe-right": `${profile.rightPct}%`,
    "--studio-safe-bottom": `${profile.bottomPct}%`,
    "--studio-band-start": `${profile.subtitleYRangePct[0]}%`,
    "--studio-band-end": `${profile.subtitleYRangePct[1]}%`,
  } as CSSProperties;
  const title = row?.title || row?.openText || "等待选择切片";
  const subtitle = row?.openText || row?.endText || "暂无台词";
  const titleStyle = config.hookTitleStyle;
  const subtitleStyle = config.subtitleBurnInStyle === "off" ? "clean_white" : config.subtitleBurnInStyle;
  const summary = summarizeSeriesPackaging(config);

  useEffect(() => {
    const nextSelection = { sessionId: session.sessionId, clipNo: row?.no ?? null };
    const previous = previousSelection.current;
    previousSelection.current = nextSelection;
    if (!previous || (previous.sessionId === nextSelection.sessionId && previous.clipNo === nextSelection.clipNo)) return;
    requestId.current += 1;
    setInternalPreview(null);
    setErrorMessage(null);
    setInternalLoading(false);
    setCoverPart("open");
    setLocalSafeZone(config.safeZonePlatform);
    onClearInlineVideo?.();
  }, [row?.no, session.sessionId]);

  useEffect(() => setLocalSafeZone(config.safeZonePlatform), [config.safeZonePlatform]);

  const playInline = (part: "open" | "end") => {
    if (!row || actionReason || videoBusy) return;
    setErrorMessage(null);
    if (onPlayInlineVideo) {
      const current = ++requestId.current;
      void Promise.resolve(onPlayInlineVideo(row.no, part))
        .then((result) => {
          if (current === requestId.current && result) {
            setInternalPreview(typeof result === "string" ? { videoDataUrl: result, durationSec: 5, label: "内嵌试看", width: 0, height: 0 } : result);
          }
        })
        .catch((err: unknown) => {
          if (current === requestId.current) setErrorMessage(toSafeUiError(err).safeMessage);
        });
      return;
    }
    const current = ++requestId.current;
    setInternalLoading(true);
    try {
      void window.muxi.previewClipVideo({ sessionId: session.sessionId, clipNo: row.no, part })
        .then((result) => {
          if (current === requestId.current) setInternalPreview(result);
        })
        .catch((err: unknown) => {
          if (current === requestId.current) setErrorMessage(toSafeUiError(err).safeMessage);
        })
        .finally(() => {
          if (current === requestId.current) setInternalLoading(false);
        });
    } catch (err: unknown) {
      setErrorMessage(toSafeUiError(err).safeMessage);
      setInternalLoading(false);
    }
  };

  const clearInline = () => {
    requestId.current += 1;
    setInternalPreview(null);
    setInternalLoading(false);
    onClearInlineVideo?.();
  };

  return (
    <section className="studio-monitor-stage" aria-label="监看预览">
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <Radio size={14} className="shrink-0" />
          <strong className="truncate">监看预览</strong>
          {row && <span className="studio-timecode">#{String(row.no).padStart(2, "0")} · {fmtTimecode(row.startAbsSec)}–{fmtTimecode(row.endAbsSec)}</span>}
        </div>
        <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full" title={summary.summary}>
          {summary.summary}
        </span>
      </div>

      <div className="studio-phone-frame" data-orientation={isLandscape ? "landscape" : "portrait"} data-safezone={selectedSafeZone} style={safeVars}>
        {previewUrl ? (
          <video src={previewUrl} aria-label={previewLabel} autoPlay loop muted playsInline />
        ) : thumb ? (
          <img src={thumb} alt={row ? `第 ${row.no} 条${coverPart === "open" ? "开头" : "结尾"}画面` : "当前切片画面"} />
        ) : (
          <div className="absolute inset-0 grid place-items-center p-5 text-center text-[12px]" style={{ color: "var(--ios-label-3)" }}>
            暂无高清封面，选择一条切片后即可监看
          </div>
        )}
        {profile.id !== "off" && (
          <div className="studio-safezone-hud" aria-hidden="true">
            <span data-zone="top">{profile.labels.top}</span>
            <span data-zone="bottom">{profile.labels.bottom}</span>
            <span data-zone="right">{profile.labels.right}</span>
            <span className="absolute inset-x-2 bottom-1 text-center text-[9px]">仅监看参考，导出不含参考线</span>
          </div>
        )}
        {config.enableHookTitleBanner && row && <div className="studio-live-banner" data-style={titleStyle}>{title}</div>}
        {config.subtitleBurnInStyle !== "off" && row && <div className="studio-live-subtitle" data-style={subtitleStyle}>{subtitle}</div>}
        {row && <span className="studio-timecode absolute left-2 bottom-2 z-[4]">{fmtTimecode(row.startAbsSec)} / {fmtTimecode(row.endAbsSec)}</span>}
        {videoBusy && <div className="absolute inset-0 z-[5] grid place-items-center bg-black/35"><Loader2 size={22} className="animate-spin text-white" /></div>}
      </div>

      <div className="studio-monitor-controls" aria-label="监看控制">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0" role="group" aria-label="安全区参考平台">
          <span className="text-[10.5px]">安全区</span>
          {(Object.keys(SAFE_ZONE_PROFILES) as SafeZonePlatform[]).map((platform) => (
            <button
              key={platform}
              type="button"
              className="ios-btn-glass ios-press px-2 py-1 rounded-full text-[10.5px]"
              aria-pressed={selectedSafeZone === platform}
              onClick={() => {
                setLocalSafeZone(platform);
                onSafeZonePlatformChange?.(platform);
              }}
            >
              {SAFE_ZONE_PROFILES[platform].label}
            </button>
          ))}
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full text-[10.5px]" aria-pressed={coverPart === "open"} onClick={() => setCoverPart("open")}>开头封面</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full text-[10.5px]" aria-pressed={coverPart === "end"} onClick={() => setCoverPart("end")}>结尾封面</button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason) || videoBusy} title={actionReason ?? (videoBusy ? "正在加载内嵌试看，请稍候" : "播开头 5 秒")} onClick={() => playInline("open")}>
            <Play size={10} /> 播开头 5s
          </button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason) || videoBusy} title={actionReason ?? (videoBusy ? "正在加载内嵌试看，请稍候" : "播结尾 5 秒")} onClick={() => playInline("end")}>
            <Play size={10} /> 播结尾 5s
          </button>
          {previewUrl && <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" onClick={clearInline}>停止内嵌试看</button>}
          {errorMessage && <span role="status" className="tone-danger text-[11px] break-words">{errorMessage}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason)} title={actionReason ?? "试听开头"} onClick={() => onListen?.("open")}><Volume2 size={10} /> 听开头</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason)} title={actionReason ?? "试听结尾"} onClick={() => onListen?.("end")}><Volume2 size={10} /> 听结尾</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason)} title={actionReason ?? "跳到前一句"} onClick={() => onNudge?.("start", -1)}>前一句</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason)} title={actionReason ?? "跳到后一句"} onClick={() => onNudge?.("end", 1)}>后一句</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason) || !onSwapEnding} title={onSwapEnding ? actionReason ?? "换悬念尾" : "未接入换悬念尾回调"} onClick={() => onSwapEnding?.()}>换悬念尾</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(lockReason)} title={lockReason} onClick={() => onToggleLock?.()}>{locked ? <Unlock size={10} /> : <Lock size={10} />} {locked ? "解锁" : "锁定"}</button>
          <button type="button" className="ios-btn-glass ios-press px-2 py-1 rounded-full" disabled={Boolean(repairReason)} title={repairReason} onClick={() => onRepair?.()}><Wrench size={10} /> 一键修复</button>
          <button type="button" className="ios-btn-primary ios-press px-2 py-1 rounded-full" disabled={Boolean(actionReason) || !onExportSingleMp4} title={onExportSingleMp4 ? actionReason ?? "单条试导 MP4" : "未接入单条试导回调"} onClick={() => onExportSingleMp4?.()}>单条试导 MP4</button>
        </div>
      </div>
      {(actionReason || lockReason || repairReason) && <p role="status" className="tone-warn text-[10.5px] break-words">{actionReason || lockReason || repairReason}</p>}
      <p className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>当前选中第 {highlightedNo ?? row?.no ?? "—"} 条。花字与字幕仅为实时包装预览。</p>
    </section>
  );
}
