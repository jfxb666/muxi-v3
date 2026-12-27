import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Film,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  EnvironmentStatusDto,
  ExportJianyingDraftResultDto,
  ExportMp4ResultDto,
  MashupPlanSessionDto,
} from "../../../shared/duanju-ipc";
import { ExportQcSummaryBadge, ExportQcSummaryList } from "./ExportQcSummaryList";
import { ExportBlockedAlert } from "./ClipHealthBadge";
import { PublishKitCard } from "./PublishKitCard";
import type { ToastTone } from "./ToastHost";

interface MashupStep3DeliverProps {
  session: MashupPlanSessionDto;
  env: EnvironmentStatusDto | null;
  draftNameInput: string;
  setDraftNameInput: (v: string) => void;
  draftsRootInput: string;
  setDraftsRootInput: (v: string) => void;
  includeAuditBundle: boolean;
  setIncludeAuditBundle: (b: boolean) => void;
  draftResult: ExportJianyingDraftResultDto | null;
  mp4Result: ExportMp4ResultDto | null;
  mp4QueuedNotice: { outputDir: string; count: number } | null;
  exporting: boolean;
  onBackToStep2: () => void;
  onPickDraftsRoot: () => Promise<void>;
  onRefreshJianying: () => Promise<void>;
  onCloseJianying: () => Promise<void>;
  onLaunchJianying: () => Promise<void>;
  onExportJianying: (includeSubtitleTrack?: boolean) => Promise<void>;
  onExportMp4: (clipNumbers?: number[]) => Promise<void>;
  onOpenPath: (p: string) => Promise<void>;
  onRepairAllClipsHealth?: () => Promise<void>;
  repairingAll?: boolean;
  onToast?: (message: string, tone?: ToastTone) => void;
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * I5: 少出片诊断只认可规划器真实瓶颈（session.planWarnings），
 * 绝不把 session.validation.warnings（音频提醒/重复尾建议）误当成少出片原因。
 */
export const COUNT_SHORTFALL_FALLBACK_DIAGNOSIS =
  "受可用独立前贴数、时长区间或唯一结尾约束影响，未能凑满目标条数";

export function getCountShortfallDiagnosis(planWarnings?: string[] | null): {
  warnings: string[];
  isFallback: boolean;
} {
  const warnings = (Array.isArray(planWarnings) ? planWarnings : [])
    .map((w) => (typeof w === "string" ? w.trim() : ""))
    .filter((w) => w.length > 0);
  return warnings.length > 0
    ? { warnings, isFallback: false }
    : { warnings: [COUNT_SHORTFALL_FALLBACK_DIAGNOSIS], isFallback: true };
}

export function MashupStep3Deliver(props: MashupStep3DeliverProps) {
  const [selectedClipNos, setSelectedClipNos] = useState<number[]>(() =>
    props.session.clips.map((c) => c.no),
  );
  const [includeSubtitleTrack, setIncludeSubtitleTrack] = useState(false);
  const [repairingValidation, setRepairingValidation] = useState(false);
  const [repairAttempted, setRepairAttempted] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const repairingValidationRef = useRef(false);

  useEffect(() => {
    setSelectedClipNos(props.session.clips.map((c) => c.no));
  }, [props.session.sessionId, props.session.clips.length]);

  const toggleClip = (no: number) =>
    setSelectedClipNos((prev) =>
      prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no].sort((a, b) => a - b),
    );
  const blockedAllClips = props.session.clips.filter((c) => c.health?.status === "blocked");
  const blockedSelectedClips = blockedAllClips.filter((c) => selectedClipNos.includes(c.no));
  const uniqueEndingCount = props.session.validation.uniqueEndings ?? props.session.clips.length;
  const uniquenessPassed =
    props.session.validation.passed &&
    props.session.validation.violations.length === 0 &&
    uniqueEndingCount >= props.session.clips.length;
  const validationExportBlocked = !uniquenessPassed;
  const repairingAllBusy = repairingValidation || Boolean(props.repairingAll);
  const targetClipCount = props.session.targetClipCount ?? 0;
  const countShortfall =
    targetClipCount > 0 && props.session.clips.length < targetClipCount;
  const countShortfallDiagnosis = getCountShortfallDiagnosis(props.session.planWarnings);
  const countShortfallWarnings = countShortfallDiagnosis.warnings;

  useEffect(() => {
    if (!validationExportBlocked) {
      setRepairAttempted(false);
      setRepairError(null);
    }
  }, [validationExportBlocked]);

  let repairFeedbackMessage: string | null = repairError;
  if (!repairFeedbackMessage && repairAttempted && validationExportBlocked) {
    const reasons =
      props.session.validation.violations.length > 0
        ? props.session.validation.violations.join("；")
        : uniqueEndingCount < props.session.clips.length
          ? `唯一结尾仅 ${uniqueEndingCount}/${props.session.clips.length} 条`
          : "旧会话未提供违规明细";
    const lockedCount = props.session.clips.filter((c) => c.locked).length;
    const lockedHint =
      lockedCount > 0
        ? `（已锁定 ${lockedCount} 条不会被自动移动，可返回 Step 2 解锁后重试）`
        : "";
    repairFeedbackMessage = `一键自动避让已执行，但仍残留未能化解的冲突：${reasons}${lockedHint}。请按上述原因解锁或返回 Step 2 手动调整后再复检。`;
  }

  const runRepairAllConflicts = async () => {
    if (!props.onRepairAllClipsHealth) {
      props.onToast?.("当前缺少一键自动避让接口，请返回 Step 2 手动修复红线违规", "warn");
      return;
    }
    if (repairingValidationRef.current || props.repairingAll) {
      props.onToast?.("自动避让冲突任务正在进行，请等待完成后再操作", "info");
      return;
    }
    repairingValidationRef.current = true;
    setRepairingValidation(true);
    setRepairError(null);
    setRepairAttempted(false);
    try {
      await props.onRepairAllClipsHealth();
      setRepairAttempted(true);
      props.onToast?.("一键自动避让冲突并复检已完成，请以最新硬规则校验结果为准", "success");
    } catch (err) {
      const message = `一键自动避让冲突失败：${err instanceof Error ? err.message : String(err)}`;
      setRepairError(message);
      props.onToast?.(message, "warn");
    } finally {
      repairingValidationRef.current = false;
      setRepairingValidation(false);
    }
  };
  const guardValidationExport = async (action: () => Promise<void>) => {
    if (validationExportBlocked) {
      props.onToast?.("请先点击「一键自动避让冲突并复检」或回到 Step 2 解决红线违规，当前方案已禁止导出", "warn");
      return;
    }
    await action();
  };
  return (
    <div className="space-y-5 ios-page-enter" data-testid="mashup-step3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[20px] font-bold tracking-tight">
            交付混剪成片 · 《{props.session.dramaTitle}》（{props.session.clips.length} 条）
          </h1>
          <p className="text-[12.5px]" style={{ color: "var(--ios-label-2)" }}>
            既可一键写入剪映专业版多时间线草稿二次精修，也可直接 FFmpeg 批量渲染含去黑边、安全微缩放与 -13 LUFS 响度统一的 MP4。
          </p>
        </div>
        <button
          type="button"
          onClick={props.onBackToStep2}
          className="ios-btn-glass ios-press px-3 py-1.5 text-[12px] font-medium flex items-center gap-1 shrink-0"
        >
          <ArrowLeft size={13} />
          <span>返回微调</span>
        </button>
      </div>

      {countShortfall && (
        <div
          role="status"
          data-testid="mashup-step3-count-shortfall"
          className="rounded-2xl px-4 py-3 flex items-start gap-2.5 text-[12px] leading-relaxed"
          style={{
            background: "var(--ios-orange-tint)",
            border: "1px solid var(--ios-orange-border)",
            color: "var(--ios-orange-text)",
          }}
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div className="min-w-0 space-y-1">
            <div className="font-bold">
              目标 {targetClipCount} 条，当前已产出 {props.session.clips.length} 条（少 {targetClipCount - props.session.clips.length} 条）
            </div>
            {countShortfallWarnings.length > 0 ? (
              <div data-testid="mashup-step3-count-shortfall-warnings" className="space-y-0.5">
                {countShortfallWarnings.map((warning, index) => (
                  <div key={`${index}-${warning}`}>· {warning}</div>
                ))}
              </div>
            ) : (
              <div>受可用素材或硬规则限制，实产条数少于目标条数；可返回微调检查第 1 步素材或调整目标条数。</div>
            )}
          </div>
        </div>
      )}

      <ExportBlockedAlert
        blockedItems={blockedAllClips}
        onBackToFix={props.onBackToStep2}
      />

      {validationExportBlocked && (
        <div
          role="alert"
          data-testid="mashup-validation-export-blocked"
          className="rounded-2xl p-4 space-y-2 text-[12px]"
          style={{
            background: "var(--ios-red-tint)",
            border: "1px solid var(--ios-red-border)",
            color: "var(--ios-red-text)",
          }}
        >
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle size={16} />
            <span>硬规则校验未通过，已禁止生成剪映草稿与导出 MP4</span>
          </div>
          <p className="font-semibold">
            请先回到 Step 2 解决红线违规，或直接点击下方按钮一键自动避让冲突并复检；复检通过后红框会自动消失并解锁导出。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="mashup-validation-repair-all-btn"
              disabled={repairingAllBusy || !props.onRepairAllClipsHealth}
              onClick={() => void runRepairAllConflicts()}
              className="ios-press px-3 py-1.5 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: "var(--ios-red)", color: "#FFFFFF" }}
              title={
                props.onRepairAllClipsHealth
                  ? "自动避让重复结尾/组合冲突并立即复检硬规则，通过后红框自动消失并解锁导出"
                  : "当前缺少一键自动避让接口"
              }
            >
              {repairingAllBusy ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Wrench size={13} />
              )}
              <span>
                {repairingAllBusy
                  ? "正在自动避让冲突并复检…"
                  : "一键自动避让冲突并复检"}
              </span>
            </button>
            {props.onRepairAllClipsHealth && (
              <span className="text-[11px] opacity-90">
                仅自动移动未锁定条目的结尾/组合，已锁定条目保持不变
              </span>
            )}
          </div>
          {repairFeedbackMessage && (
            <div
              role="status"
              data-testid="mashup-validation-repair-feedback"
              data-feedback-tone="warn"
              className="rounded-xl px-3 py-2 font-semibold"
              style={{
                background: "var(--ios-card)",
                border: "1px solid var(--ios-red-border)",
                color: "var(--ios-red-text)",
              }}
            >
              {repairFeedbackMessage}
            </div>
          )}
          <div className="space-y-1.5">
            {props.session.validation.violations.map((violation, index) => (
              <div key={`${index}-${violation}`} className="flex items-start gap-2">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span>{violation}</span>
              </div>
            ))}
            {!props.session.validation.passed && props.session.validation.violations.length === 0 && (
              <p>当前方案未通过硬规则校验，但旧会话未提供违规明细；请返回 Step 2 重新复检。</p>
            )}
            {uniqueEndingCount < props.session.clips.length && (
              <p>唯一结尾仅 {uniqueEndingCount}/{props.session.clips.length} 条，必须消除重复结尾后才能导出。</p>
            )}
          </div>
        </div>
      )}

      <div className="ios-card p-4 flex flex-wrap items-center justify-between gap-3 text-[12px]">
        <label className="flex items-center gap-2 cursor-pointer font-semibold">
          <input
            type="checkbox"
            checked={props.includeAuditBundle}
            onChange={(e) => props.setIncludeAuditBundle(e.target.checked)}
          />
          <span>同步导出交付审计包（完整混剪运行日志.md + plan.tsv + 原始记录.zip）</span>
        </label>
        <span
          className="font-semibold"
          style={{ color: uniquenessPassed ? "var(--ios-green-text)" : "var(--ios-red-text)" }}
        >
          平均原创度 {props.session.validation.avgOriginalityScore} 分 · {uniquenessPassed ? "唯一性校验通过" : "唯一性/组合校验未通过"} · 唯一结尾 {uniqueEndingCount}/{props.session.clips.length}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Card 1: JianYing Draft */}
        <section className="ios-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-bold text-[15px]">
              <Layers size={18} style={{ color: "var(--ios-blue-text)" }} />
              <span>出口 1 · 剪映多时间线草稿</span>
            </div>
            <button
              type="button"
              onClick={() => void props.onRefreshJianying()}
              className="ios-btn-glass px-2.5 py-1 text-[11px] flex items-center gap-1"
            >
              <RefreshCw size={11} />
              <span>{props.env?.jianyingRunning ? "剪映运行中" : "剪映未运行"}</span>
            </button>
          </div>

          <div className="space-y-2.5">
            <label className="space-y-1 block">
              <span className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>草稿名称</span>
              <input
                type="text"
                value={props.draftNameInput}
                onChange={(e) => props.setDraftNameInput(e.target.value)}
                className="ios-input w-full px-3 py-1.5 text-[12.5px] select-text"
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11.5px] font-semibold" style={{ color: "var(--ios-label-2)" }}>剪映草稿目录</span>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={props.draftsRootInput}
                  onChange={(e) => props.setDraftsRootInput(e.target.value)}
                  className="ios-input flex-1 px-3 py-1.5 text-[11.5px] font-mono select-text"
                />
                <button
                  type="button"
                  onClick={() => void props.onPickDraftsRoot()}
                  className="ios-btn-tinted px-3 py-1.5 text-[12px] font-semibold flex items-center gap-1"
                >
                  <FolderOpen size={12} />
                  <span>浏览</span>
                </button>
              </div>
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-[11.5px] font-medium pt-0.5">
              <input
                type="checkbox"
                checked={includeSubtitleTrack}
                onChange={(e) => setIncludeSubtitleTrack(e.target.checked)}
              />
              <span>同步写入剪映可编辑台词字幕轨（SubtitleTrack）</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            {props.env?.jianyingRunning && (
              <button
                type="button"
                onClick={() => void props.onCloseJianying()}
                className="ios-btn-glass px-3 py-2 text-[12px] font-semibold"
              >
                一键关闭剪映
              </button>
            )}
            <button
              type="button"
              disabled={props.exporting || blockedAllClips.length > 0 || validationExportBlocked}
              onClick={() => void guardValidationExport(() => props.onExportJianying(includeSubtitleTrack))}
              title={validationExportBlocked ? "请先回到 Step 2 解决红线违规" : undefined}
              className="ios-btn-primary ios-press flex-1 py-2 text-[13px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              {props.exporting ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              <span>立即写入剪映混剪草稿</span>
            </button>
          </div>

          {props.draftResult && (
            <div
              className="ios-subcard p-3 space-y-2 text-[12px]"
              style={{ border: "1px solid var(--ios-green)" }}
            >
              <div className="font-semibold flex items-center gap-1.5" style={{ color: "var(--ios-green-text)" }}>
                <CheckCircle2 size={14} />
                <span>混剪草稿生成成功！{props.draftResult.timelineCount} 条时间线</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void props.onOpenPath(props.draftResult!.draftPath)}
                  className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
                >
                  打开草稿文件夹
                </button>
                <button
                  type="button"
                  onClick={() => void props.onLaunchJianying()}
                  className="ios-btn-tinted px-2.5 py-1 text-[11.5px] font-semibold"
                >
                  启动剪映查看
                </button>
                {props.draftResult.auditBundleDir && (
                  <button
                    type="button"
                    onClick={() => void props.onOpenPath(props.draftResult!.auditBundleDir!)}
                    className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
                  >
                    打开审计包
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Card 2: Direct FFmpeg MP4 Render (GPU Hardware Accel + Background Queue + Selective Clips) */}
        <section className="ios-card p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-[15px]">
              <Film size={18} style={{ color: "var(--ios-ai-text)" }} />
              <span>出口 2 · GPU 加速后台导出 MP4</span>
            </div>
            <span
              className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
              style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
            >
              支持缩小到后台 · 可勾选单条
            </span>
          </div>
          <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
            自动启用显卡硬编（NVENC / QSV / AMF，失败无感回退 CPU），渲染期间可随时缩小去剪下一部剧，不再阻塞界面。
          </p>

          {/* Clip selection controls */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold" style={{ color: "var(--ios-label-2)" }}>
                勾选要渲染的成片（已选 {selectedClipNos.length}/{props.session.clips.length} 条）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedClipNos(props.session.clips.map((c) => c.no))}
                  className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedClipNos(
                      props.session.clips
                        .filter((c) => (c.directorQuality?.totalScore ?? c.originality.totalScore) >= 85)
                        .map((c) => c.no),
                    )
                  }
                  className="ios-btn-tinted px-2 py-0.5 text-[10.5px] font-semibold"
                >
                  仅选高分(≥85)
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedClipNos([])}
                  className="ios-btn-glass px-2 py-0.5 text-[10.5px]"
                >
                  清空
                </button>
              </div>
            </div>

            <div className="max-h-48 overflow-y-auto ios-scroll space-y-1 pr-1">
              {props.session.clips.map((clip) => {
                const checked = selectedClipNos.includes(clip.no);
                return (
                  <div
                    key={`${props.session.sessionId}-sel-${clip.no}`}
                    className="ios-subcard px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
                  >
                    <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleClip(clip.no)}
                      />
                      <span className="font-mono font-bold shrink-0">#{String(clip.no).padStart(2, "0")}</span>
                      <span className="truncate font-medium">{clip.title}</span>
                      <span className="font-mono text-[10.5px] shrink-0" style={{ color: "var(--ios-label-3)" }}>
                        {fmtSec(clip.totalDurationSec)}
                      </span>
                      {clip.directorQuality && (
                        <span className="text-[10.5px] shrink-0" style={{ color: "var(--ios-ai-text)" }}>
                          导演{clip.directorQuality.totalScore}
                        </span>
                      )}
                    </label>
                    <button
                      type="button"
                      disabled={validationExportBlocked || clip.health?.status === "blocked"}
                      onClick={() => void guardValidationExport(() => props.onExportMp4([clip.no]))}
                      title={validationExportBlocked ? "请先回到 Step 2 解决红线违规" : `单独试导第 ${clip.no} 条 MP4`}
                      className="ios-btn-glass px-2 py-0.5 text-[10.5px] font-medium shrink-0"
                    >
                      试导此条
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={selectedClipNos.length === 0 || blockedSelectedClips.length > 0 || validationExportBlocked}
            onClick={() => void guardValidationExport(() => props.onExportMp4(selectedClipNos))}
            title={validationExportBlocked ? "请先回到 Step 2 解决红线违规" : undefined}
            className="ios-btn-primary ios-press w-full py-2.5 text-[13px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <Film size={14} />
            <span>
              选择目录并后台渲染已选 {selectedClipNos.length} 条 MP4
            </span>
          </button>

          {props.mp4QueuedNotice && (
            <div
              className="ios-subcard p-3 space-y-2 text-[12px]"
              style={{ border: "1px solid var(--ios-blue)" }}
            >
              <div className="font-semibold flex items-center gap-1.5" style={{ color: "var(--ios-blue-text)" }}>
                <CheckCircle2 size={14} />
                <span>已将 {props.mp4QueuedNotice.count} 条 MP4 加入后台 GPU 渲染队列（可在右下角任务坞查看进度）</span>
              </div>
              <button
                type="button"
                onClick={() => void props.onOpenPath(props.mp4QueuedNotice!.outputDir)}
                className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
              >
                打开输出目录
              </button>
            </div>
          )}

          {props.mp4Result && (
            <div
              className="ios-subcard p-3 space-y-2.5 text-[12px]"
              style={{
                border:
                  props.mp4Result.qcSummary && props.mp4Result.qcSummary.failed > 0
                    ? "1px solid var(--ios-red)"
                    : props.mp4Result.qcSummary && props.mp4Result.qcSummary.warned > 0
                    ? "1px solid var(--ios-orange)"
                    : "1px solid var(--ios-green)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold flex items-center gap-1.5" style={{ color: "var(--ios-green-text)" }}>
                  <CheckCircle2 size={14} />
                  <span>已渲染 {props.mp4Result.exportedFiles.length} 条混剪成片 MP4</span>
                </div>
                <ExportQcSummaryBadge
                  qcSummary={props.mp4Result.qcSummary}
                  label="成片质检"
                  passBg="var(--ios-green-tint)"
                />
              </div>

              <ExportQcSummaryList
                files={props.mp4Result.exportedFiles}
                keyPrefix="mashup-mp4"
                itemBg="var(--ios-inset)"
                maxHeightClass="max-h-40"
              />

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void props.onOpenPath(props.mp4Result!.outputDir)}
                  className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
                >
                  打开成片目录
                </button>
                {props.mp4Result.auditBundleDir && (
                  <button
                    type="button"
                    onClick={() => void props.onOpenPath(props.mp4Result!.auditBundleDir!)}
                    className="ios-btn-glass px-2.5 py-1 text-[11.5px]"
                  >
                    打开交付审计包
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* v1.1 混剪爆款标题 / 话题标签 / 高清封面运营套件 */}
      <PublishKitCard
        sessionId={props.session.sessionId}
        workflowKind="mashup"
        clipCount={props.session.clips.length}
        description={`基于全部 ${props.session.clips.length} 条混剪前贴金句与悬念断章，一键抽取 720p 封面并导出 发布运营表.csv，直接对接运营排期。`}
        onOpenPath={props.onOpenPath}
        onToast={props.onToast}
      />
    </div>
  );
}
