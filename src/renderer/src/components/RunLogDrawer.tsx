import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileArchive,
  FileText,
  GitCompare,
  Layers,
  Loader2,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { RunLedgerDto } from "../../../shared/duanju-ipc";
import { AppleSegmentedControl, AppleSheet } from "./AppleUi";

interface RunLogDrawerProps {
  open: boolean;
  onClose: () => void;
  ledger: RunLedgerDto | null;
  loading: boolean;
  exporting: boolean;
  exportMessage: string | null;
  onExportBundle: () => Promise<void>;
}

type LogTab = "stages" | "diffs" | "markdown";

export function RunLogDrawer({
  open,
  onClose,
  ledger,
  loading,
  exporting,
  exportMessage,
  onExportBundle,
}: RunLogDrawerProps) {
  const [tab, setTab] = useState<LogTab>("stages");
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!ledger?.markdownReport) return;
    try {
      await navigator.clipboard.writeText(ledger.markdownReport);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title={ledger ? `完整运行日志 · 《${ledger.dramaTitle}》` : "完整运行日志与改动账本"}
      subtitle={
        ledger
          ? `任务 ${ledger.jobId} · 总耗时 ${(ledger.totalElapsedMs / 1000).toFixed(1)}s · 全部 API Key 已自动脱敏`
          : "记录 AI 实读集数、OCR 清洗、04 音频复核三轮修正及每条改动前后对照"
      }
      widthClass="max-w-3xl"
      footer={
        <>
          <div className="text-[11.5px] truncate min-w-0 flex-1" style={{ color: "var(--ios-label-3)" }}>
            {exportMessage || "可一键导出：完整运行日志.md + 排片表.md + plan.tsv + QC联系表 + 原始记录.zip"}
          </div>
          <button
            type="button"
            disabled={!ledger?.markdownReport}
            onClick={() => void handleCopy()}
            className="ios-btn-glass ios-press px-3.5 py-2 text-[12px] font-medium flex items-center gap-1.5 disabled:opacity-40 shrink-0"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? "已复制全文" : "复制 Markdown"}</span>
          </button>
          <button
            type="button"
            disabled={!ledger || exporting}
            onClick={() => void onExportBundle()}
            className="ios-btn-primary ios-press px-4 py-2 text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-40 shrink-0"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <FileArchive size={13} />}
            <span>{exporting ? "正在打包…" : "导出完整审计包"}</span>
          </button>
        </>
      }
    >
      {loading ? (
        <div className="py-14 flex flex-col items-center justify-center gap-2.5">
          <Loader2 size={22} className="animate-spin" style={{ color: "var(--ios-blue)" }} />
          <span className="text-[12.5px]" style={{ color: "var(--ios-label-2)" }}>
            正在读取执行溯源账本…
          </span>
        </div>
      ) : !ledger ? (
        <div className="py-14 text-center space-y-2">
          <FileText size={28} className="mx-auto opacity-40" />
          <p className="text-[13px] font-medium" style={{ color: "var(--ios-label-2)" }}>
            当前排片暂无运行日志（可能是旧版本生成的历史会话）
          </p>
          <p className="text-[12px]" style={{ color: "var(--ios-label-3)" }}>
            重新生成排片后，这里会完整记录每个阶段耗时、AI 修改前后 Diff 与 04 音频复核结果。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* 顶部覆盖与质检摘要条 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="ios-subcard px-3 py-2.5">
              <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                AI 实读集数
              </div>
              <div
                className="text-[15px] font-bold tabular-nums mt-0.5"
                style={{
                  color:
                    ledger.coverageAudit.aiReadEpisodes >= ledger.coverageAudit.totalEpisodes
                      ? "var(--ios-green-text)"
                      : "var(--ios-orange-text)",
                }}
              >
                {ledger.coverageAudit.aiReadEpisodes} / {ledger.coverageAudit.totalEpisodes} 集
              </div>
            </div>
            <div className="ios-subcard px-3 py-2.5">
              <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                改动 Diff 记录
              </div>
              <div className="text-[15px] font-bold tabular-nums mt-0.5" style={{ color: "var(--ios-blue-text)" }}>
                {ledger.diffs.length} 处修改
              </div>
            </div>
            <div className="ios-subcard px-3 py-2.5">
              <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                04 音频复核
              </div>
              <div
                className="text-[15px] font-bold tabular-nums mt-0.5"
                style={{
                  color:
                    ledger.coverageAudit.audioGateViolationsLeft === 0
                      ? "var(--ios-green-text)"
                      : "var(--ios-orange-text)",
                }}
              >
                {ledger.coverageAudit.audioGateRounds} 轮 · 残余 {ledger.coverageAudit.audioGateViolationsLeft}
              </div>
            </div>
            <div className="ios-subcard px-3 py-2.5">
              <div className="text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                清洗噪点 / 兜底
              </div>
              <div className="text-[15px] font-bold tabular-nums mt-0.5">
                {ledger.coverageAudit.cjkNoiseFilteredCount} / {ledger.coverageAudit.fallbackRowNumbers.length} 条
              </div>
            </div>
          </div>

          {ledger.aiTelemetry && ledger.aiTelemetry.calls > 0 && (
            <div
              data-testid="run-log-ai-telemetry"
              className="ios-subcard px-3.5 py-2.5 text-[11.5px] flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-bold" style={{ color: "var(--ios-ai-text)" }}>
                  AI 调用实测统计：
                </span>
                <span>
                  成功 <strong>{ledger.aiTelemetry.succeeded}/{ledger.aiTelemetry.calls}</strong>（
                  <strong>{ledger.aiTelemetry.successRatePct.toFixed(1)}%</strong>）
                </span>
                <span>·</span>
                <span>
                  Token <strong>{ledger.aiTelemetry.totalTokens.toLocaleString()}</strong>
                  <span className="opacity-75">
                    {" "}
                    (入 {ledger.aiTelemetry.promptTokens.toLocaleString()} / 出{" "}
                    {ledger.aiTelemetry.completionTokens.toLocaleString()})
                  </span>
                </span>
                {ledger.aiTelemetry.jsonRepairedCount > 0 && (
                  <span>· JSON自愈 {ledger.aiTelemetry.jsonRepairedCount} 次</span>
                )}
                {ledger.aiTelemetry.finishLengthCount > 0 && (
                  <span style={{ color: "var(--ios-orange-text)" }}>
                    · 截断重试 {ledger.aiTelemetry.finishLengthCount} 次
                  </span>
                )}
              </div>
              <span className="font-mono text-[11px]" style={{ color: "var(--ios-label-3)" }}>
                均耗时 {(ledger.aiTelemetry.avgLatencyMs / 1000).toFixed(2)}s
              </span>
            </div>
          )}

          {ledger.coverageAudit.fallbackRowNumbers.length > 0 && (
            <div
              className="rounded-xl px-3.5 py-2 text-[12px] flex items-center gap-2"
              style={{
                background: "var(--ios-orange-tint)",
                border: "1px solid var(--ios-orange-border)",
                color: "var(--ios-orange-text)",
              }}
            >
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                本次第 {ledger.coverageAudit.fallbackRowNumbers.join(", ")} 条使用了本地规则兜底，已在排片卡片上明确标出。
              </span>
            </div>
          )}

          <AppleSegmentedControl<LogTab>
            size="sm"
            ariaLabel="运行日志视图切换"
            value={tab}
            onChange={setTab}
            options={[
              { value: "stages", label: `阶段耗时 (${ledger.stages.length})` },
              { value: "diffs", label: `改动前后 Diff (${ledger.diffs.length})` },
              { value: "markdown", label: "完整日志全文 (.md)" },
            ]}
          />

          {tab === "stages" && (
            <div className="ios-subcard overflow-hidden divide-y divide-[var(--ios-separator)]">
              {ledger.stages.map((st, idx) => (
                <div key={`${st.stage}-${idx}`} className="px-4 py-3 flex items-start justify-between gap-3 text-[12px]">
                  <div className="flex items-start gap-2.5 min-w-0">
                    {st.status === "skipped_cache" ? (
                      <Zap size={14} className="shrink-0 mt-0.5" style={{ color: "var(--ios-green)" }} />
                    ) : st.status === "done" ? (
                      <CheckCircle2 size={14} className="shrink-0 mt-0.5" style={{ color: "var(--ios-green)" }} />
                    ) : (
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: "var(--ios-orange)" }} />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold flex items-center gap-2">
                        <Layers size={11} className="opacity-60" />
                        <span>{st.stage}</span>
                        {st.status === "skipped_cache" && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-full"
                            style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                          >
                            命中缓存
                          </span>
                        )}
                        {st.status === "fallback" && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-full"
                            style={{ background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }}
                          >
                            降级/告警
                          </span>
                        )}
                      </div>
                      <p className="leading-relaxed select-text" style={{ color: "var(--ios-label-2)" }}>
                        {st.summary}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums shrink-0" style={{ color: "var(--ios-label-3)" }}>
                    {(st.elapsedMs / 1000).toFixed(2)}s
                  </span>
                </div>
              ))}
            </div>
          )}

          {tab === "diffs" && (
            <div className="ios-subcard overflow-hidden">
              {ledger.diffs.length === 0 ? (
                <div className="py-10 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
                  <GitCompare size={22} className="mx-auto mb-2 opacity-40" />
                  本次所有 AI 初选切点一次性通过 04 音频复核，未发生二次修正。
                </div>
              ) : (
                <div className="divide-y divide-[var(--ios-separator)]">
                  {ledger.diffs.map((d, idx) => (
                    <div key={idx} className="px-4 py-3 text-[12px] space-y-1.5 select-text">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="text-[10.5px] font-bold px-2 py-0.5 rounded-full tabular-nums"
                          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                        >
                          #{String(d.clipNo).padStart(2, "0")}
                        </span>
                        <span className="text-[11px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                          {d.round} · <code>{d.field}</code>
                        </span>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-2 text-[11.5px]">
                        <div
                          className="rounded-lg px-2.5 py-1.5"
                          style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
                        >
                          修正前：{d.beforeValue}
                        </div>
                        <div
                          className="rounded-lg px-2.5 py-1.5"
                          style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                        >
                          修正后：{d.afterValue}
                        </div>
                      </div>
                      <div className="text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
                        原因：{d.reason}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "markdown" && (
            <pre
              className="ios-subcard p-4 text-[11.5px] font-mono whitespace-pre-wrap break-words leading-relaxed select-text max-h-[52vh] overflow-y-auto ios-scroll"
              style={{ color: "var(--ios-label-2)" }}
            >
              {ledger.markdownReport}
            </pre>
          )}
        </div>
      )}
    </AppleSheet>
  );
}
