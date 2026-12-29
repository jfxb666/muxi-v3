import {
  AlertTriangle,
  BookmarkPlus,
  Cpu,
  Eye,
  FolderOpen,
  FolderTree,
  Layers,
  Loader2,
  Play,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { buildStep1Issues, DisabledReasonHint, GateBlockerBanner } from "./GateBlockerBanner";
import { ProductionModeSwitch, Step1AdvancedSettings, useStep1Mode } from "./WorkflowShell";
import { ScenarioPresetSelector } from "./ScenarioPresetSelector";
import { resolveMashupDuration } from "../hooks/useMashupWorkflow";
import { getScenarioPreset } from "../../../shared/duanju-ipc";
import type {
  AssetBankEntryDto,
  EnvironmentStatusDto,
  MashupAiQualityMode,
  MashupBatchFolderItemDto,
  MashupDepthMode,
  MashupDurationMode,
  MashupOrientationMode,
  MashupOutroSelectionMode,
  MashupSourceInspectionDto,
  MashupSplicePolicy,
  ScenarioPresetId,
} from "../../../shared/duanju-ipc";

type MashupDropSlot = "sources" | "portraitOutros" | "landscapeOutros" | "outros" | null;

function extractFirstDroppedPath(e: DragEvent): string | null {
  const file = e.dataTransfer.files?.[0];
  if (!file) return null;
  const resolved = window.muxi.getPathForFile?.(file);
  return resolved && resolved.trim() ? resolved.trim() : null;
}

interface MashupStep1InputsProps {
  activePresetId?: ScenarioPresetId | null;
  onApplyScenarioPreset?: (presetId: ScenarioPresetId) => void;
  env: EnvironmentStatusDto | null;
  sourcesDir: string;
  setSourcesDir: (v: string) => void;
  customDramaTitle: string;
  setCustomDramaTitle: (v: string) => void;
  outrosDir: string;
  setOutrosDir: (v: string) => void;
  portraitOutrosDir: string;
  setPortraitOutrosDir: (v: string) => void;
  landscapeOutrosDir: string;
  setLandscapeOutrosDir: (v: string) => void;
  enableOutro: boolean;
  setEnableOutro: (v: boolean) => void;
  outroSelectionMode: MashupOutroSelectionMode;
  setOutroSelectionMode: (v: MashupOutroSelectionMode) => void;
  depthMode: MashupDepthMode;
  setDepthMode: (v: MashupDepthMode) => void;
  orientationMode: MashupOrientationMode;
  setOrientationMode: (v: MashupOrientationMode) => void;
  aiQualityMode: MashupAiQualityMode;
  setAiQualityMode: (v: MashupAiQualityMode) => void;
  splicePolicy: MashupSplicePolicy;
  setSplicePolicy: (v: MashupSplicePolicy) => void;
  durationMode: MashupDurationMode;
  setDurationMode: (v: MashupDurationMode) => void;
  clipCount: number;
  setClipCount: (n: number) => void;
  minDurationSec: number;
  setMinDurationSec: (n: number) => void;
  maxDurationSec: number;
  setMaxDurationSec: (n: number) => void;
  softMaxOverrunSec: number;
  setSoftMaxOverrunSec: (n: number) => void;
  targetDurationSec: number;
  setTargetDurationSec: (n: number) => void;
  durationToleranceSec: number;
  setDurationToleranceSec: (n: number) => void;
  enableTransitionWhoosh: boolean;
  setEnableTransitionWhoosh: (b: boolean) => void;
  useAiRanking: boolean;
  setUseAiRanking: (b: boolean) => void;
  inspection: MashupSourceInspectionDto | null;
  inspecting: boolean;
  batchFolders: MashupBatchFolderItemDto[];
  selectedBatchPaths: string[];
  setSelectedBatchPaths: (v: string[]) => void;
  batchMessage: string | null;
  batchEnqueueBusy?: boolean;
  batchEnqueueResult?: {
    succeeded: Array<{ title: string; jobId: string }>;
    failed: Array<{ title: string; error: string }>;
    message: string;
  } | null;
  assetBank: AssetBankEntryDto[];
  selectedExtraHookIds: string[];
  setSelectedExtraHookIds: (v: string[]) => void;
  onRefreshAssetBank: () => Promise<void>;
  onInspect: (
    dir: string,
    opts?: {
      outrosDir?: string;
      portraitOutrosDir?: string;
      landscapeOutrosDir?: string;
      enableOutro?: boolean;
    },
  ) => Promise<void>;
  onPickSourcesDir: () => Promise<void>;
  onPickBatchRootDir: () => Promise<void>;
  onPickOutrosDir: () => Promise<void>;
  onPickPortraitOutros: (kind: "file" | "dir") => Promise<void>;
  onPickLandscapeOutros: (kind: "file" | "dir") => Promise<void>;
  onGeneratePlan: () => Promise<void>;
  onEnqueueBatchJobs: () => Promise<void>;
  onAddAssetToBank: (kind: "outro" | "hook") => Promise<void>;
  onDeleteAssetFromBank: (id: string) => Promise<void>;
  onOpenSettings: () => void;
  onOpenEnvSetup?: () => void;
  busyLabel?: string | null;
}

const DURATION_PRESETS = [
  { label: "2:00 – 3:00", tag: "黄金完播", min: 120, max: 180 },
  { label: "2:00 – 4:00", tag: "推荐全能", min: 120, max: 240 },
  { label: "2:30 – 4:30", tag: "中长高转", min: 150, max: 270 },
  { label: "3:00 – 5:00", tag: "深度追剧", min: 180, max: 300 },
  { label: "4:00 – 6:00", tag: "长合集版", min: 240, max: 360 },
];

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * I3: target_exact 模式下由目标时长 ± 容差推导 min/max 硬区间。
 * 最低边界按契约取 Math.max(30, target - tolerance)，上边界取 target + tolerance。
 */
export function computeTargetExactDurationRange(
  targetDurationSec: number,
  durationToleranceSec: number,
): { minDurationSec: number; maxDurationSec: number } {
  const target = Number.isFinite(targetDurationSec) ? targetDurationSec : 180;
  const tolerance = Number.isFinite(durationToleranceSec) ? durationToleranceSec : 15;
  return {
    minDurationSec: Math.max(30, target - tolerance),
    maxDurationSec: target + tolerance,
  };
}

/**
 * I3: 立即把 target_exact 的推导区间写回 minDurationSec / maxDurationSec，
 * 杜绝切换模式或调整目标/容差后仍提交旧的 120–240 区间。
 */
export function applyTargetExactDurationRange(
  setters: {
    setMinDurationSec: (n: number) => void;
    setMaxDurationSec: (n: number) => void;
  },
  targetDurationSec: number,
  durationToleranceSec: number,
): { minDurationSec: number; maxDurationSec: number } {
  const range = computeTargetExactDurationRange(targetDurationSec, durationToleranceSec);
  setters.setMinDurationSec(range.minDurationSec);
  setters.setMaxDurationSec(range.maxDurationSec);
  return range;
}

export function MashupStep1Inputs(props: MashupStep1InputsProps) {
  const mode = useStep1Mode();
  const [localPresetId, setLocalPresetId] = useState<ScenarioPresetId | null>(null);
  const preset = getScenarioPreset(props.activePresetId === undefined ? localPresetId : props.activePresetId);
  const applyPreset = (id: ScenarioPresetId) => {
    if (props.activePresetId === undefined) setLocalPresetId(id);
    if (props.onApplyScenarioPreset) return props.onApplyScenarioPreset(id);
    const { mashup } = getScenarioPreset(id);
    props.setClipCount(mashup.clipCount);
    props.setMinDurationSec(mashup.minDurationSec);
    props.setMaxDurationSec(mashup.maxDurationSec);
    props.setDurationMode(mashup.durationMode);
    props.setDepthMode(mashup.depthMode);
    props.setSoftMaxOverrunSec(mashup.softMaxOverrunSec);
  };
  const reasonId = useId();
  const outroRef = useRef<HTMLInputElement>(null);
  const [showBank, setShowBank] = useState(false);
  const [dropOver, setDropOver] = useState<MashupDropSlot>(null);

  useEffect(() => {
    void props.onRefreshAssetBank();
  }, []);

  const bindDrop = (slot: Exclude<MashupDropSlot, null>, onPath: (p: string) => void) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (dropOver !== slot) setDropOver(slot);
    },
    onDragLeave: (e: DragEvent) => {
      e.preventDefault();
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setDropOver((cur) => (cur === slot ? null : cur));
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropOver(null);
      const p = extractFirstDroppedPath(e);
      if (p) onPath(p);
    },
  });

  const triggerOutroInspect = (overrides: {
    outrosDir?: string;
    portraitOutrosDir?: string;
    landscapeOutrosDir?: string;
  }) => {
    if (!props.sourcesDir.trim()) return;
    void props.onInspect(props.sourcesDir, {
      enableOutro: true,
      outrosDir: overrides.outrosDir ?? props.outrosDir,
      portraitOutrosDir: overrides.portraitOutrosDir ?? props.portraitOutrosDir,
      landscapeOutrosDir: overrides.landscapeOutrosDir ?? props.landscapeOutrosDir,
    });
  };

  const hookAssets = props.assetBank.filter((a) => a.kind === "hook");
  const { lower: effectiveMinSec, upper: effectiveMaxSec, latest } = resolveMashupDuration(props);
  const overrun = latest > effectiveMaxSec
    ? `句尾可顺延至 ${fmtMmSs(latest)}（+${latest - effectiveMaxSec} 秒）` : `严禁顺延，最晚 ${fmtMmSs(latest)}`;
  const durationSummary = `名义区间 ${fmtMmSs(effectiveMinSec)} – ${fmtMmSs(effectiveMaxSec)} · ${overrun}`;
  const depthLabel = { deep_remix: "深度去重", hook_swap: "极速原画", long_mine: "长合集深挖" }[props.depthMode];
  const durationLabel = { strict_range: "严格区间", staggered_ladder: "阶梯错落", target_exact: "精准时长" }[props.durationMode];
  const maxAvailSec = props.inspection?.estimatedMaxDurationSec ?? null;
  const usesDirector = props.useAiRanking && props.aiQualityMode !== "fast_rules";
  const durationRisk = maxAvailSec !== null && maxAvailSec < effectiveMinSec;

  const setMinParts = (m: number, s: number) => {
    const total = Math.max(120, Math.min(1200, Math.max(0, m) * 60 + Math.max(0, Math.min(59, s))));
    props.setMinDurationSec(total);
    if (props.maxDurationSec < total + 15) {
      props.setMaxDurationSec(total + 15);
    }
  };
  const setMaxParts = (m: number, s: number) => {
    const total = Math.max(effectiveMinSec + 15, Math.min(1800, Math.max(0, m) * 60 + Math.max(0, Math.min(59, s))));
    props.setMaxDurationSec(total);
  };

  const issues = buildStep1Issues({
    workflow: "mashup", sourceDir: props.sourcesDir, enableOutro: props.enableOutro,
    outroPaths: [props.outrosDir, props.portraitOutrosDir, props.landscapeOutrosDir],
    env: props.env, busyLabel: props.busyLabel, onPickSource: props.onPickSourcesDir,
    onShowOutro: () => outroRef.current?.focus(), onOpenEnvSetup: props.onOpenEnvSetup,
  });
  const blockedReason = issues.find((issue) => issue.severity === "blocker")?.reason;
  const batchReason = props.batchEnqueueBusy ? "正在逐部加入队列"
    : props.selectedBatchPaths.length ? undefined : "请先勾选要入队的剧目";

  return (
    <div className="workflow-inputs space-y-4 ios-page-enter" data-testid="mashup-step1">
      <div className="input-section-title">
        <h2>组合多源素材，设定成片时长</h2>
        <ProductionModeSwitch {...mode} />
      </div>

      <ScenarioPresetSelector workflow="mashup" activePresetId={preset?.id} onSelect={applyPreset} />

      {/* Card 1: Source Footage & Outro Pool */}
      <section
        aria-busy={props.inspecting}
        {...bindDrop("sources", (p) => {
          props.setSourcesDir(p);
          props.setCustomDramaTitle("");
          void props.onInspect(p);
        })}
        className={`ios-card muxi-surface p-5 space-y-4 ${dropOver === "sources" ? "ios-card-drop-active" : ""}`}
      >
        {dropOver === "sources" && (
          <div
            className="pointer-events-none relative -mx-5 -mt-5 mb-4 rounded-[22px] flex flex-col items-center justify-center gap-1.5 py-10 backdrop-blur-sm"
            style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
          >
            <Upload size={24} />
            <span className="text-[13px] font-semibold">松开即可导入多源素材文件夹</span>
          </div>
        )}
        <div className="input-section-title">
          <h2><span>01</span>选择同剧素材</h2>
          <span>{props.inspecting ? "检查中…" : props.inspection
            ? `已检查 ${props.inspection.totalFiles} 个文件` : "可拖入素材文件夹"}</span>
        </div>
        <div className="space-y-1">
          <label className="text-[12px] font-semibold block" htmlFor="mashup-sources">素材目录 · 必填</label>
          <div className="flex gap-2">
            <input
              type="text"
              id="mashup-sources"
              value={props.sourcesDir}
              onChange={(e) => props.setSourcesDir(e.target.value)}
              onBlur={() => {
                if (props.sourcesDir.trim()) void props.onInspect(props.sourcesDir);
              }}
              placeholder="拖入、选择或粘贴包含同剧多条原片的文件夹路径…"
              className="ios-input min-w-0 flex-1 px-3 py-2 text-[12.5px] font-mono select-text"
            />
            <button
              type="button"
              onClick={() => void props.onPickSourcesDir()}
              className="ios-btn-tinted ios-press px-3.5 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 shrink-0"
            >
              <FolderOpen size={14} />
              <span>选择目录</span>
            </button>
          </div>
        </div>

        {props.inspecting && (
          <div className="flex items-center gap-2 text-[12px]" style={{ color: "var(--ios-blue-text)" }}>
            <Loader2 size={14} className="animate-spin" />
            <span>正在盘点原片分辨率、重复下载、最长单源时长与黑边检测 (cropdetect)…</span>
          </div>
        )}
        {props.inspection && !props.inspecting && (
          <div className="ios-subcard px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
            <span className="font-semibold">
              已扫描 {props.inspection.totalFiles} 源（总素材 {(props.inspection.totalDurationSec / 60).toFixed(1)} 分钟）
            </span>
            <span style={{ color: "var(--ios-blue-text)" }}>
              竖屏 {props.inspection.portraitCount} · 横屏 {props.inspection.landscapeCount}
            </span>
            {props.inspection.maxSingleSourceSec !== undefined && (
              <span className="font-mono" style={{ color: "var(--ios-green-text)" }}>
                最长单源 {fmtMmSs(props.inspection.maxSingleSourceSec)}
              </span>
            )}
            {props.inspection.duplicateCount > 0 && (
              <span style={{ color: "var(--ios-green-text)" }}>
                ✓ 自动检出重复下载 {props.inspection.duplicateCount} 条
              </span>
            )}
            {props.inspection.blackBarCount > 0 && (
              <span style={{ color: "var(--ios-ai-text)" }}>
                ✂ 检测到 {props.inspection.blackBarCount} 条假黑边源（自动裁切）
              </span>
            )}
          </div>
        )}

        {/* Own CTA Outro Pool: Portrait + Landscape Auto-Match & Explicit Toggle */}
        <div className="pt-3 border-t space-y-3" style={{ borderColor: "var(--ios-separator)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] font-bold">自有 CTA 片尾设置</span>
              {props.enableOutro && props.inspection && props.inspection.outros.length > 0 && (
                <span
                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                >
                  已就绪：竖屏 {props.inspection.outros.filter((o) => o.height >= o.width).length} 个 · 横屏{" "}
                  {props.inspection.outros.filter((o) => o.width > o.height).length} 个
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={props.enableOutro}
                onClick={() => {
                  props.setEnableOutro(true);
                  triggerOutroInspect({});
                }}
                className="ios-press px-3 py-1 rounded-full text-[11.5px] font-semibold transition-all"
                style={
                  props.enableOutro
                    ? { background: "var(--ios-blue)", color: "#fff" }
                    : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                }
              >
                使用片尾
              </button>
              <button
                type="button"
                aria-pressed={!props.enableOutro}
                onClick={() => {
                  props.setEnableOutro(false);
                  if (props.sourcesDir.trim()) void props.onInspect(props.sourcesDir, { enableOutro: false });
                }}
                className="ios-press px-3 py-1 rounded-full text-[11.5px] font-semibold transition-all"
                style={
                  !props.enableOutro
                    ? { background: "var(--ios-label)", color: "var(--ios-card)" }
                    : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                }
              >
                不使用片尾
              </button>
            </div>
          </div>

          {props.enableOutro && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <span style={{ color: "var(--ios-label-2)" }}>
                  剥离同行尾卡后，根据每条素材横竖画幅自动匹配对应的竖屏 / 横屏片尾：
                </span>
                <select
                  aria-label="片尾画幅匹配方式"
                  value={props.outroSelectionMode}
                  onChange={(e) => {
                    const mode = e.target.value as MashupOutroSelectionMode;
                    props.setOutroSelectionMode(mode);
                    if (props.sourcesDir.trim()) {
                      const nextOutrosDir = mode === "force_portrait"
                        ? props.portraitOutrosDir
                        : mode === "force_landscape"
                        ? props.landscapeOutrosDir
                        : props.outrosDir;
                      void props.onInspect(props.sourcesDir, {
                        enableOutro: true,
                        outrosDir: nextOutrosDir,
                      });
                    }
                  }}
                  className="ios-input px-2.5 py-1 text-[11.5px]"
                >
                  <option value="auto">按素材画幅自动匹配横竖屏（推荐）</option>
                  <option value="force_portrait">强制使用竖屏片尾 (9:16)</option>
                  <option value="force_landscape">强制使用横屏片尾 (16:9)</option>
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div
                  {...bindDrop("portraitOutros", (p) => {
                    props.setPortraitOutrosDir(p);
                    props.setEnableOutro(true);
                    props.setOutroSelectionMode("force_portrait");
                    triggerOutroInspect({ portraitOutrosDir: p, outrosDir: p });
                  })}
                  className={`ios-subcard p-2.5 space-y-1.5 ${dropOver === "portraitOutros" ? "ios-card-drop-active" : ""}`}
                >
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold">竖屏片尾 (9:16)</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void props.onPickPortraitOutros("file")}
                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold"
                      >
                        选视频
                      </button>
                      <button
                        type="button"
                        onClick={() => void props.onPickPortraitOutros("dir")}
                        className="ios-btn-glass px-2 py-0.5 text-[10.5px] font-medium"
                      >
                        选文件夹
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    aria-label="竖屏片尾视频文件或文件夹路径"
                    value={props.portraitOutrosDir}
                    onChange={(e) => props.setPortraitOutrosDir(e.target.value)}
                    onBlur={() =>
                      props.portraitOutrosDir.trim() && triggerOutroInspect({})
                    }
                    placeholder="竖屏片尾视频文件或文件夹路径…"
                    className="ios-input w-full px-2.5 py-1 text-[11.5px] font-mono select-text"
                  />
                </div>

                <div
                  {...bindDrop("landscapeOutros", (p) => {
                    props.setLandscapeOutrosDir(p);
                    props.setEnableOutro(true);
                    props.setOutroSelectionMode("force_landscape");
                    triggerOutroInspect({ landscapeOutrosDir: p, outrosDir: p });
                  })}
                  className={`ios-subcard p-2.5 space-y-1.5 ${dropOver === "landscapeOutros" ? "ios-card-drop-active" : ""}`}
                >
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold">横屏片尾 (16:9)</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void props.onPickLandscapeOutros("file")}
                        className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold"
                      >
                        选视频
                      </button>
                      <button
                        type="button"
                        onClick={() => void props.onPickLandscapeOutros("dir")}
                        className="ios-btn-glass px-2 py-0.5 text-[10.5px] font-medium"
                      >
                        选文件夹
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    aria-label="横屏片尾视频文件或文件夹路径"
                    value={props.landscapeOutrosDir}
                    onChange={(e) => props.setLandscapeOutrosDir(e.target.value)}
                    onBlur={() =>
                      props.landscapeOutrosDir.trim() && triggerOutroInspect({})
                    }
                    placeholder="横屏片尾视频文件或文件夹路径…"
                    className="ios-input w-full px-2.5 py-1 text-[11.5px] font-mono select-text"
                  />
                </div>
              </div>

              <div
                {...bindDrop("outros", (p) => {
                  props.setOutrosDir(p);
                  props.setEnableOutro(true);
                  triggerOutroInspect({ outrosDir: p });
                })}
                className={`flex items-center gap-2 ${dropOver === "outros" ? "ios-card-drop-active" : ""}`}
              >
                <span className="text-[11px] shrink-0" style={{ color: "var(--ios-label-3)" }}>
                  或统一片尾池目录（自动识别内含横竖片尾）：
                </span>
                <input
                  type="text"
                  ref={outroRef}
                  aria-label="统一片尾池目录"
                  value={props.outrosDir}
                  onChange={(e) => props.setOutrosDir(e.target.value)}
                  onBlur={() => props.outrosDir.trim() && triggerOutroInspect({})}
                  placeholder="可选：统一存放横/竖屏片尾的目录…"
                  className="ios-input flex-1 px-2.5 py-1 text-[11px] font-mono select-text"
                />
                <button
                  type="button"
                  onClick={() => void props.onPickOutrosDir()}
                  className="ios-btn-glass px-2.5 py-1 text-[11px] font-medium shrink-0"
                >
                  浏览
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Card 2: Dedicated Hard Duration Control Console */}
      <section className="ios-card p-5 space-y-4">
        <div className="input-section-title">
          <h2><span>02</span>时长硬约束控制台</h2>
          <span
            className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
            style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
          >
            {durationSummary}
          </span>
        </div>

        {/* One-click presets */}
        <div className="flex flex-wrap gap-2">
          {DURATION_PRESETS.map((p) => {
            const active =
              props.durationMode !== "target_exact" &&
              effectiveMinSec === p.min &&
              effectiveMaxSec === p.max;
            return (
              <button
                key={p.label}
                aria-pressed={active}
                type="button"
                onClick={() => {
                  if (props.durationMode === "target_exact") props.setDurationMode("strict_range");
                  props.setMinDurationSec(p.min);
                  props.setMaxDurationSec(Math.max(p.min + 15, p.max));
                }}
                className="ios-press px-3 py-1.5 rounded-xl text-[11.5px] font-semibold flex items-center gap-1.5 transition-all"
                style={
                  active
                    ? {
                        background: "var(--ios-blue-tint)",
                        color: "var(--ios-blue-text)",
                        boxShadow: "inset 0 0 0 1.5px var(--ios-blue)",
                      }
                    : {
                        background: "var(--ios-inset)",
                        color: "var(--ios-label-2)",
                      }
                }
              >
                <span className="font-mono tabular-nums">{p.label}</span>
                <span className="text-[10px] opacity-80">{p.tag}</span>
              </button>
            );
          })}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
              画幅策略
            </span>
            <select
              value={props.orientationMode}
              onChange={(e) => props.setOrientationMode(e.target.value as MashupOrientationMode)}
              className="ios-input w-full px-2.5 py-1.5 text-[12px]"
            >
              <option value="auto_group">去黑边 + 横竖自动分组（推荐）</option>
              <option value="force_portrait">强制统一 9:16 竖屏（模糊背景）</option>
              <option value="force_landscape">强制统一 16:9 横屏</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
              目标混剪条数
            </span>
            <input
              type="number"
              min={1}
              max={30}
              value={props.clipCount}
              onChange={(e) => props.setClipCount(Math.max(1, Math.min(30, Number(e.target.value) || 12)))}
              className="ios-input w-full px-2.5 py-1.5 text-[12px] tabular-nums"
            />
          </label>
        </div>

        {durationRisk && (
          <div
            className="rounded-xl px-3 py-2 text-[11.5px] flex items-center gap-2"
            style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
          >
            <AlertTriangle size={14} className="shrink-0" />
            <span>
              当前目录最长单源约 {fmtMmSs(props.inspection?.maxSingleSourceSec ?? 0)}（含前贴/片尾上限约 {fmtMmSs(maxAvailSec ?? 0)}），低于你设定的最短时长 {fmtMmSs(effectiveMinSec)}，建议补充更长的源片，或在不低于 2:00 的前提下调低时长下限。
            </span>
          </div>
        )}
      </section>

      <Step1AdvancedSettings
        mode={mode.value}
        summary={`${usesDirector ? "AI 导演" : "离线本地"} · 时长控制、换源策略、前贴与批量排片`}
      >
        <section className="ios-card p-5 space-y-4">
          <div className="input-section-title">
            <h2>剧名与自定义时长</h2>
          </div>
          <div className="space-y-1">
            <label className="text-[12px] font-semibold block" htmlFor="mashup-title">剧名（用于导出命名）</label>
            <input
              type="text"
              id="mashup-title"
              value={props.customDramaTitle}
              onChange={(e) => props.setCustomDramaTitle(e.target.value)}
              placeholder="自动从文件名识别，可手改"
              className="ios-input w-full px-3 py-2 text-[12.5px] select-text"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <label className="md:col-span-3 space-y-1">
              <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                时长控制模式
              </span>
              <select
                value={props.durationMode}
                onChange={(e) => {
                  const nextMode = e.target.value as MashupDurationMode;
                  props.setDurationMode(nextMode);
                  if (nextMode === "target_exact") {
                    applyTargetExactDurationRange(
                      props,
                      props.targetDurationSec,
                      props.durationToleranceSec,
                    );
                  }
                }}
                className="ios-input w-full px-2.5 py-1.5 text-[12px]"
              >
                <option value="strict_range">严格区间（推荐）</option>
                <option value="staggered_ladder">区间内短/中/长阶梯错落</option>
                <option value="target_exact">统一精准时长（±容差）</option>
              </select>
            </label>

            {props.durationMode === "target_exact" ? (
              <>
                <label className="md:col-span-3 space-y-1">
                  <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                    目标时长（秒，≥120）
                  </span>
                  <input
                    type="number"
                    min={120}
                    max={900}
                    step={10}
                    value={props.targetDurationSec}
                    onChange={(e) => {
                      const v = Math.max(120, Number(e.target.value) || 180);
                      props.setTargetDurationSec(v);
                      applyTargetExactDurationRange(props, v, props.durationToleranceSec);
                    }}
                    className="ios-input w-full px-2.5 py-1.5 text-[12px] tabular-nums font-mono"
                  />
                </label>
                <label className="md:col-span-2 space-y-1">
                  <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                    容差 (±秒)
                  </span>
                  <input
                    type="number"
                    min={5}
                    max={90}
                    step={5}
                    value={props.durationToleranceSec}
                    onChange={(e) => {
                      const tolerance = Math.max(5, Math.min(90, Number(e.target.value) || 15));
                      props.setDurationToleranceSec(tolerance);
                      applyTargetExactDurationRange(props, props.targetDurationSec, tolerance);
                    }}
                    className="ios-input w-full px-2.5 py-1.5 text-[12px] tabular-nums font-mono"
                  />
                </label>
              </>
            ) : (
              <>
                <div className="md:col-span-3 space-y-1">
                  <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                    最短硬下限（≥2分00秒）
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={2}
                      max={15}
                      value={Math.floor(effectiveMinSec / 60)}
                      onChange={(e) => setMinParts(Number(e.target.value) || 2, effectiveMinSec % 60)}
                      className="ios-input w-14 px-2 py-1.5 text-[12px] tabular-nums text-center font-mono"
                    />
                    <span className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>分</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      step={5}
                      value={effectiveMinSec % 60}
                      onChange={(e) => setMinParts(Math.floor(effectiveMinSec / 60), Number(e.target.value) || 0)}
                      className="ios-input w-14 px-2 py-1.5 text-[12px] tabular-nums text-center font-mono"
                    />
                    <span className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>秒</span>
                  </div>
                </div>

                <div className="md:col-span-3 space-y-1">
                  <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                    目标最长上限
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={2}
                      max={25}
                      value={Math.floor(effectiveMaxSec / 60)}
                      onChange={(e) => setMaxParts(Number(e.target.value) || 4, effectiveMaxSec % 60)}
                      className="ios-input w-14 px-2 py-1.5 text-[12px] tabular-nums text-center font-mono"
                    />
                    <span className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>分</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      step={5}
                      value={effectiveMaxSec % 60}
                      onChange={(e) => setMaxParts(Math.floor(effectiveMaxSec / 60), Number(e.target.value) || 0)}
                      className="ios-input w-14 px-2 py-1.5 text-[12px] tabular-nums text-center font-mono"
                    />
                    <span className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>秒</span>
                  </div>
                </div>
              </>
            )}

            <label className="md:col-span-3 space-y-1">
              <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                上限小幅顺延缓冲（保完整悬念）
              </span>
              <select
                value={props.softMaxOverrunSec}
                onChange={(e) => props.setSoftMaxOverrunSec(Number(e.target.value))}
                className="ios-input w-full px-2.5 py-1.5 text-[12px]"
              >
                <option value={0}>严卡上限 (+0秒)</option>
                <option value={15}>小幅顺延 (+15秒)</option>
                <option value={20}>自然悬念缓冲 (+20秒 · 推荐)</option>
                <option value={30}>宽松顺延 (+30秒)</option>
              </select>
            </label>
          </div>
        </section>

        <section className="ios-card p-5 space-y-4">
          <div className="input-section-title">
            <h2>分析模式与换源策略</h2>
            {props.env && !props.env.aiConfigured && (
              <button
                type="button"
                onClick={props.onOpenSettings}
                className="text-[11.5px] font-semibold px-2.5 py-1 rounded-full ios-press"
                style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
              >
                未配置云端模型 · 打开设置
              </button>
            )}
          </div>

          {/* AI Quality Mode Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {[
              {
                id: "director_deep" as const,
                icon: Cpu,
                title: "满血 AI 导演（推荐）",
                desc: "结合语音和字幕分析剧情，按时长配对并复核切点。",
              },
              {
                id: "vision_director" as const,
                icon: Eye,
                title: "视觉+文本双模态导演",
                desc: "增加前贴与结尾的画面复核，需使用支持视觉的模型。",
              },
              {
                id: "fast_rules" as const,
                icon: Layers,
                title: "离线本地快速模式",
                desc: "依据本地字幕、静音和时长规则排片，无需云端模型。",
              },
            ].map((opt) => {
              const Icon = opt.icon;
              const active =
                (props.useAiRanking ? props.aiQualityMode : "fast_rules") === opt.id;
              return (
                <button
                  key={opt.id}
                  aria-pressed={active}
                  type="button"
                  onClick={() => {
                    props.setAiQualityMode(opt.id);
                    props.setUseAiRanking(opt.id !== "fast_rules");
                  }}
                  className="analysis-choice ios-press text-left p-3 rounded-2xl space-y-1"
                  style={
                    active
                      ? {
                          background: "var(--ios-ai-tint)",
                          boxShadow: "inset 0 0 0 1.5px var(--ios-purple)",
                        }
                      : {
                          background: "var(--ios-inset)",
                          boxShadow: "inset 0 0 0 1px var(--ios-separator)",
                        }
                  }
                >
                  <div className="text-[12.5px] font-bold flex items-center gap-1.5">
                    <Icon size={13} />
                    <span>{opt.title}</span>
                  </div>
                  <div className="text-[11px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Secondary strategy controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t" style={{ borderColor: "var(--ios-separator)" }}>
            <label className="space-y-1">
              <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                中段换源策略（防廉价拼接感）
              </span>
              <select
                value={props.splicePolicy}
                onChange={(e) => props.setSplicePolicy(e.target.value as MashupSplicePolicy)}
                className="ios-input w-full px-2.5 py-1.5 text-[12px]"
              >
                <option value="smart_compatible">智能兼容 + 长源顺延续长（推荐）</option>
                <option value="relay_extend_only">仅在不够长时顺延接力长合集</option>
                <option value="no_mid_splice">纯高清单主源（零中段硬切）</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-semibold block" style={{ color: "var(--ios-label-2)" }}>
                去重渲染强度
              </span>
              <select
                value={props.depthMode}
                onChange={(e) => props.setDepthMode(e.target.value as MashupDepthMode)}
                className="ios-input w-full px-2.5 py-1.5 text-[12px]"
              >
                <option value="deep_remix">深度去重（保调微变速+101–103%微缩放+色域）</option>
                <option value="hook_swap">极速原画（1.00x 原画直出）</option>
                <option value="long_mine">长合集深挖（多档倒叙高光）</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex flex-wrap items-center gap-4 text-[12px]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={props.enableTransitionWhoosh}
                  onChange={(e) => props.setEnableTransitionWhoosh(e.target.checked)}
                />
                <span>前贴切换垫入轻转场音效</span>
              </label>
              {hookAssets.length > 0 && props.selectedExtraHookIds.length > 0 && (
                <span className="text-[11px] font-semibold" style={{ color: "var(--ios-ai-text)" }}>
                  + 已挂载 {props.selectedExtraHookIds.length} 条库内前贴
                </span>
              )}
            </div>
          </div>

          <div className="text-[11px] flex items-center gap-1.5" style={{ color: "var(--ios-label-3)" }}>
            <ShieldCheck size={12} />
            <span>排片时可缩小到后台，继续处理其他项目。</span>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={showBank}
            onClick={() => setShowBank((v) => !v)}
            className="muxi-pill-action ios-press text-[12px]"
          >
            <BookmarkPlus size={13} />
            <span>前贴/片尾库 ({props.assetBank.length})</span>
          </button>
          <button
            type="button"
            onClick={() => void props.onPickBatchRootDir()}
            className="ios-btn-tinted ios-press px-3.5 py-1.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5"
          >
            <FolderTree size={13} />
            <span>多剧父目录批量入队</span>
          </button>
        </div>

        {/* Optional Asset Bank */}
        {showBank && (
          <section className="ios-card muxi-surface p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">本地前贴 & 片尾资产库（勾选可参与本次混剪）</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void props.onAddAssetToBank("hook")}
                  className="ios-btn-tinted px-2.5 py-1 text-[11.5px] font-semibold"
                >
                  + 收藏爆款前贴
                </button>
                <button
                  type="button"
                  onClick={() => void props.onAddAssetToBank("outro")}
                  className="ios-btn-glass px-2.5 py-1 text-[11.5px] font-medium"
                >
                  + 收藏自有片尾
                </button>
              </div>
            </div>
            {props.assetBank.length === 0 ? (
              <p className="text-[12px]" style={{ color: "var(--ios-label-3)" }}>
                暂无收藏素材，可点上方按钮把高转化通用前贴/自有尾卡永久沉淀进库。
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {props.assetBank.map((ast) => {
                  const checked = props.selectedExtraHookIds.includes(ast.id);
                  return (
                    <div
                      key={ast.id}
                      className="ios-subcard px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]"
                    >
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                        {ast.kind === "hook" && (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              props.setSelectedExtraHookIds(
                                e.target.checked
                                  ? [...props.selectedExtraHookIds, ast.id]
                                  : props.selectedExtraHookIds.filter((x) => x !== ast.id),
                              )
                            }
                          />
                        )}
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                          style={
                            ast.kind === "hook"
                              ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                              : { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                          }
                        >
                          {ast.kind === "hook" ? "前贴" : "片尾"}
                        </span>
                        <span className="font-semibold truncate">{ast.label}</span>
                        <span className="text-[10.5px]" style={{ color: "var(--ios-label-3)" }}>
                          {ast.orientation === "landscape" ? "横屏" : "竖屏"} · {ast.durationSec.toFixed(1)}s
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => void props.onDeleteAssetFromBank(ast.id)}
                        className="p-1 opacity-60 hover:opacity-100"
                        title="移出资产库"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Batch Multi-Drama Queue Drawer */}
        {props.batchFolders.length > 0 && (
          <section className="ios-card muxi-surface muxi-surface-purple p-4 space-y-3" style={{ border: "1.5px solid var(--ios-purple)" }}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[13.5px] font-bold">
                  批量多剧队列：发现 {props.batchFolders.length} 个剧目子文件夹
                </div>
                {props.batchMessage && (
                  <div className="text-[12px]" style={{ color: "var(--ios-blue-text)" }}>
                    {props.batchMessage}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={Boolean(batchReason)}
                title={batchReason}
                aria-describedby={batchReason ? `${reasonId}-batch` : undefined}
                onClick={() => void props.onEnqueueBatchJobs()}
                className="ios-btn-primary ios-press px-4 py-2 text-[12.5px] font-semibold disabled:opacity-40"
              >
                {props.batchEnqueueBusy && <Loader2 size={12} className="animate-spin inline mr-1" />}
                一键全部加入后台并发队列 ({props.selectedBatchPaths.length} 部剧)
              </button>
            </div>
            <DisabledReasonHint id={`${reasonId}-batch`} reason={batchReason} />
            {props.batchEnqueueResult && (
              <div
                className="rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
                style={{ background: "var(--ios-subcard)", color: "var(--ios-label-2)" }}
                data-testid="mashup-batch-result"
              >
                <div className="font-semibold">
                  成功 {props.batchEnqueueResult.succeeded.length} 部 / 失败 {props.batchEnqueueResult.failed.length} 部
                </div>
                <div>{props.batchEnqueueResult.message}</div>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-56 overflow-y-auto ios-scroll">
              {props.batchFolders.map((item) => {
                const checked = props.selectedBatchPaths.includes(item.folderPath);
                return (
                  <label
                    key={item.folderPath}
                    className="ios-subcard px-3 py-2 flex items-center justify-between gap-2 text-[12px] cursor-pointer"
                    style={checked ? { boxShadow: "inset 0 0 0 1px var(--ios-blue)" } : undefined}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          props.setSelectedBatchPaths(
                            e.target.checked
                              ? [...props.selectedBatchPaths, item.folderPath]
                              : props.selectedBatchPaths.filter((x) => x !== item.folderPath),
                          )
                        }
                      />
                      <span className="font-semibold truncate">《{item.guessedDramaTitle}》</span>
                      <span className="text-[10.5px] font-mono shrink-0" style={{ color: "var(--ios-label-3)" }}>
                        [{item.folderName}]
                      </span>
                    </span>
                    <span className="text-[11px] shrink-0 tabular-nums" style={{ color: "var(--ios-label-2)" }}>
                      {item.videoCount} 源 · {item.totalSizeMb}MB
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        )}
      </Step1AdvancedSettings>

      <GateBlockerBanner issues={issues} reasonId={reasonId} />
      <div className="launch-bar" role="group" aria-label="混剪排片确认">
        <div role="status">
          <strong>{preset?.label ?? "自定义场景"} · {props.clipCount} 条混剪 · {durationLabel}</strong>
          <p>{durationSummary}</p>
          <p>混剪包装 · {depthLabel} · {props.enableTransitionWhoosh ? "转场音效" : "无转场音效"} · {props.enableOutro ? "使用片尾" : "不使用片尾"}</p>
          <p className={durationRisk ? "tone-warn" : undefined}>
            {!props.sourcesDir.trim() ? "选择同剧素材目录后即可排片" : props.inspecting ? "正在检查可用时长…"
              : durationRisk ? "可用时长不足，请调整时长下限或补充素材"
              : usesDirector ? "使用导演模式复核前贴与结尾" : "使用本地规则排片"}
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(blockedReason)}
          title={blockedReason}
          aria-describedby={blockedReason ? reasonId : undefined}
          onClick={() => void props.onGeneratePlan()}
          className="ios-btn-primary muxi-cta ios-press px-6 py-2.5 text-[13.5px] font-semibold flex items-center gap-2 disabled:opacity-40"
        >
          <Play size={14} fill="currentColor" />
          <span>{usesDirector ? "启动 AI 导演深度分析与排片" : "启动本地排片"}</span>
        </button>
      </div>
    </div>
  );
}
