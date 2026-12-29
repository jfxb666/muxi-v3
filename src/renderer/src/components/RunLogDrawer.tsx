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
import { useId, useState } from "react";
import { redactUiMessage } from "../../../shared/ui-error";
import type { RunLedgerDto } from "../../../shared/duanju-ipc";
import { AppleSegmentedControl, AppleSheet } from "./AppleUi";

/** Use the same scrubbed text in visible details, titles and the clipboard. */
export function safeRunText(text: string) {
  return redactUiMessage(text)
    .replace(/(?:https?|file):\/\/[^\s)]+/gi, "[链接已隐藏]")
    .replace(/(?:\b[a-z]:[\\/]|\\\\|(?:^|\s)\/(?:home|Users|var|tmp|mnt|private)\/)[^\r\n，；。]*/gim, "[路径已隐藏]")
    .replace(/^\s*at\s+.+$/gm, "");
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

/** Only accept identifiers supplied by the ledger. Never use a job ID as a diagnostic ID. */
export function RunDiagnostics({ source }: { source: object }) {
  const data = record(source);
  const fields = [data, record(data.uiError), record(data.error), record(data.metrics)];
  const read = (key: string) => fields.map((field) => field[key]).find((value): value is string =>
    typeof value === "string" && /^[\w.:-]{1,100}$/.test(value) && safeRunText(value) === value);
  const code = read("errorCode") || read("code");
  const id = read("diagnosticId");
  if (!code && !id) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] select-text [overflow-wrap:anywhere]">
      {code && <span>错误码 <code>{code}</code></span>}
      {id && <span>诊断 ID <code>{id}</code></span>}
    </div>
  );
}

const stageLabels: Record<RunLedgerDto["stages"][number]["stage"], string> = {
  probe: "素材探测", overlay: "模板处理", ocr: "字幕识别", whisper: "语音识别", audio: "音频分析",
  ai_pass1_chunks: "AI 分段分析", ai_pass2_rank: "AI 排序", dp_pair: "切点配对", audio_gate_04: "音频复核",
  thumbs: "缩略图", export: "交付导出",
};
const statusLabels = { skipped_cache: "命中缓存", done: "完成", fallback: "降级或告警", failed: "失败" };

export function RunLogStages({ stages }: Pick<RunLedgerDto, "stages">) {
  if (!stages.length) return <p role="status">暂无阶段记录</p>;
  return (
    <div className="ios-subcard divide-y divide-[var(--ios-separator)] [overflow-wrap:anywhere]">
      {stages.map((stage, index) => {
        const { status } = stage;
        const Icon = status === "skipped_cache" ? Zap : status === "done" ? CheckCircle2 : AlertTriangle;
        const tone = status === "failed" ? "tone-danger" : status === "fallback" ? "tone-warn" : "tone-good";
        return (
          <div key={`${stage.stage}-${index}`} className="px-4 py-3 space-y-1 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <Layers size={13} aria-hidden="true" />
              <strong>{stageLabels[stage.stage] || stage.stage}</strong>
              <span className={`inline-flex items-center gap-1 ${tone}`}>
                <Icon size={14} aria-hidden="true" />{statusLabels[status]}
              </span>
              <span className="ml-auto font-mono tabular-nums">{(stage.elapsedMs / 1000).toFixed(2)}s</span>
            </div>
            <RunDiagnostics source={stage} />
            {stage.summary && (
              <details>
                <summary className="cursor-pointer text-[color:var(--ios-blue-text)]">查看阶段说明</summary>
                <p className="select-text whitespace-pre-wrap">{safeRunText(stage.summary)}</p>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}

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

export function RunLogDrawer(props: RunLogDrawerProps) {
  return props.open ? <RunLogContent key={props.ledger?.jobId} {...props} /> : null;
}

function RunLogContent({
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

  const reasonId = useId();
  const copyReason = loading ? "正在加载日志，请稍候" : !ledger?.markdownReport ? "暂无 Markdown 可复制" : undefined;
  const exportReason = loading ? "正在加载日志，请稍候" : !ledger ? "暂无可导出的运行记录"
    : exporting ? "正在打包，请稍候" : undefined;

  const handleCopy = async () => {
    if (!ledger?.markdownReport) return;
    try {
      await navigator.clipboard.writeText(safeRunText(ledger.markdownReport));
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
      title={ledger ? `完整运行日志 · 《${safeRunText(ledger.dramaTitle)}》` : "完整运行日志与改动账本"}
      subtitle={
        ledger
          ? `任务 ${safeRunText(ledger.jobId)} · 总耗时 ${(ledger.totalElapsedMs / 1000).toFixed(1)}s · 敏感详情默认折叠`
          : "记录 AI 实读集数、OCR 清洗、04 音频复核三轮修正及每条改动前后对照"
      }
      widthClass="max-w-3xl"
      footer={
        <>
          <div className="text-[12px] min-w-0 flex-1 [overflow-wrap:anywhere]" style={{ color: "var(--ios-label-2)" }}>
            {exportMessage ? safeRunText(exportMessage) : "审计包包含运行日志、排片表和质检记录。"}
            {(copyReason || exportReason) && <p id={reasonId}>{[...new Set([copyReason, exportReason].filter(Boolean))].join("，")}</p>}
          </div>
          <button
            type="button"
            disabled={Boolean(copyReason)}
            title={copyReason}
            aria-describedby={copyReason ? reasonId : undefined}
            onClick={() => void handleCopy()}
            className="ios-btn-glass ios-press px-3.5 py-2 text-[12px] font-medium flex items-center gap-1.5 disabled:opacity-40 shrink-0"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? "已复制全文" : "复制 Markdown"}</span>
          </button>
          <button
            type="button"
            disabled={Boolean(exportReason)}
            title={exportReason}
            aria-describedby={exportReason ? reasonId : undefined}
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

          <RunDiagnostics source={ledger} />
          {ledger.warnings?.length > 0 && (
            <details className="ios-subcard px-4 py-3 text-[12px] [overflow-wrap:anywhere]">
              <summary className="cursor-pointer tone-warn">查看运行提醒（{ledger.warnings.length}）</summary>
              {ledger.warnings.map((warning, index) => <p key={index}>{safeRunText(warning)}</p>)}
            </details>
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

          {tab === "stages" && <RunLogStages stages={ledger.stages} />}

          {tab === "diffs" && (
            <div className="ios-subcard overflow-hidden">
              {ledger.diffs.length === 0 ? (
                <div className="py-10 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
                  <GitCompare size={22} className="mx-auto mb-2 opacity-40" />
                  本次没有记录切点修改。
                </div>
              ) : (
                <div className="divide-y divide-[var(--ios-separator)]">
                  {ledger.diffs.map((d, idx) => (
                    <details key={idx} className="px-4 py-3 text-[12px] space-y-1.5 select-text [overflow-wrap:anywhere]">
                      <summary className="cursor-pointer">
                        <span
                          className="text-[10.5px] font-bold px-2 py-0.5 rounded-full tabular-nums"
                          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                        >
                          #{String(d.clipNo).padStart(2, "0")}
                        </span>
                        <span className="text-[11px] font-semibold" style={{ color: "var(--ios-label-2)" }}>
                          {safeRunText(d.round)} · <code>{d.field}</code> · 查看改动前后
                        </span>
                      </summary>
                      <div className="grid sm:grid-cols-2 gap-2 text-[11.5px]">
                        <div
                          className="rounded-lg px-2.5 py-1.5"
                          style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
                        >
                          修正前：{safeRunText(d.beforeValue)}
                        </div>
                        <div
                          className="rounded-lg px-2.5 py-1.5"
                          style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                        >
                          修正后：{safeRunText(d.afterValue)}
                        </div>
                      </div>
                      <div className="text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
                        原因：{safeRunText(d.reason)}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "markdown" && (
            <details>
              <summary className="cursor-pointer text-[12px]">查看脱敏后的 Markdown 详情</summary>
              <pre
                className="ios-subcard p-4 text-[11.5px] font-mono whitespace-pre-wrap break-words leading-relaxed select-text max-h-[52vh] overflow-y-auto ios-scroll"
                style={{ color: "var(--ios-label-2)" }}
              >
                {safeRunText(ledger.markdownReport || "暂无 Markdown 记录")}
              </pre>
            </details>
          )}
        </div>
      )}
    </AppleSheet>
  );
}
