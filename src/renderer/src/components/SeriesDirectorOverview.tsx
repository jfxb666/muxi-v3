import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileText,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { useId } from "react";
import type { CutPlanSessionDto } from "../../../shared/duanju-ipc";
import { DramaCoverageTimeline, fmtMinSec } from "./AppleUi";
import { BatchHealthBanner } from "./ClipHealthBadge";

interface SeriesDirectorOverviewProps {
  session: CutPlanSessionDto;
  safeTotal: number;
  sourceLabel: string;
  avgQuality: string;
  highlightedNo: number | null;
  reportExpanded: boolean;
  onToggleReportExpanded: () => void;
  lockedRowNos: number[];
  healthSummary?: CutPlanSessionDto["healthSummary"];
  pendingCount?: number;
  repairableCount?: number;
  repairDisabledReason?: string;
  busyReason?: string;
  busyId?: string;
  clearingFp: boolean;
  rerunningAi?: boolean;
  repairingAll: boolean;
  onBackToStep1: () => void;
  onNextToStep3: () => void;
  onRerunAi?: (lockedRowNos?: number[]) => Promise<void>;
  onOpenRunLog?: () => void;
  onResetFingerprints: () => Promise<void>;
  onSelectClip: (clipNo: number) => void;
  onFilterBlocked: () => void;
  onFilterRepaired: () => void;
  onRepairAll?: () => void;
}

export function SeriesDirectorOverview({
  session,
  safeTotal,
  sourceLabel,
  avgQuality,
  highlightedNo,
  reportExpanded,
  onToggleReportExpanded,
  lockedRowNos,
  healthSummary = session.healthSummary,
  pendingCount,
  repairableCount,
  repairDisabledReason,
  busyReason,
  busyId,
  clearingFp,
  rerunningAi,
  repairingAll,
  onBackToStep1,
  onNextToStep3,
  onRerunAi,
  onOpenRunLog,
  onResetFingerprints,
  onSelectClip,
  onFilterBlocked,
  onFilterRepaired,
  onRepairAll,
}: SeriesDirectorOverviewProps) {
  const reasonId = useId();
  const rerunReason = busyReason ?? (rerunningAi ? "正在重排方案，请等待完成。"
    : !session.rows.length ? "请先生成排片方案。"
    : lockedRowNos.length >= session.rows.length ? "全部成片已锁定，请先解锁要重排的成片。" : undefined);
  const busyProps = { disabled: Boolean(busyReason), title: busyReason, "aria-describedby": busyReason ? busyId : undefined };
  const rerunProps = {
    disabled: Boolean(rerunReason),
    "aria-describedby": busyReason ? busyId : rerunReason ? reasonId : undefined,
    title: rerunReason ?? (lockedRowNos.length
      ? `保留已锁定的 ${lockedRowNos.length} 条，仅重排剩余 ${session.rows.length - lockedRowNos.length} 条`
      : session.plannerUsed === "cloud_ai" ? "复用本地缓存，用当前 AI 模型重新排片" : "使用本地规则重新排片（免重跑 OCR）"),
  };
  return (
    <section className="ios-card muxi-surface p-5 space-y-4 min-w-0">
      <div className="space-y-1.5">
        <div className="review-heading">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h1 className="muxi-page-title">
              《{session.dramaTitle}》· {session.rows.length} 条排片方案
            </h1>
            {pendingCount != null && repairableCount != null && (
              <span className="text-[12px] tabular-nums">
                待处理 {pendingCount} 条 · 可批量复检 {repairableCount} 条
              </span>
            )}
            <span
              className="hidden md:inline-flex items-center text-[10.5px] font-medium px-2 py-0.5 rounded-full shrink-0"
              style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
              title="键盘上下方向键快速切换审片卡片"
            >
              ↑/↓ 切条
            </span>
            <span
              className="text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full flex items-center gap-1 shrink-0"
              style={{
                background: session.validation.passed
                  ? "var(--ios-green-tint)"
                  : "var(--ios-orange-tint)",
                color: session.validation.passed
                  ? "var(--ios-green-text)"
                  : "var(--ios-orange-text)",
              }}
            >
              {session.validation.passed ? (
                <>
                  <CheckCircle2 size={12} />
                  <span>硬规则校验通过</span>
                </>
              ) : (
                <>
                  <AlertTriangle size={12} />
                  <span>存在待微调项</span>
                </>
              )}
            </span>

            {session.analysisModeUsed === "vision_direct" && (
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full ios-btn-ai flex items-center gap-1 shrink-0">
                <Eye size={11} />
                <span>
                  {session.visionQualityUsed === "director" ? "导演高清精看" : "视觉直看免 OCR"}
                </span>
              </span>
            )}
            {session.analysisModeUsed === "text_ai" && (
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full ios-btn-ai flex items-center gap-1 shrink-0">
                <Brain size={11} />
                <span>AI 深度思考选点</span>
              </span>
            )}
            {session.pacingStrategyUsed && session.pacingStrategyUsed !== "balanced" && (
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                {session.pacingStrategyUsed === "front_70_30" ? "黄金前段 7:3" : "前段加权 6:4"}
              </span>
            )}
            {session.cacheHits &&
              (session.cacheHits.audio ||
                session.cacheHits.subtitles ||
                session.cacheHits.directorBatches > 0) && (
                <span
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full flex items-center gap-1 shrink-0"
                  style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                  title="本次命中了本地素材指纹缓存，大幅跳过重复音频/字幕/分镜分析"
                >
                  <Zap size={10} />
                  <span>缓存加速</span>
                </span>
              )}
            {session.aiTelemetry && session.aiTelemetry.calls > 0 && (
              <span
                data-testid="series-ai-telemetry-pill"
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                style={
                  session.aiTelemetry.failed === 0
                    ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                    : { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                }
                title={`AI 调用 ${session.aiTelemetry.succeeded}/${session.aiTelemetry.calls} 成功（${session.aiTelemetry.successRatePct.toFixed(1)}%），Token ${session.aiTelemetry.totalTokens}`}
              >
                AI 成功 {session.aiTelemetry.succeeded}/{session.aiTelemetry.calls} ·{" "}
                {session.aiTelemetry.totalTokens.toLocaleString()} tok
              </span>
            )}
          </div>

          <div className="review-actions">
            {!session.directorReport && !session.aiSummary && onRerunAi && (
              <button
                type="button"
                {...rerunProps}
                onClick={() => void onRerunAi(lockedRowNos)}
                className="muxi-pill-action ios-press py-1 text-[11px] disabled:opacity-50"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                {rerunningAi ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                <span>
                  {rerunningAi
                    ? "本地重排中…"
                    : lockedRowNos.length > 0
                    ? `仅重排未锁定 (${Math.max(0, session.rows.length - lockedRowNos.length)} 条)`
                    : session.plannerUsed === "cloud_ai"
                    ? "重新 AI 审核"
                    : "本地重新排片"}
                </span>
              </button>
            )}
            <button
              type="button"
              {...busyProps}
              onClick={onBackToStep1}
              className="ios-btn-glass ios-press px-3.5 py-2 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft size={14} />
              <span>改素材/参数</span>
            </button>
            <button
              type="button"
              {...busyProps}
              onClick={onNextToStep3}
              className="ios-btn-primary ios-press px-4.5 py-2 text-[12.5px] font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <span>下一步：导入剪映草稿</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </div>

        <p className="text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
          先检查未通过的切点，再试听首尾。锁定满意的方案，重排时可保留这些条目。
        </p>
        {busyReason && <p id={busyId} role="status" className="tone-warn text-[12px]">{busyReason}</p>}
        {!busyReason && onRerunAi && rerunReason && <p id={reasonId} className="tone-warn text-[12px]">{rerunReason}</p>}
      </div>

      {/* 一体化 Apple Health 统计横条 */}
      <div
        className="review-metrics"
        style={{
          background: "var(--ios-subcard)",
          border: "1px solid var(--ios-separator)",
        }}
      >
        <div className="px-4">
          <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
            时长跨度
          </div>
          <div className="text-[13.5px] font-semibold tabular-nums mt-0.5">
            {fmtMinSec(session.validation.minTotalSec)} – {fmtMinSec(session.validation.maxTotalSec)}
          </div>
        </div>

        <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
          <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
            唯一结尾 · 已评分切点均分
          </div>
          <div
            className="text-[13.5px] font-semibold tabular-nums mt-0.5"
            style={{ color: "var(--ios-blue-text)" }}
          >
            {session.validation.uniqueEndings}/{session.rows.length} 唯一 · ★ {avgQuality}
          </div>
        </div>

        <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
          <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
            句尾静音卡点
          </div>
          <div
            className="text-[13.5px] font-semibold tabular-nums mt-0.5"
            style={{ color: session.validation.audioPassCount === session.rows.length
              ? "var(--ios-green-text)" : "var(--ios-orange-text)" }}
          >
            {session.validation.audioPassCount} / {session.rows.length} 通过
          </div>
        </div>

        <div className="px-4" style={{ borderLeft: "1px solid var(--ios-separator)" }}>
          <div className="text-[11px] font-medium" style={{ color: "var(--ios-label-3)" }}>
            识别链路与附加项
          </div>
          <div className="text-[12.5px] font-semibold mt-0.5 truncate" title={sourceLabel}>
            {sourceLabel}
            {session.overlay ? " · 含模板" : ""}
            {session.rows.some((r) => Boolean(r.outroId)) ? " · 含片尾" : ""}
          </div>
        </div>
      </div>

      {healthSummary && healthSummary.total > 0 && (
        <BatchHealthBanner
          summary={healthSummary}
          repairableCount={repairableCount}
          disabledReason={busyReason ?? repairDisabledReason}
          onFilterBlocked={onFilterBlocked}
          onFilterRepaired={onFilterRepaired}
          repairingAll={repairingAll}
          onRepairAll={onRepairAll}
        />
      )}

      {session.validation.violations.length > 0 && (
        <div
          role="status"
          className="rounded-2xl px-3.5 py-2.5 text-[12px] space-y-1"
          style={{
            background: "var(--ios-red-tint)",
            border: "1px solid var(--ios-red-border)",
            color: "var(--ios-red-text)",
          }}
        >
          {session.validation.violations.map((v, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <span>{v}</span>
            </div>
          ))}
        </div>
      )}

      {session.validation.warnings.length > 0 && (
        <div
          className="rounded-2xl px-3.5 py-2.5 text-[12px] space-y-1"
          style={{
            background: "var(--ios-orange-tint)",
            border: "1px solid var(--ios-orange-border)",
            color: "var(--ios-orange-text)",
          }}
        >
          {session.validation.warnings.slice(0, 4).map((w, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <Info size={14} className="shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* AI 全剧导演策划总纲 */}
      {(session.directorReport || session.aiSummary) && (
        <div
          className="rounded-2xl px-4 py-3 text-[12px] space-y-2"
          style={{
            background: "var(--ios-ai-tint)",
            border: "1px solid var(--ios-ai-border)",
            color: "var(--ios-label)",
          }}
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <Sparkles size={15} className="shrink-0 mt-0.5" style={{ color: "var(--ios-ai-text)" }} />
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2 font-semibold text-[11.5px]" style={{ color: "var(--ios-ai-text)" }}>
                  <span>AI 导演策划总纲{session.aiModelUsed ? `（${session.aiModelUsed}）` : ""}</span>
                  {session.runLedgerSummary && (
                    <span
                      className="text-[10.5px] px-2 py-0.5 rounded-full tabular-nums"
                      style={{
                        background:
                          session.runLedgerSummary.aiReadEpisodes >= session.runLedgerSummary.totalEpisodes &&
                          session.runLedgerSummary.totalEpisodes > 0
                            ? "var(--ios-green-tint)"
                            : "var(--ios-inset)",
                        color:
                          session.runLedgerSummary.aiReadEpisodes >= session.runLedgerSummary.totalEpisodes &&
                          session.runLedgerSummary.totalEpisodes > 0
                            ? "var(--ios-green-text)"
                            : "var(--ios-label-2)",
                      }}
                    >
                      实读 {session.runLedgerSummary.aiReadEpisodes}/{session.runLedgerSummary.totalEpisodes} 集
                    </span>
                  )}
                  {session.runLedgerSummary && session.runLedgerSummary.audioGateRounds > 0 && (
                    <span
                      className="text-[10.5px] px-2 py-0.5 rounded-full tabular-nums"
                      style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                    >
                      04 复核 {session.runLedgerSummary.audioGateRounds} 轮 · {session.runLedgerSummary.diffCount} 处记录
                    </span>
                  )}
                  {(session.avoidedPublishedCount ?? 0) > 0 && (
                    <span
                      className="inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                      style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                    >
                      <ShieldCheck size={10} />
                      <span>二刷防撞库：已避让历史 {session.avoidedPublishedCount} 条</span>
                      <button
                        type="button"
                        {...busyProps}
                        disabled={clearingFp || Boolean(busyReason)}
                        aria-label="重置短剧历史防撞库"
                        title={busyReason ?? "重置短剧历史防撞库"}
                        onClick={() => void onResetFingerprints()}
                        className="underline ml-1 hover:opacity-80 disabled:opacity-40"
                      >
                        {clearingFp ? "清空中…" : "重置"}
                      </button>
                    </span>
                  )}
                </div>
                <p className="leading-relaxed select-text" style={{ color: "var(--ios-label-2)" }}>
                  {session.directorReport?.logline || session.aiSummary}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onRerunAi && (
                <button
                  type="button"
                  {...rerunProps}
                  onClick={() => void onRerunAi(lockedRowNos)}
                  className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                  style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
                >
                  {rerunningAi ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                  <span>
                    {rerunningAi
                      ? "重审中…"
                      : lockedRowNos.length > 0
                      ? `仅重排未锁定 (${Math.max(0, session.rows.length - lockedRowNos.length)} 条)`
                      : session.plannerUsed === "cloud_ai"
                      ? "重新 AI 审核"
                      : "本地重新排片"}
                  </span>
                </button>
              )}
              {onOpenRunLog && (
                <button
                  type="button"
                  onClick={onOpenRunLog}
                  className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1"
                  style={{ background: "var(--ios-card)", color: "var(--ios-blue-text)" }}
                >
                  <FileText size={11} />
                  <span>运行日志</span>
                </button>
              )}
              {session.directorReport && (
                <button
                  type="button"
                  onClick={onToggleReportExpanded}
                  aria-expanded={reportExpanded}
                  aria-label={reportExpanded ? "收起总纲" : "展开剧情"}
                  title={reportExpanded ? "收起总纲" : "展开剧情"}
                  className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                  style={{ background: "var(--ios-card)", color: "var(--ios-label-2)" }}
                >
                  <span>{reportExpanded ? "收起总纲" : "展开剧情"}</span>
                  {reportExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
          </div>

          {reportExpanded && session.directorReport && (
            <div
              className="pt-2 space-y-1.5 text-[11.5px] leading-relaxed select-text"
              style={{ borderTop: "1px solid var(--ios-ai-border)", color: "var(--ios-label-2)" }}
            >
              {session.directorReport.mainPlot && (
                <div>
                  <strong style={{ color: "var(--ios-label)" }}>全剧脉络：</strong>
                  {session.directorReport.mainPlot}
                </div>
              )}
              {session.directorReport.characterConflicts.length > 0 && (
                <div>
                  <strong style={{ color: "var(--ios-label)" }}>人物冲突：</strong>
                  {session.directorReport.characterConflicts.join("；")}
                </div>
              )}
              {session.directorReport.climaxMap.length > 0 && (
                <div>
                  <strong style={{ color: "var(--ios-label)" }}>高潮爽点分布：</strong>
                  {session.directorReport.climaxMap.join("；")}
                </div>
              )}
              {session.directorReport.pacingRationale && (
                <div>
                  <strong style={{ color: "var(--ios-label)" }}>本批排布逻辑：</strong>
                  {session.directorReport.pacingRationale}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 整剧时间轴错落覆盖地图 */}
      <DramaCoverageTimeline
        totalDurationSec={safeTotal}
        rows={session.rows}
        highlightedNo={highlightedNo}
        onSelectClip={onSelectClip}
      />
    </section>
  );
}
