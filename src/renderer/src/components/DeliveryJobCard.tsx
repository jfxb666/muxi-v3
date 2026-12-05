import { useState } from "react";
import { ClipboardList, Film, FolderOpen, History, Loader2, RefreshCcw, RotateCcw, Scissors, Square, XCircle } from "lucide-react";
import { Chip, formatDateTime, ProgressBar } from "./ui";
import { canRetry, deliveryErrorCopy, deliveryStageCopy } from "../lib/delivery-copy";
import { deliveryEvidence } from "../lib/delivery-evidence";
import { manifestLines, manifestSummary, readManifest } from "../lib/draft-manifest-view";
import { buildCheckReport, copyText, failedCheckLines } from "../lib/delivery-report";
import { failureDraft, failureDraftText } from "../lib/delivery-failure-draft";
import { redoCostLine } from "../lib/delivery-budget";
import { timingLine } from "../lib/delivery-timings";
import type { TimingBaseline } from "../lib/delivery-timings";
import { troubleshootingFor } from "../lib/delivery-troubleshooting";
import { ACTIVE, JOB_STATUS, TARGET_LABEL } from "../lib/delivery-labels";
import { recoveryNote } from "../lib/delivery-queue";
import { recreateNote } from "../lib/delivery-mode-note";
import { provenanceLine, provenanceState, provenanceWarning, recreateAvailability } from "../lib/delivery-provenance";
import { elapsedSince, estimateRemaining, formatDuration as formatElapsed } from "../lib/delivery-timing";
import type { DeliveryJobViewDto as DeliveryJobRow } from "../../../shared/schemas/delivery-ipc";
import { failureFocusText, failureSegmentIndex } from "../lib/delivery-failure-focus";

/**
 * 一条交付任务卡片。
 *
 * 从面板里单独拆出来，是为了能在没有主进程、没有 IPC 的渲染测试里直接渲染它：
 * 「哪个按钮在哪个状态下出现」这件事，以前只能靠人工点。
 */
export function DeliveryJobCard({
  target,
  job,
  nowMs,
  busy,
  onRetry,
  onCancel,
  onRecreate,
  onDiagnose,
  onTimeline,
  baseline,
  selectedPlanSha,
  selectedPlanDurationMs,
  comparison,
  onFixSegment,
}: {
  target: "mp4" | "jianying";
  job: DeliveryJobRow | null;
  nowMs: number;
  busy: string;
  onRetry: () => void;
  onCancel: () => void;
  onRecreate: () => void;
  onDiagnose: () => void;
  onTimeline: () => void;
  /** 同项目同目标的历史耗时基准；`null` 表示还没有累计够样本。 */
  baseline?: TimingBaseline | null;
  /** 面板上当前选中的计划指纹；用来判断这条交付用的是不是它。 */
  selectedPlanSha?: string | null;
  /** 选中计划的时长（毫秒）：漂移提示要顺带说出「重做要多久」。 */
  selectedPlanDurationMs?: number | null;
  /** 同一计划同一目标「上次成功」的对照结论；`null` 表示没有可比的上一次。 */
  comparison?: string | null;
  /** 失败指到某一段时，把编辑器滚到那一段；没有段号时不渲染这个入口。 */
  onFixSegment?: () => void;
}) {
  const meta = job ? JOB_STATUS[job.status] ?? { label: job.status, tone: "neutral" as const } : null;
  const running = job ? ACTIVE.has(job.status) : false;
  const percent = job?.progress?.percent ?? null;
  const elapsed = job ? elapsedSince(job.startedAt, nowMs) : null;
  const remainingEstimate =
    job && job.status === "running"
      ? estimateRemaining({ elapsedMs: elapsed, percent, baselineMedianMs: baseline?.sufficient ? baseline.medianPortMs : null })
      : null;
  const remainingText = remainingEstimate?.exceeded
    ? "已超过平时用时"
    : remainingEstimate?.ms != null
    ? `约剩 ${formatElapsed(remainingEstimate.ms)}${remainingEstimate.source === "baseline" ? "（按历史中位数）" : ""}`
    : null;
  const failedChecks = (job?.checks ?? []).filter((check) => check.status === "fail");
  const provenance = provenanceLine(job);
  const provenanceOff =
    job !== null && selectedPlanSha
      ? provenanceState(job, { planVersion: job.planVersion ?? 0, specSha256: selectedPlanSha }) === "mismatch"
      : false;
  const recreate = job ? recreateAvailability({ status: job.status, provenanceOff }) : null;
  const provenanceHint = provenanceOff
    ? provenanceWarning(job, { planVersion: job?.planVersion ?? 0, specSha256: selectedPlanSha ?? "" })
    : null;
  // 只说「不一致」等于把决定丢回去；顺带给出重做的代价，用户才好在同一行决断。
  const redoCost = provenanceOff ? redoCostLine(selectedPlanDurationMs) : null;
  // 失败项默认只摊前两条；更多的与证据收进展开区，避免卡片被一条长错误撑开。
  const failureLines = failedCheckLines(job?.checks ?? []);
  const draftFacts = failureDraft(job?.facts);
  const draftLine = failureDraftText(draftFacts);
  const [showFailures, setShowFailures] = useState(false);
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const [showSteps, setShowSteps] = useState(false);
  // 一句话说「发生了什么」在卡片上，具体动作收进排查清单——两者不该抢同一行。
  const guide = job?.status === "failed" ? troubleshootingFor(job.error?.code) : null;
  // 只有终态才谈证据：排队中的任务没有 checks，显示「未校验」会吓人。
  const modeNote = job ? recreateNote(job) : null;
  const focusText = job ? failureFocusText(failureSegmentIndex(job)) : null;
  const evidence = job && ["succeeded", "failed", "cancelled"].includes(job.status) ? deliveryEvidence(job.checks, target) : [];
  // 草稿的素材清单只对剪映侧有意义（MP4 侧的 segments 就是成片本身）（§26.58）。
  const manifest = target === "jianying" && job ? readManifest(job.facts) : null;
  const Icon = target === "mp4" ? Film : Scissors;

  return (
    <div className="rounded-lg p-2.5" style={{ border: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
      <div className="flex items-center gap-2">
        <Icon size={12} style={{ color: "var(--color-text-muted)" }} />
        <span className="text-[10.5px]" style={{ color: "var(--color-text)" }} title={job ? `交付档位 v${job.profileVersion}` : undefined}>{TARGET_LABEL[target]}</span>
        <span className="ml-auto flex items-center gap-1.5">
          {job && <Chip tone={meta!.tone}>{meta!.label}</Chip>}
          {job && job.attempt > 0 && (
            <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>第 {job.attempt}/{job.maxAttempts} 次</span>
          )}
        </span>
      </div>

      {job ? (
        <>
          <div className="mt-2">
            <ProgressBar
              value={job.status === "succeeded" ? 100 : percent ?? (running ? 0 : job.status === "failed" ? 100 : 0)}
              tone={job.status === "failed" ? "danger" : job.status === "succeeded" ? "mint" : "primary"}
              indeterminate={running && percent == null}
              ariaLabel={`${TARGET_LABEL[target]}进度`}
            />
          </div>
          {provenance && (
            <div
              className="mt-1 flex flex-wrap items-center gap-1 text-[9px]"
              style={{ color: provenanceOff ? "var(--color-warning)" : "var(--color-text-dim)" }}
              data-testid="job-provenance"
              title={provenanceHint ?? "版本号会重排、标题会改，只有指纹不变"}
            >
              {provenance}
              {provenanceOff && <span>· 与当前选中版本不一致</span>}
            </div>
          )}
          {redoCost && (
            <div className="text-[9px]" style={{ color: "var(--color-text-dim)" }} data-testid="redo-cost">
              {redoCost}
            </div>
          )}
          {comparison && (
            <div
              className="mt-0.5 text-[9px]"
              style={{ color: "var(--color-text-dim)" }}
              data-testid="job-comparison"
              title="同一计划的同一目标，上一次成功是什么情况"
            >
              {comparison}
            </div>
          )}

          <div className="mt-1.5 text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
            {job.status === "succeeded"
              ? `已完成${job.finishedAt ? ` · ${formatDateTime(job.finishedAt)}` : ""}${
                  timingLine({
                    portMs: job.timings?.portMs,
                    qaMs: job.timings?.qaMs,
                    baseline,
                  })
                    ? ` · ${timingLine({ portMs: job.timings?.portMs, qaMs: job.timings?.qaMs, baseline })}`
                    : ""
                }`
              : job.status === "failed"
              ? `${deliveryErrorCopy(job.error?.code).title}${job.error?.message ? `：${job.error.message}` : ""}`
              : job.status === "cancelled"
              ? "已取消"
              : job.progress
              ? `${deliveryStageCopy(job.progress.stage)}${percent != null ? ` · ${percent}%` : ""}${elapsed != null ? ` · 已用 ${formatElapsed(elapsed)}` : ""}${remainingText != null ? ` · ${remainingText}` : ""}`
              : elapsed != null
              ? `等待执行 · 已用 ${formatElapsed(elapsed)}`
              : "等待执行"}
          </div>
          {evidence.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {manifest && (
                <details data-testid="draft-manifest" className="mt-1 w-full">
                  <summary className="cursor-pointer text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                    {manifestSummary(manifest)}
                  </summary>
                  <ul className="mt-1 space-y-0.5 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                    {manifestLines(manifest).map((line) => (
                      <li key={line} className="truncate" title={line}>{line}</li>
                    ))}
                  </ul>
                </details>
              )}
              {evidence.map((item) => (
                <span key={item.id} title={item.detail || item.label}>
                  <Chip tone={item.tone}>{item.label}</Chip>
                </span>
              ))}
            </div>
          )}
          {focusText && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="job-fix-segment">
              <span className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{focusText}</span>
              {onFixSegment && (
                <button type="button" className="mui-chip text-[9px]" disabled={busy !== ""} onClick={onFixSegment}>
                  去改这一段
                </button>
              )}
            </div>
          )}
          {modeNote && (
            <div
              className="mt-1 text-[9px]"
              data-testid="job-mode-note"
              style={{ color: modeNote.tone === "danger" ? "var(--color-warning, #f59e0b)" : "var(--color-text-dim)" }}
            >
              {modeNote.text}
            </div>
          )}
          {recoveryNote(job) && (
            <div className="mt-1 text-[9px]" data-testid="job-recovery" style={{ color: "var(--color-text-dim)" }}>
              {recoveryNote(job)}
            </div>
          )}
          {job.status === "failed" && (
            <div className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }}>
              {deliveryErrorCopy(job.error?.code).hint}
            </div>
          )}
          {guide && (
            <div className="mt-1" data-testid="troubleshooting">
              <button
                className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
                aria-expanded={showSteps}
                onClick={() => setShowSteps((value) => !value)}
                title="这个错误码对应的一到三步可执行动作"
              >
                {showSteps ? "收起排查清单" : "排查清单（" + guide.steps.length + " 步）"}
              </button>
              {showSteps && (
                <ol className="mt-1 ml-4 list-decimal space-y-0.5 text-[9px]" style={{ color: "var(--color-text-muted)" }}>
                  {guide.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              )}
            </div>
          )}
          {failureLines.length > 0 && (
            <div className="mt-1" data-testid="failed-checks">
              <ul className="space-y-0.5">
                {(showFailures ? failureLines : failureLines.slice(0, 2)).map((line) => (
                  <li key={line.id} className="text-[9px]" style={{ color: "var(--color-error)" }}>
                    <XCircle size={9} className="inline mr-1" />
                    {line.id}：{line.message}
                    {showFailures && line.evidence && (
                      <div className="ml-4 text-[8.5px]" style={{ color: "var(--color-text-dim)" }}>
                        证据：{line.evidence}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-1 flex items-center gap-1.5">
                {(failureLines.length > 2 || failureLines.some((line) => line.evidence)) && (
                  <button
                    className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
                    onClick={() => setShowFailures((value) => !value)}
                    aria-expanded={showFailures}
                  >
                    {showFailures ? "收起" : "全部 " + failureLines.length + " 项与证据"}
                  </button>
                )}
                <button
                  className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
                  onClick={() => {
                    void copyText(buildCheckReport(job)).then((ok) => {
                      setCopied(ok ? "ok" : "fail");
                      window.setTimeout(() => setCopied("idle"), 2000);
                    });
                  }}
                  title="把状态、错误码、全部失败项与实测证据整理成纯文本，便于贴进问题单"
                >
                  {copied === "ok" ? "已复制" : copied === "fail" ? "复制失败（可展开手动选）" : "复制检查报告"}
                </button>
              </div>
            </div>
          )}
          {draftLine && (
            <p className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }} data-testid="failed-draft" title={draftFacts?.draftPath ?? undefined}>
              {draftLine}
            </p>
          )}
          <div className="mt-2 flex items-center gap-1.5">
            {job.status === "failed" && canRetry(job.error?.retryable, job.attempt, job.maxAttempts) && (
              <button className="mui-btn !px-2 !py-1 !text-[9.5px]" disabled={busy !== ""} onClick={onRetry}>
                {busy.startsWith("retry") ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />} 重试
              </button>
            )}
            {job.status === "succeeded" && typeof (job.facts as { outputPath?: unknown } | null)?.outputPath === "string" && (
              <button
                className="mui-btn !px-2 !py-1 !text-[9.5px]"
                onClick={() => void window.muxi.shell.showItemInFolder(String((job.facts as { outputPath: string }).outputPath))}
                title="在系统文件管理器里定位成片"
              >
                <FolderOpen size={10} /> 打开成片
              </button>
            )}
            {/* 失败时草稿已落盘但检查没过：目录还在，直接带用户去现场（§26.69）。 */}
            {job.status === "failed" && draftFacts?.draftPath && (
              <button
                className="mui-btn !px-2 !py-1 !text-[9.5px]"
                onClick={() => void window.muxi.shell.showItemInFolder(draftFacts.draftPath!)}
                title="在系统文件管理器里定位这份没通过检查的草稿"
                data-testid="failed-draft-open"
              >
                <FolderOpen size={10} /> 打开失败草稿
              </button>
            )}
            {job.status === "succeeded" && typeof (job.facts as { draftPath?: unknown } | null)?.draftPath === "string" && (
              <button
                className="mui-btn !px-2 !py-1 !text-[9.5px]"
                onClick={() => void window.muxi.shell.showItemInFolder(String((job.facts as { draftPath: string }).draftPath))}
                title="在系统文件管理器里定位剪映草稿目录"
              >
                <FolderOpen size={10} /> 打开草稿
              </button>
            )}
            {running && (
              <button className="mui-btn !px-2 !py-1 !text-[9.5px]" disabled={busy !== ""} onClick={onCancel}>
                {busy.startsWith("cancel") ? <Loader2 size={10} className="animate-spin" /> : <Square size={10} />} 取消
              </button>
            )}
            {(job.status === "failed" || job.status === "cancelled") && (
              <button
                className="mui-btn !px-2 !py-1 !text-[9.5px]"
                disabled={busy !== ""}
                onClick={onDiagnose}
                title="把任务、计划、检查与事件时间线导成一个 JSON（本地文件，不上传）"
              >
                {busy.startsWith("diag") ? <Loader2 size={10} className="animate-spin" /> : <ClipboardList size={10} />} 诊断包
              </button>
            )}
            {/* 时间线：失败/取消时最常见的追问是「它到底走到哪一步」，不必先导出 JSON。 */}
            {(job.status === "failed" || job.status === "cancelled") && (
              <button
                className="mui-btn !px-2 !py-1 !text-[9.5px]"
                disabled={busy !== ""}
                onClick={onTimeline}
                title="按写入顺序列出这次交付走到哪一步（同毫秒事件靠序列号分先后）"
              >
                {busy.startsWith("timeline") ? <Loader2 size={10} className="animate-spin" /> : <History size={10} />} 时间线
              </button>
            )}
            {recreate?.enabled && (
              <button className="mui-btn !px-2 !py-1 !text-[9.5px]" disabled={busy !== ""} onClick={onRecreate} title={recreate.reason ?? "同一计划重新生成该目标（覆盖同名草稿会先隔离旧目录）"}>
                <RefreshCcw size={10} /> {recreate.label}
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="mt-2 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
          尚未创建该目标的任务。点击右上「开始交付」会同时创建 MP4 与剪映两条。
        </div>
      )}
    </div>
  );
}

