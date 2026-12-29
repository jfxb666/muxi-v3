import { toSafeUiError } from "../../../shared/ui-error";
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  Cpu,
  Eye,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";
import { getScenarioPreset, summarizeSeriesPackaging } from "../../../shared/duanju-ipc";
import type {
  AnalysisMode,
  EnvironmentStatusDto,
  InputInspectionDto,
  OverlayPreviewDto,
  PacingStrategy,
  ScenarioPresetId,
  SeriesBatchFolderItemDto,
  SeriesPackagingConfigDto,
  ThinkingDepth,
  VisionQualityMode,
} from "../../../shared/duanju-ipc";
import { AppleSegmentedControl, AppleSwitch, fmtMinSec } from "./AppleUi";
import type { ToastTone } from "./ToastHost";
import { buildStep1Issues, DisabledReasonHint, GateBlockerBanner } from "./GateBlockerBanner";
import { ProductionModeSwitch, Step1AdvancedSettings, useStep1Mode } from "./WorkflowShell";
import { ScenarioPresetSelector } from "./ScenarioPresetSelector";

export type DurationPresetKey = "120-240" | "180-300" | "240-360" | "custom";

interface Step1InputsProps {
  activePresetId?: ScenarioPresetId | null;
  onApplyScenarioPreset?: (presetId: ScenarioPresetId) => void;
  packagingConfig?: SeriesPackagingConfigDto;
  env: EnvironmentStatusDto | null;
  episodesDir: string;
  setEpisodesDir: (v: string) => void;
  customDramaTitle: string;
  setCustomDramaTitle: (v: string) => void;
  templatePngPath: string;
  setTemplatePngPath: (v: string) => void;
  enableTemplate: boolean;
  setEnableTemplate: (v: boolean) => void;
  outrosDir: string;
  setOutrosDir: (v: string) => void;
  enableOutro: boolean;
  setEnableOutro: (v: boolean) => void;
  clipCount: number;
  setClipCount: (n: number) => void;
  minDurationMin: number;
  setMinDurationMin: (m: number) => void;
  maxDurationMin: number;
  setMaxDurationMin: (m: number) => void;
  analysisMode: AnalysisMode;
  setAnalysisMode: (m: AnalysisMode) => void;
  thinkingDepth: ThinkingDepth;
  setThinkingDepth: (d: ThinkingDepth) => void;
  visionQuality: VisionQualityMode;
  setVisionQuality: (q: VisionQualityMode) => void;
  pacingStrategy: PacingStrategy;
  setPacingStrategy: (p: PacingStrategy) => void;
  inspection: InputInspectionDto | null;
  inspecting: boolean;
  overlayPreview: OverlayPreviewDto | null;
  previewingOverlay: boolean;
  busyLabel: string | null;
  onInspect: (epDir: string, outDir: string, useOutro: boolean) => Promise<void>;
  onPreviewOverlay: (pngPath: string) => Promise<void>;
  onClearOverlay: () => void;
  onPickEpisodesDir: () => Promise<void>;
  onPickTemplatePng: () => Promise<void>;
  onPickOutrosDir: () => Promise<void>;
  onCreateDemo: () => Promise<void>;
  onGeneratePlan: () => Promise<void>;
  onEnqueueSeriesBatch?: (items: SeriesBatchFolderItemDto[]) => Promise<void>;
  onOpenSettings: () => void;
  onOpenEnvSetup?: () => void;
  onToast?: (message: string, tone?: ToastTone) => void;
}

type DropSlot = "episodes" | "template" | "outros" | null;
type BatchFailure = { folderPath: string; title: string; error: string };

function extractDroppedPath(e: DragEvent): string | null {
  const file = e.dataTransfer.files?.[0];
  if (!file) return null;
  const resolved = window.muxi.getPathForFile?.(file);
  return resolved && resolved.trim() ? resolved.trim() : null;
}

function getDurationPresetKey(minMin: number, maxMin: number): DurationPresetKey {
  if (Math.abs(minMin - 2) < 0.01 && Math.abs(maxMin - 4) < 0.01) return "120-240";
  if (Math.abs(minMin - 3) < 0.01 && Math.abs(maxMin - 5) < 0.01) return "180-300";
  if (Math.abs(minMin - 4) < 0.01 && Math.abs(maxMin - 6) < 0.01) return "240-360";
  return "custom";
}

function revealSetting(input: HTMLInputElement | null) {
  const panel = input?.closest("details");
  if (panel) panel.open = true;
  input?.focus();
}

export function Step1Inputs({
  activePresetId,
  onApplyScenarioPreset,
  packagingConfig,
  env,
  episodesDir,
  setEpisodesDir,
  customDramaTitle,
  setCustomDramaTitle,
  templatePngPath,
  setTemplatePngPath,
  enableTemplate,
  setEnableTemplate,
  outrosDir,
  setOutrosDir,
  enableOutro,
  setEnableOutro,
  clipCount,
  setClipCount,
  minDurationMin,
  setMinDurationMin,
  maxDurationMin,
  setMaxDurationMin,
  analysisMode,
  setAnalysisMode,
  thinkingDepth,
  setThinkingDepth,
  visionQuality,
  setVisionQuality,
  pacingStrategy,
  setPacingStrategy,
  inspection,
  inspecting,
  overlayPreview,
  previewingOverlay,
  busyLabel,
  onInspect,
  onPreviewOverlay,
  onClearOverlay,
  onPickEpisodesDir,
  onPickTemplatePng,
  onPickOutrosDir,
  onCreateDemo,
  onGeneratePlan,
  onEnqueueSeriesBatch,
  onOpenSettings,
  onOpenEnvSetup,
  onToast,
}: Step1InputsProps) {
  const mode = useStep1Mode();
  const [localPresetId, setLocalPresetId] = useState<ScenarioPresetId | null>(null);
  const preset = getScenarioPreset(activePresetId === undefined ? localPresetId : activePresetId);
  const applyPreset = (id: ScenarioPresetId) => {
    if (activePresetId === undefined) setLocalPresetId(id);
    if (onApplyScenarioPreset) return onApplyScenarioPreset(id);
    const { series } = getScenarioPreset(id);
    setClipCount(series.clipCount);
    setMinDurationMin(series.minDurationMin);
    setMaxDurationMin(series.maxDurationMin);
    setPacingStrategy(series.pacingStrategy);
  };
  const reasonId = useId();
  const templateRef = useRef<HTMLInputElement>(null);
  const outroRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState<DropSlot>(null);
  const [batchFolders, setBatchFolders] = useState<SeriesBatchFolderItemDto[]>([]);
  const [selectedBatchPaths, setSelectedBatchPaths] = useState<string[]>([]);
  const [enqueuedBatchPaths, setEnqueuedBatchPaths] = useState<string[]>([]);
  const [batchFailures, setBatchFailures] = useState<BatchFailure[]>([]);
  const [scanningBatch, setScanningBatch] = useState(false);
  const [enqueuingBatch, setEnqueuingBatch] = useState(false);
  const [enqueueProgress, setEnqueueProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchResult, setBatchResult] = useState<string | null>(null);

  const handleScanSeriesBatch = async () => {
    setScanningBatch(true);
    try {
      const root = await window.muxi.pickDirectory("选择包含多部短剧子文件夹的总素材目录");
      if (!root) return;
      const items = await window.muxi.scanSeriesBatchRoot(root);
      setBatchFolders(items);
      setSelectedBatchPaths(items.map((x) => x.folderPath));
      setEnqueuedBatchPaths([]);
      setBatchFailures([]);
      setBatchResult(null);
      setEnqueueProgress(null);
      if (items.length === 0) {
        onToast?.("该目录下未发现含 2 集以上视频的短剧子文件夹", "warn");
      } else {
        onToast?.(`扫描到 ${items.length} 部原片短剧，可勾选后一键批量入队`, "info");
      }
    } catch (err) {
      onToast?.(`扫描短剧目录失败：${toSafeUiError(err).safeMessage}`, "warn");
    } finally {
      setScanningBatch(false);
    }
  };

  const handleEnqueueSeriesBatch = async () => {
    const targets = batchFolders.filter((f) => selectedBatchPaths.includes(f.folderPath));
    if (targets.length === 0) return;
    setEnqueuingBatch(true);
    setBatchResult(null);
    setEnqueueProgress({ done: 0, total: targets.length });
    const succeeded: string[] = [];
    const failed: BatchFailure[] = [];
    try {
      if (onEnqueueSeriesBatch) {
        for (const item of targets) {
          try {
            await onEnqueueSeriesBatch([item]);
            succeeded.push(item.folderPath);
            setEnqueuedBatchPaths((prev) => [...prev, item.folderPath]);
          } catch (err) {
            failed.push({
              folderPath: item.folderPath,
              title: item.dramaTitle,
              error: toSafeUiError(err).safeMessage,
            });
          }
          setEnqueueProgress({ done: succeeded.length + failed.length, total: targets.length });
        }
      } else {
        for (const item of targets) {
          try {
            await window.muxi.enqueuePlanJob({
              episodesDir: item.folderPath,
              customDramaTitle: item.dramaTitle,
              templatePngPath: enableTemplate ? item.detectedTemplatePng || templatePngPath || null : null,
              outrosDir: enableOutro ? outrosDir || null : null,
              enableTemplate: enableTemplate && Boolean(item.detectedTemplatePng || templatePngPath),
              enableOutro,
              clipCount,
              minDurationSec: Math.round(minDurationMin * 60),
              maxDurationSec: Math.round(maxDurationMin * 60),
              useAiEnhancement: analysisMode !== "local_offline",
              analysisMode,
              thinkingDepth,
              visionQuality,
              pacingStrategy,
              ...(preset && { scenarioPresetId: preset.id }),
              ...(packagingConfig && { packaging: packagingConfig }),
            });
            succeeded.push(item.folderPath);
            setEnqueuedBatchPaths((prev) => [...prev, item.folderPath]);
          } catch (err) {
            failed.push({
              folderPath: item.folderPath,
              title: item.dramaTitle,
              error: toSafeUiError(err).safeMessage,
            });
          }
          setEnqueueProgress({ done: succeeded.length + failed.length, total: targets.length });
        }
      }
      setBatchFailures(failed);
      setSelectedBatchPaths((prev) => prev.filter((p) => !succeeded.includes(p)));
      const summary =
        `批量入队完成：成功 ${succeeded.length}/${targets.length} 部，失败 ${failed.length} 部。` +
        (failed.length > 0 ? `失败明细：${failed.map((f) => `《${f.title}》：${f.error}`).join("；")}。` : "") +
        "成功项已移出待入队选择，失败项保留勾选可重试；右下角任务坞查看进度。";
      setBatchResult(summary);
      onToast?.(
        `已将 ${succeeded.length} 部原片短剧压入后台并发队列${failed.length > 0 ? `（${failed.length} 部失败，已保留可重试）` : ""}`,
        failed.length > 0 ? "warn" : "success",
      );
    } finally {
      setEnqueuingBatch(false);
      setEnqueueProgress(null);
    }
  };
  const isCustomClipCount = clipCount !== 10 && clipCount !== 15 && clipCount !== 20;
  const durationKey = getDurationPresetKey(minDurationMin, maxDurationMin);
  const isCustomDuration = durationKey === "custom";

  const modelCanSee =
    Boolean(env?.aiConfigured) &&
    (env?.aiVisionVerified === true ||
      (env?.aiVisionVerified !== false &&
        (env?.aiCapability === "video_native" || env?.aiCapability === "vision_frames")));

  const resolvedEffectiveMode: "vision_direct" | "text_ai" | "local_offline" =
    analysisMode === "local_offline" || !env?.aiConfigured
      ? "local_offline"
      : analysisMode === "vision_direct"
      ? "vision_direct"
      : analysisMode === "text_ai"
      ? "text_ai"
      : modelCanSee
      ? "vision_direct"
      : "text_ai";

  const bindDrop = (slot: Exclude<DropSlot, null>, onPath: (p: string) => void) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragOver !== slot) setDragOver(slot);
    },
    onDragLeave: (e: DragEvent) => {
      e.preventDefault();
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setDragOver((cur) => (cur === slot ? null : cur));
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(null);
      const p = extractDroppedPath(e);
      if (p) onPath(p);
    },
  });

  const engineExplanation =
    resolvedEffectiveMode === "vision_direct"
      ? visionQuality === "director"
        ? `导演高清精看（免 OCR）· ${env?.aiModel} 分批 320p 精读字幕 + 自动识剧名 + 二次切点画面复核 + 静音卡点`
        : `省流快速看片（免 OCR）· ${env?.aiModel} 单次全剧分镜概览选点 + 本地 20ms 静音卡点`
      : resolvedEffectiveMode === "text_ai"
      ? `文本 AI 选点（${thinkingDepth === "deep" ? "两阶段导演深度思考" : "快速单轮"}）· 多语字幕 + ${env?.aiModel} 质量打分 + 本地静音卡点`
      : "离线本地引擎（免 Key）· 本地多语字幕/人声包络 + 句尾静音卡点";

  const pacingLabel =
    pacingStrategy === "front_70_30"
      ? "黄金前段 7:3"
      : pacingStrategy === "front_60_40"
      ? "前段加权 6:4"
      : "全剧均匀";

  const engineLabel = resolvedEffectiveMode === "vision_direct" ? "视觉直看"
    : resolvedEffectiveMode === "text_ai" ? "文本分析" : "离线排片";
  const summaryParts: string[] = [];
  if (inspection) {
    summaryParts.push(
      `${inspection.episodes.length} 集原片（${fmtMinSec(inspection.totalDurationSec)}）`,
    );
  }
  summaryParts.push(
    !enableTemplate ? "不加模板" : !templatePngPath.trim() ? "未选模板"
      : previewingOverlay ? "模板检查中" : overlayPreview ? "已预览模板" : "模板待检查",
  );
  summaryParts.push(!enableOutro ? "不接片尾" : !outrosDir.trim() ? "未选片尾"
    : inspection?.outros.length ? `${inspection.outros.length} 条片尾轮换` : "片尾待检查");

  const issues = buildStep1Issues({
    workflow: "series", sourceDir: episodesDir, enableTemplate, templatePngPath, enableOutro,
    outroPaths: [outrosDir], env, skipSubtitles: resolvedEffectiveMode === "vision_direct", busyLabel,
    onPickSource: onPickEpisodesDir, onShowTemplate: () => revealSetting(templateRef.current),
    onShowOutro: () => revealSetting(outroRef.current), onOpenEnvSetup,
  });
  const blockedReason = issues.find((issue) => issue.severity === "blocker")?.reason;
  const batchReason = enqueuingBatch ? "正在逐部加入队列" : selectedBatchPaths.length ? undefined : "请先勾选要入队的短剧";

  return (
    <div className="workflow-inputs space-y-4 ios-page-enter">
      <div className="input-section-title">
        <h2><span>01</span>放入短剧素材，一键自动成片</h2>
        <ProductionModeSwitch {...mode} />
      </div>

      <ScenarioPresetSelector workflow="series" activePresetId={preset?.id} onSelect={applyPreset} />

      <section
        aria-busy={inspecting}
        {...bindDrop("episodes", (p) => {
          setEpisodesDir(p);
          void onInspect(p, outrosDir, enableOutro);
        })}
        className={`relative ios-card muxi-surface muxi-surface-interactive p-4 space-y-3 ${
          dragOver === "episodes" ? "ios-card-drop-active" : ""
        }`}
        style={{
          borderColor: inspection ? "var(--ios-green-border)" : undefined,
        }}
      >
        {dragOver === "episodes" && (
          <div
            className="pointer-events-none absolute inset-0 z-20 rounded-[22px] flex flex-col items-center justify-center gap-1.5 backdrop-blur-sm"
            style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
          >
            <Upload size={24} />
            <span className="text-[13px] font-semibold">松开即可导入原片文件夹</span>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Film size={17} aria-hidden="true" />
            <h2 className="text-[15px] font-semibold">短剧分集原片文件夹</h2>
            <span className={`muxi-badge ${inspection ? "muxi-badge-green" : "muxi-badge-blue"}`}>
              {inspecting ? "正在检查" : inspection ? "已识别" : "必填"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onCreateDemo()}
            disabled={Boolean(busyLabel)}
            title={busyLabel || "填入 4 集演示短剧、模板和片尾"}
            aria-describedby={busyLabel ? reasonId : undefined}
            className="ios-btn-glass ios-press flex items-center gap-1.5 px-3 py-1.5 text-[12px]"
          >
            <Play size={12} fill="currentColor" aria-hidden="true" />
            一键填入演示短剧素材
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-[1_1_260px]">
            <input
              type="text"
              aria-label="短剧分集原片文件夹"
              value={episodesDir}
              title={episodesDir}
              onChange={(e) => setEpisodesDir(e.target.value)}
              onBlur={() =>
                episodesDir.trim() && void onInspect(episodesDir, outrosDir, enableOutro)
              }
              placeholder="拖入或粘贴，如 D:\原素材\婚礼换新娘"
              className="ios-input w-full pl-3.5 pr-9 py-2.5 text-[12px] select-text"
            />
            {episodesDir && (
              <button
                type="button"
                onClick={() => {
                  setEpisodesDir("");
                  void onInspect("", outrosDir, enableOutro);
                }}
                title="清空原片目录"
                aria-label="清空原片目录"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center ios-press"
                style={{
                  background: "var(--ios-separator-strong)",
                  color: "var(--ios-card-solid)",
                }}
              >
                <X size={11} strokeWidth={2.5} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => void onPickEpisodesDir()}
            className="ios-btn-tinted ios-press px-4 py-2.5 text-[13px] font-semibold flex items-center justify-center gap-2"
          >
            <FolderOpen size={15} />
            <span>选择原片文件夹</span>
          </button>
        </div>
        {inspecting && (
          <div
            className="text-[12px] flex items-center gap-1.5 px-1"
            style={{ color: "var(--ios-blue-text)" }}
          >
            <Loader2 size={13} className="animate-spin" />
            <span>正在盘点集数与总时长…</span>
          </div>
        )}

        {inspection && !inspecting && (
          <div
            className="rounded-2xl p-3 text-[12px] space-y-1 min-h-[76px] flex flex-col justify-center"
            style={{
              background: "var(--ios-green-tint)",
              border: "1px solid var(--ios-green-border)",
            }}
          >
            <div
              className="font-semibold flex items-center gap-1.5 tabular-nums"
              style={{ color: "var(--ios-green-text)" }}
            >
              <CheckCircle2 size={14} className="shrink-0" />
              <span className="truncate">
                已识别 {inspection.episodes.length} 集 · 总长{" "}
                {fmtMinSec(inspection.totalDurationSec)}
              </span>
            </div>
            <div className="tabular-nums text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
              画幅 {inspection.dominantWidth}×{inspection.dominantHeight} @{" "}
              {inspection.dominantFps}fps
            </div>
            {inspection.missingEpisodes.length > 0 && (
              <div className="text-[11.5px]" style={{ color: "var(--ios-orange-text)" }}>
                提示：缺第 {inspection.missingEpisodes.slice(0, 6).join(", ")} 集序号
              </div>
            )}
          </div>
        )}
      </section>

      <div className="input-section-title">
        <h2><span>02</span>设定排片参数</h2>
        <span>目标 {clipCount} 条 · 每条 {minDurationMin}–{maxDurationMin} 分钟</span>
      </div>
      <section className="ios-grouped">
        <div className="px-5 py-3.5 flex flex-wrap items-end justify-between gap-x-5 gap-y-3">
          {/* 生成条数 */}
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              生成条数
            </div>
            <div className="flex items-center gap-2">
              <AppleSegmentedControl
                size="sm"
                ariaLabel="生成条数快捷档位"
                value={isCustomClipCount ? -1 : clipCount}
                onChange={(v) => v > 0 && setClipCount(v)}
                options={[
                  { value: 10, label: "10 条" },
                  { value: 15, label: "15 条" },
                  { value: 20, label: "20 条" },
                ]}
              />
              <label
                className="inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1.5 transition-all cursor-text"
                style={
                  isCustomClipCount
                    ? {
                        background: "var(--ios-blue-tint)",
                        boxShadow: "inset 0 0 0 1.5px var(--ios-blue)",
                        color: "var(--ios-blue-text)",
                      }
                    : {
                        background: "var(--ios-input-bg)",
                        color: "var(--ios-label-2)",
                      }
                }
              >
                <input
                  type="number"
                  min={1}
                  max={40}
                  value={clipCount}
                  aria-label="自定义生成条数"
                  onChange={(e) =>
                    setClipCount(Math.max(1, Math.min(40, Number(e.target.value) || 15)))
                  }
                  className="w-7 bg-transparent p-0 text-right text-[12.5px] font-semibold tabular-nums focus:outline-none"
                />
                <span className="text-[11.5px] font-medium opacity-85">条</span>
              </label>
            </div>
          </div>

          {/* 单条时长快捷档位 */}
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
              单条时长（分钟）
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <AppleSegmentedControl
                size="sm"
                ariaLabel="单条时长快捷档位"
                value={isCustomDuration ? "none" : durationKey}
                onChange={(v) => {
                  if (v === "120-240") {
                    setMinDurationMin(2);
                    setMaxDurationMin(4);
                  } else if (v === "180-300") {
                    setMinDurationMin(3);
                    setMaxDurationMin(5);
                  } else if (v === "240-360") {
                    setMinDurationMin(4);
                    setMaxDurationMin(6);
                  }
                }}
                options={[
                  { value: "120-240", label: "2–4 分" },
                  { value: "180-300", label: "3–5 分" },
                  { value: "240-360", label: "4–6 分" },
                ]}
              />
            </div>
          </div>
        </div>
      </section>

      <Step1AdvancedSettings
        mode={mode.value}
        summary={`${engineLabel} · ${pacingLabel} · 模板${enableTemplate ? "开启" : "关闭"} · 片尾${enableOutro ? "开启" : "关闭"}`}
      >
        <section className="ios-grouped">
          <div className="flex flex-wrap items-end gap-4 px-5 py-4">
            <label className="min-w-0 flex-[1_1_200px] space-y-1.5 text-[12px]">
              <span>自定义剧名</span>
              <input
                type="text"
                value={customDramaTitle}
                onChange={(e) => setCustomDramaTitle(e.target.value)}
                placeholder="剧名（可选，留空由 AI 自动识别）"
                aria-label="自定义剧名"
                className="ios-input w-full px-3.5 py-2 text-[12px] select-text"
              />
            </label>
            <div className="space-y-1.5">
              <div className="text-[12px]">自定义时长（分钟）</div>
              <div
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 transition-all"
                style={
                  isCustomDuration
                    ? {
                        background: "var(--ios-blue-tint)",
                        boxShadow: "inset 0 0 0 1.5px var(--ios-blue)",
                        color: "var(--ios-blue-text)",
                      }
                    : {
                        background: "var(--ios-input-bg)",
                        color: "var(--ios-label-2)",
                      }
                }
                title="可输入小数，例如 1.5 到 3.5 分钟"
              >
                <input
                  type="number"
                  step={0.5}
                  min={0.3}
                  max={25}
                  value={minDurationMin}
                  aria-label="最短时长（分钟）"
                  onChange={(e) => {
                    const nextMin = Math.max(0.3, Math.min(25, Number(e.target.value) || 0.5));
                    setMinDurationMin(nextMin);
                    if (maxDurationMin <= nextMin + 0.2) {
                      setMaxDurationMin(Math.round((nextMin + 1) * 10) / 10);
                    }
                  }}
                  className="w-8 bg-transparent p-0 text-center text-[12.5px] font-semibold tabular-nums focus:outline-none"
                />
                <span className="text-[11px] opacity-60">–</span>
                <input
                  type="number"
                  step={0.5}
                  min={0.5}
                  max={30}
                  value={maxDurationMin}
                  aria-label="最长时长（分钟）"
                  onChange={(e) => {
                    const raw = Number(e.target.value) || minDurationMin + 1;
                    setMaxDurationMin(Math.max(minDurationMin + 0.2, Math.min(30, raw)));
                  }}
                  className="w-8 bg-transparent p-0 text-center text-[12.5px] font-semibold tabular-nums focus:outline-none"
                />
                <span className="text-[11.5px] font-medium opacity-85">分</span>
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
                排片分布
              </div>
              <AppleSegmentedControl<PacingStrategy>
                size="sm"
                ariaLabel="排片分布策略"
                value={pacingStrategy}
                onChange={setPacingStrategy}
                options={[
                  { value: "balanced", label: "全剧均匀" },
                  { value: "front_60_40", label: "前段 6:4" },
                  { value: "front_70_30", label: "前段 7:3" },
                ]}
              />
            </div>
          </div>

          <div className="muxi-divider" />

          {/* 第二行：智能选片分析模式（自动推荐 / 视觉直看免 OCR / 文本深度思考 / 离线本地） */}
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
                  分析模式
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    {
                      id: "auto" as AnalysisMode,
                      label: "自动推荐",
                      icon: Sparkles,
                      requiresAi: false,
                    },
                    {
                      id: "local_offline" as AnalysisMode,
                      label: "离线本地（免 Key）",
                      icon: Cpu,
                      requiresAi: false,
                    },
                    {
                      id: "text_ai" as AnalysisMode,
                      label: "文本深度（OCR+AI）",
                      icon: Brain,
                      requiresAi: true,
                    },
                    {
                      id: "vision_direct" as AnalysisMode,
                      label: "视觉直看（免 OCR）",
                      icon: Eye,
                      requiresAi: true,
                    },
                  ].map((m) => {
                    const Icon = m.icon;
                    const active = analysisMode === m.id;
                    const locked = m.requiresAi && !env?.aiConfigured;
                    return (
                      <button
                        key={m.id}
                        aria-pressed={active}
                        type="button"
                        onClick={() => {
                          if (locked) {
                            onOpenSettings();
                          } else {
                            setAnalysisMode(m.id);
                          }
                        }}
                        className={`ios-press px-3 py-1 rounded-full text-[12px] font-semibold flex items-center gap-1.5 transition-all ${
                          active && (m.id === "vision_direct" || m.id === "auto") && env?.aiConfigured
                            ? "ios-btn-ai"
                            : ""
                        }`}
                        style={
                          active && !(env?.aiConfigured && (m.id === "vision_direct" || m.id === "auto"))
                            ? {
                                background:
                                  m.id === "local_offline" || !env?.aiConfigured
                                    ? "var(--ios-green-tint)"
                                    : "var(--ios-blue-tint)",
                                color:
                                  m.id === "local_offline" || !env?.aiConfigured
                                    ? "var(--ios-green-text)"
                                    : "var(--ios-blue-text)",
                                boxShadow: `inset 0 0 0 1px ${
                                  m.id === "local_offline" || !env?.aiConfigured
                                    ? "var(--ios-green-border)"
                                    : "var(--ios-blue-border)"
                                }`,
                              }
                            : !active
                            ? {
                                background: "var(--ios-inset)",
                                color: locked ? "var(--ios-label-3)" : "var(--ios-label-2)",
                              }
                            : undefined
                        }
                        title={locked ? "点此前往设置配置 API Key 后开启" : m.label}
                      >
                        <Icon size={12} />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="text-[11.5px] truncate" style={{ color: "var(--ios-label-3)" }}>
                {engineExplanation}
              </div>
            </div>

            {/* 视觉直看模式下暴露双档精看切换（省流快速 vs 导演高清精看） */}
            {resolvedEffectiveMode === "vision_direct" && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
                  看片精度
                </span>
                <AppleSegmentedControl<VisionQualityMode>
                  size="sm"
                  ariaLabel="视觉看片精度档位"
                  value={visionQuality}
                  onChange={setVisionQuality}
                  options={[
                    { value: "director", label: "导演高清精看" },
                    { value: "fast", label: "省流快速" },
                  ]}
                />
              </div>
            )}

            {/* 文本 AI 模式下暴露思考深度切换 */}
            {resolvedEffectiveMode === "text_ai" && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>
                  思考深度
                </span>
                <AppleSegmentedControl<ThinkingDepth>
                  size="sm"
                  ariaLabel="AI 思考深度"
                  value={thinkingDepth}
                  onChange={setThinkingDepth}
                  options={[
                    { value: "deep", label: "两阶段深度思考" },
                    { value: "fast", label: "快速单轮" },
                  ]}
                />
              </div>
            )}

            {!env?.aiConfigured && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="ios-btn-ai ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1.5 shrink-0"
              >
                <Sparkles size={12} />
                <span>配 Key 解锁视觉直看 / AI 深度思考</span>
              </button>
            )}
          </div>
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          <section
            {...bindDrop("template", (p) => {
              setEnableTemplate(true);
              setTemplatePngPath(p);
              void onPreviewOverlay(p);
            })}
            className={`relative ios-card muxi-surface muxi-surface-interactive p-5 flex flex-col justify-between gap-4 ${
              dragOver === "template" ? "ios-card-drop-active" : ""
            }`}
            style={{
              borderColor:
                enableTemplate && overlayPreview ? "var(--ios-green-border)" : undefined,
            }}
          >
            {dragOver === "template" && (
              <div
                className="pointer-events-none absolute inset-0 z-20 rounded-[22px] flex flex-col items-center justify-center gap-1.5 backdrop-blur-sm"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                <Upload size={24} />
                <span className="text-[13px] font-semibold">松开即可自动开启模板并去黑边</span>
              </div>
            )}

            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div
                  className="w-10 h-10 ios-squircle ios-icon-cyan flex items-center justify-center transition-opacity"
                  style={{ opacity: enableTemplate ? 1 : 0.48 }}
                >
                  <ImageIcon size={19} />
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className="text-[11px] font-semibold"
                    style={{ color: enableTemplate ? "var(--ios-green-text)" : "var(--ios-label-3)" }}
                  >
                    {enableTemplate ? "已开启" : "已关闭"}
                  </span>
                  <AppleSwitch
                    checked={enableTemplate}
                    onChange={(next) => {
                      setEnableTemplate(next);
                      if (next && templatePngPath.trim() && !overlayPreview) {
                        void onPreviewOverlay(templatePngPath);
                      }
                    }}
                    ariaLabel="启用或关闭 9:16 模板叠加"
                  />
                </div>
              </div>

              <div className="transition-opacity" style={{ opacity: enableTemplate ? 1 : 0.87 }}>
                <h2 className="text-[16px] font-semibold tracking-tight">9:16 剧名角标模板 PNG</h2>
                <p className="text-[12.5px] mt-1 leading-relaxed" style={{ color: "var(--ios-label-3)" }}>
                  {enableTemplate
                    ? "支持黑底或透明 PNG，自动裁除四周灰边并强制外圈 10px 全透明，只盖正片不盖片尾。"
                    : "已关闭模板叠加：本次成片将保持纯净原画面，不添加 Overlay 轨道（随时可开启）。"}
                </p>
              </div>

              <div
                className="space-y-3 transition-opacity"
                style={{ opacity: enableTemplate ? 1 : 0.45 }}
              >
                <div className="relative">
                  <input
                    type="text"
                    aria-label="模板 PNG 路径"
                    value={templatePngPath}
                    ref={templateRef}
                    title={enableTemplate ? templatePngPath : "请先开启模板叠加"}
                    disabled={!enableTemplate}
                    onChange={(e) => setTemplatePngPath(e.target.value)}
                    onBlur={() =>
                      enableTemplate &&
                      templatePngPath.trim() &&
                      void onPreviewOverlay(templatePngPath)
                    }
                    placeholder={enableTemplate ? "拖入或选择 9:16 模板 PNG" : "开启上方开关后可选择模板"}
                    className="ios-input w-full pl-3.5 pr-9 py-2.5 text-[12px] select-text disabled:cursor-not-allowed"
                  />
                  {templatePngPath && enableTemplate && (
                    <button
                      type="button"
                      onClick={onClearOverlay}
                      title="清空模板"
                      aria-label="清空模板"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center ios-press"
                      style={{
                        background: "var(--ios-separator-strong)",
                        color: "var(--ios-card-solid)",
                      }}
                    >
                      <X size={11} strokeWidth={2.5} />
                    </button>
                  )}
                </div>

                {enableTemplate && previewingOverlay && (
                  <div
                    className="text-[12px] flex items-center gap-1.5 px-1"
                    style={{ color: "var(--ios-cyan)" }}
                  >
                    <Loader2 size={13} className="animate-spin" />
                    <span>正在做边缘去黑边像素加固…</span>
                  </div>
                )}

                {enableTemplate && overlayPreview && (
                  <div
                    className="rounded-2xl p-2.5 flex items-center gap-2.5 min-h-[76px]"
                    style={{
                      background: "var(--ios-green-tint)",
                      border: "1px solid var(--ios-green-border)",
                    }}
                  >
                    <img
                      src={overlayPreview.previewDataUrl}
                      alt="去黑边预览"
                      className="w-9 h-[58px] object-cover rounded-[8px] shrink-0 shadow-sm"
                      style={{ border: "1.5px solid var(--ios-separator-strong)" }}
                    />
                    <div className="space-y-1 min-w-0 flex-1">
                      <div
                        className="text-[11.5px] font-semibold leading-tight truncate"
                        style={{ color: "var(--ios-green-text)" }}
                        title={`外圈 10px 透明度 = ${overlayPreview.outer10pxMaxAlpha}（零黑边）`}
                      >
                        ✓ 外圈 10px 透明度 = {overlayPreview.outer10pxMaxAlpha}（零黑边）
                      </div>
                      <div className="text-[11px] leading-snug" style={{ color: "var(--ios-label-2)" }}>
                        {overlayPreview.wasOpaqueBlackBg ? "黑底自动抠图" : "透明边缘清洗"}
                        {(overlayPreview.croppedBorders.right > 0 ||
                          overlayPreview.croppedBorders.left > 0 ||
                          overlayPreview.croppedBorders.top > 0 ||
                          overlayPreview.croppedBorders.bottom > 0) &&
                          ` · 裁灰边 R${overlayPreview.croppedBorders.right}/L${overlayPreview.croppedBorders.left}px`}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void onPickTemplatePng()}
              className="ios-btn-glass ios-press w-full py-2.5 text-[13px] font-semibold flex items-center justify-center gap-2"
            >
              <ImageIcon size={15} />
              <span>{enableTemplate ? "选择模板 PNG" : "开启并选择模板 PNG"}</span>
            </button>
          </section>

          {/* 片尾仅在用户开启后参与排片。 */}
          <section
            {...bindDrop("outros", (p) => {
              setEnableOutro(true);
              setOutrosDir(p);
              if (episodesDir.trim()) void onInspect(episodesDir, p, true);
            })}
            className={`relative ios-card muxi-surface muxi-surface-interactive p-5 flex flex-col justify-between gap-4 ${
              dragOver === "outros" ? "ios-card-drop-active" : ""
            }`}
            style={{
              borderColor:
                enableOutro && inspection && inspection.outros.length > 0
                  ? "var(--ios-green-border)"
                  : undefined,
            }}
          >
            {dragOver === "outros" && (
              <div
                className="pointer-events-none absolute inset-0 z-20 rounded-[22px] flex flex-col items-center justify-center gap-1.5 backdrop-blur-sm"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                <Upload size={24} />
                <span className="text-[13px] font-semibold">松开即可自动开启并导入片尾</span>
              </div>
            )}

            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div
                  className="w-10 h-10 ios-squircle ios-icon-green flex items-center justify-center transition-opacity"
                  style={{ opacity: enableOutro ? 1 : 0.48 }}
                >
                  <Layers size={19} />
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className="text-[11px] font-medium"
                    style={{
                      color: enableOutro ? "var(--ios-green-text)" : "var(--ios-label-3)",
                    }}
                  >
                    {enableOutro ? "已开启" : "已关闭"}
                  </span>
                  <AppleSwitch
                    checked={enableOutro}
                    onChange={(next) => {
                      setEnableOutro(next);
                      if (episodesDir.trim()) {
                        void onInspect(episodesDir, next ? outrosDir : "", next);
                      }
                    }}
                    ariaLabel="启用或关闭竖屏片尾轮换"
                  />
                </div>
              </div>

              <div className="transition-opacity" style={{ opacity: enableOutro ? 1 : 0.87 }}>
                <h2 className="text-[16px] font-semibold tracking-tight">竖屏片尾视频文件夹</h2>
                <p className="text-[12.5px] mt-1 leading-relaxed" style={{ color: "var(--ios-label-3)" }}>
                  {enableOutro
                    ? "放入多条引流片尾 MP4，自动在成片末尾均匀轮换拼接，片尾保持纯净不压模板。"
                    : "已关闭片尾拼接：本次成片仅输出正片本身，绝不私自拼接默认片尾（随时可开启）。"}
                </p>
              </div>

              <div
                className="space-y-3 transition-opacity"
                style={{ opacity: enableOutro ? 1 : 0.45 }}
              >
                <div className="relative">
                  <input
                    type="text"
                    aria-label="片尾目录"
                    value={outrosDir}
                    ref={outroRef}
                    title={enableOutro ? outrosDir : "请先开启片尾轮换"}
                    disabled={!enableOutro}
                    onChange={(e) => setOutrosDir(e.target.value)}
                    onBlur={() =>
                      enableOutro &&
                      episodesDir.trim() &&
                      void onInspect(episodesDir, outrosDir, true)
                    }
                    placeholder={enableOutro ? "拖入或选择片尾文件夹" : "开启上方开关后可选择片尾"}
                    className="ios-input w-full pl-3.5 pr-9 py-2.5 text-[12px] select-text disabled:cursor-not-allowed"
                  />
                  {outrosDir && enableOutro && (
                    <button
                      type="button"
                      onClick={() => {
                        setOutrosDir("");
                        if (episodesDir.trim()) void onInspect(episodesDir, "", enableOutro);
                      }}
                      title="清空片尾"
                      aria-label="清空片尾"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center ios-press"
                      style={{
                        background: "var(--ios-separator-strong)",
                        color: "var(--ios-card-solid)",
                      }}
                    >
                      <X size={11} strokeWidth={2.5} />
                    </button>
                  )}
                </div>

                {enableOutro && inspection && inspection.outros.length > 0 && (
                  <div
                    className="rounded-2xl p-3 text-[12px] space-y-1 min-h-[76px] flex flex-col justify-center"
                    style={{
                      background: "var(--ios-green-tint)",
                      border: "1px solid var(--ios-green-border)",
                    }}
                  >
                    <div
                      className="font-semibold flex items-center gap-1.5"
                      style={{ color: "var(--ios-green-text)" }}
                    >
                      <CheckCircle2 size={14} className="shrink-0" />
                      <span>已就绪 {inspection.outros.length} 条片尾自动轮换</span>
                    </div>
                    <div className="tabular-nums text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
                      时长 {Math.min(...inspection.outros.map((o) => o.durationSec)).toFixed(1)}s –{" "}
                      {Math.max(...inspection.outros.map((o) => o.durationSec)).toFixed(1)}s
                    </div>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void onPickOutrosDir()}
              className="ios-btn-glass ios-press w-full py-2.5 text-[13px] font-semibold flex items-center justify-center gap-2"
            >
              <FolderOpen size={15} />
              <span>{enableOutro ? "选择片尾文件夹" : "开启并选择片尾文件夹"}</span>
            </button>
          </section>
        </div>

        <section className="ios-card muxi-surface px-5 py-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px]">
              <Layers size={14} style={{ color: "var(--ios-blue-text)" }} />
              <span className="font-bold">批量排片</span>
              <span className="text-[11.5px]" style={{ color: "var(--ios-label-3)" }}>
                选择包含多部短剧的总目录，勾选要加入后台的剧目。
              </span>
            </div>
            <button
              type="button"
              disabled={scanningBatch || enqueuingBatch}
              title={scanningBatch ? "正在扫描总目录" : enqueuingBatch ? "请等待批量入队完成" : undefined}
              onClick={() => void handleScanSeriesBatch()}
              className="ios-btn-tinted ios-press px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
            >
              {scanningBatch ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />}
              <span>扫描多剧总目录</span>
            </button>
          </div>

          {batchFolders.length > 0 && (
            <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: "var(--ios-separator)" }}>
              <div className="max-h-40 overflow-y-auto ios-scroll grid grid-cols-1 md:grid-cols-2 gap-1.5 pr-1">
                {batchFolders.map((item) => {
                  const checked = selectedBatchPaths.includes(item.folderPath);
                  const enqueued = enqueuedBatchPaths.includes(item.folderPath);
                  const failure = batchFailures.find((f) => f.folderPath === item.folderPath);
                  return (
                    <label
                      key={item.folderPath}
                      className="ios-subcard px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedBatchPaths((prev) =>
                              prev.includes(item.folderPath)
                                ? prev.filter((p) => p !== item.folderPath)
                                : [...prev, item.folderPath],
                            )
                          }
                        />
                        <span className="font-semibold truncate" title={item.dramaTitle}>
                          《{item.dramaTitle}》
                        </span>
                      </span>
                      <span className="text-[10.5px] shrink-0 tabular-nums" style={{ color: "var(--ios-label-3)" }}>
                        {item.episodeCount} 集{item.detectedTemplatePng ? " · 含模板" : ""}
                        {enqueued ? " · 已入队" : ""}
                        {failure ? " · 失败" : ""}
                      </span>
                    </label>
                  );
                })}
              </div>
              {enqueueProgress && (
                <div
                  className="text-[11.5px] font-semibold flex items-center gap-1.5"
                  style={{ color: "var(--ios-blue-text)" }}
                  data-testid="series-batch-progress"
                >
                  <Loader2 size={12} className="animate-spin" />
                  <span>正在逐部入队 {enqueueProgress.done}/{enqueueProgress.total} 部，失败不会阻塞后续…</span>
                </div>
              )}
              <DisabledReasonHint id={`${reasonId}-batch`} reason={batchReason} />
              {batchResult && (
                <div
                  className="rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
                  style={{ background: "var(--ios-subcard)", color: "var(--ios-label-2)" }}
                  data-testid="series-batch-result"
                >
                  {batchResult}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
                  已勾选 {selectedBatchPaths.length}/{batchFolders.length} 部短剧（沿用当前条数、时长和分析模式）
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setBatchFolders([]);
                      setSelectedBatchPaths([]);
                      setEnqueuedBatchPaths([]);
                      setBatchFailures([]);
                      setBatchResult(null);
                    }}
                    className="ios-btn-glass px-3 py-1.5 text-[11.5px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(batchReason)}
                    title={batchReason}
                    aria-describedby={batchReason ? `${reasonId}-batch` : undefined}
                    onClick={() => void handleEnqueueSeriesBatch()}
                    className="ios-btn-primary ios-press px-4 py-1.5 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
                  >
                    {enqueuingBatch ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    <span>一键批量入队 ({selectedBatchPaths.length} 部)</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </Step1AdvancedSettings>

      <GateBlockerBanner issues={issues} reasonId={reasonId} />
      <div className="launch-bar" role="group" aria-label="短剧排片确认">
        <div role="status">
          <strong>{preset?.label ?? "自定义场景"} · {engineLabel} · 单条 {minDurationMin}–{maxDurationMin} 分钟 · {pacingLabel}</strong>
          <p>MP4 包装 · {summarizeSeriesPackaging(packagingConfig).summary}</p>
          <p>
            {!episodesDir.trim() ? "选择或拖入短剧分集原片文件夹后即可排片"
              : inspecting ? "正在核对原片…" : summaryParts.join(" · ")}
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(blockedReason)}
          title={blockedReason}
          aria-describedby={blockedReason ? reasonId : undefined}
          onClick={() => void onGeneratePlan()}
          className="ios-btn-primary muxi-cta ios-press px-7 py-3 text-[14px] font-semibold flex items-center gap-2 shrink-0"
        >
          <Sparkles size={15} />
          <span>一键智能排片（{clipCount} 条）</span>
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );
}
