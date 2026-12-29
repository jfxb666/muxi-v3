import {
  AlertTriangle, CheckCircle2, CircleHelp, FileText, FolderOpen, ListChecks, ReceiptText, ShieldAlert, Target,
} from "lucide-react";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type {
  CutPlanSessionDto, CutRowDto, EnvironmentStatusDto, ExportJianyingDraftResultDto, ExportMp4ResultDto, MashupPlanSessionDto,
} from "../../../shared/duanju-ipc";
import { evaluateDeliveryPreflight } from "../../../shared/workflow-state";
import { projectMashupSnapshot, projectSeriesSnapshot } from "../hooks/useUnifiedProjectState";

export interface PreflightAction {
  label: string;
  onClick: () => void;
  disabledReason?: string;
}

export interface PreflightCheck {
  id: string;
  label: string;
  status: "pass" | "warning" | "blocker" | "unchecked";
  detail?: string;
  action?: PreflightAction;
}

/** Readiness of the supplied checks only. The target and running job still have their own gates. */
export function summarizePreflightChecks(checks: readonly PreflightCheck[]) {
  const counts = { passed: 0, warnings: 0, blockers: 0, unchecked: 0 };
  for (const { status } of checks) {
    if (status === "pass") counts.passed++;
    else if (status === "warning") counts.warnings++;
    else if (status === "blocker") counts.blockers++;
    else counts.unchecked++;
  }
  return {
    total: checks.length,
    ...counts,
    canDeliver: checks.length > 0 && !counts.blockers && !counts.unchecked,
  };
}

export interface DeliveryTarget {
  id: string;
  label: string;
  description?: string;
  disabledReason?: string;
}

interface DeliveryInputs {
  session: CutPlanSessionDto | MashupPlanSessionDto;
  env: EnvironmentStatusDto | null;
  draftsRootInput: string;
  draftNameInput: string;
  selectedClipNos: readonly number[];
  includeAuditBundle: boolean;
  busyReason?: string;
  mp4QueuedNotice?: { count: number; outputDir: string } | null;
  draftResult?: ExportJianyingDraftResultDto | null;
  mp4Result?: ExportMp4ResultDto | null;
}

/** P0-03: drafts use the entire plan. Partial MP4 requests use the original row numbers. */
function seriesValidation(session: CutPlanSessionDto) {
  const validationRowsByViolation = (violation: string): number[] => {
    const found = new Set<number>();
    const rowPattern = /第\s*(\d+)(?:\s*[\/,]\s*(\d+))?\s*条/g;
    for (const match of violation.matchAll(rowPattern)) {
      found.add(Number(match[1]));
      if (match[2]) found.add(Number(match[2]));
    }
    if (found.size === 0) {
      for (const row of session.rows) {
        if (
          (row.openText && violation.includes(row.openText.slice(0, 16))) ||
          (row.endText && violation.includes(row.endText.slice(0, 18)))
        ) {
          found.add(row.no);
        }
      }
    }
    return [...found].sort((a, b) => a - b);
  };
  const validationConflictRows = new Set<number>();
  const addValidationConflictGroup = (rows: CutRowDto[]) => {
    if (rows.length > 1) rows.forEach((row) => validationConflictRows.add(row.no));
  };
  const openingGroups = new Map<string, CutRowDto[]>();
  const endingGroups = new Map<string, CutRowDto[]>();
  const startAnchorGroups = new Map<string, CutRowDto[]>();
  const endAnchorGroups = new Map<string, CutRowDto[]>();
  for (const row of session.rows) {
    if (row.openText.trim()) {
      const group = openingGroups.get(row.openText) ?? [];
      group.push(row);
      openingGroups.set(row.openText, group);
    }
    if (row.endText.trim()) {
      const group = endingGroups.get(row.endText) ?? [];
      group.push(row);
      endingGroups.set(row.endText, group);
    }
    if (row.startAnchorId) {
      const group = startAnchorGroups.get(row.startAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      startAnchorGroups.set(row.startAnchorId, group);
    }
    if (row.endAnchorId) {
      const group = endAnchorGroups.get(row.endAnchorId) ?? [];
      if (!group.some((existing) => existing.no === row.no)) group.push(row);
      endAnchorGroups.set(row.endAnchorId, group);
    }
  }
  const validationDerivedReasonLines: string[] = [];
  for (const group of openingGroups.values()) {
    if (group.length > 2) {
      addValidationConflictGroup(group);
      validationDerivedReasonLines.push(`第 ${group.map((r) => r.no).join("、")} 条：开头重复使用超过两次`);
    }
  }
  for (const group of endingGroups.values()) {
    if (group.length > 1) {
      addValidationConflictGroup(group);
      validationDerivedReasonLines.push(`第 ${group.map((r) => r.no).join("、")} 条：结尾重复使用`);
    }
  }
  for (const group of startAnchorGroups.values()) {
    if (group.length > 2) {
      addValidationConflictGroup(group);
      validationDerivedReasonLines.push(`第 ${group.map((r) => r.no).join("、")} 条：开头锚点重复使用超过两次`);
    } else if (group.length === 2 && new Set(group.map((r) => r.openText.trim())).size > 1) {
      addValidationConflictGroup(group);
      validationDerivedReasonLines.push(`第 ${group.map((r) => r.no).join("、")} 条：开头锚点重复使用且开头文本不一致`);
    }
  }
  for (const group of endAnchorGroups.values()) {
    if (group.length > 1) {
      addValidationConflictGroup(group);
      validationDerivedReasonLines.push(`第 ${group.map((r) => r.no).join("、")} 条：结尾锚点重复使用`);
    }
  }
  // An unlocated violation applies to the whole batch, including when another issue has row numbers.
  const violations = session.validation.violations.map((violation) => {
    const found = validationRowsByViolation(violation);
    const nos = found.length ? found : session.rows.map((row) => row.no);
    nos.forEach((no) => validationConflictRows.add(no));
    return `第 ${nos.join("、")} 条：${violation}`;
  });
  const { passed, maxOpeningReuse, uniqueEndings } = session.validation;
  const validationBlocked = !passed || validationConflictRows.size > 0 ||
    maxOpeningReuse > 2 || uniqueEndings < session.rows.length;
  if (validationBlocked && validationConflictRows.size === 0) {
    session.rows.forEach((row) => validationConflictRows.add(row.no));
  }
  const validationAffectedNos = [...validationConflictRows].sort((a, b) => a - b);
  const validationReasonLines = [...validationDerivedReasonLines, ...violations];
  const validationBlockTitle = !validationBlocked ? ""
    : validationAffectedNos.length
      ? `整批校验未通过，涉及第 ${validationAffectedNos.join("、")} 条。返回审片修复后重新整批校验。`
      : "整批校验未通过，请返回审片生成有效成片。";
  return { validationBlocked, validationConflictRows, validationBlockTitle, validationReasonLines };
}

function pathKey(path: string) {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function draftChecks({ env, draftsRootInput, draftNameInput, session, draftResult }: DeliveryInputs): PreflightCheck[] {
  const directory = draftsRootInput.trim();
  const name = draftNameInput.trim() || session.draftName;
  const repeat = draftResult && pathKey(directory) === pathKey(draftResult.draftsRoot)
    && pathKey(name) === pathKey(draftResult.draftName);
  const notice = env?.jianyingRunning ? "剪映正在运行，建议先关闭以免缓存覆盖草稿。"
    : env && !env.jianyingExePath ? "未检测到剪映程序，请核对草稿目录。写入后需手动打开。" : undefined;
  return [
    ...(env ? [{ id: "editor", label: "剪映", status: notice ? "warning" as const : "pass" as const, detail: notice }] : []),
    { id: "drafts", label: "草稿目录", status: !directory ? "blocker" : repeat ? "warning" : "pass",
      detail: !directory ? "请选择剪映草稿根目录"
        : repeat ? "上次已写入同名草稿，继续可能复用或更新。需保留不同版本时请修改名称。" : directory },
  ];
}

function mashupChecks(session: MashupPlanSessionDto) {
  const { clips, validation } = session;
  // Older clips may have no duration verdict. Match the planner's effective target and
  // the half-second tolerance used by validateMashupPlan without importing the main process.
  const target = session.durationMode === "target_exact" && Number.isFinite(session.targetDurationSec)
    ? session.targetDurationSec ?? 0 : 0;
  const tolerance = session.durationToleranceSec ?? 15;
  const lower = target > 0 ? Math.max(session.minDurationSec, target - tolerance) : session.minDurationSec;
  const upper = (target > 0 ? Math.max(lower, target + tolerance) : Math.max(lower + 15, session.maxDurationSec))
    + (session.softMaxOverrunSec ?? 20);
  const invalid = clips.filter(({ totalDurationSec, durationCompliant }) =>
    durationCompliant === false || !Number.isFinite(totalDurationSec) || totalDurationSec <= 0
    || totalDurationSec < Math.round(lower) - 0.5 || totalDurationSec > upper + 0.5,
  );
  const violations = Math.max(invalid.length, validation.durationViolations ?? 0);
  const duration: PreflightCheck = {
    id: "duration", label: "整批时长", status: violations ? "blocker" : "pass",
    detail: violations ? `${violations} 条成片时长不合规，请返回审片调整并复检`
      : `本批共 ${clips.length} 条 · 合计 ${Math.round(clips.reduce((sum, clip) => sum + clip.totalDurationSec, 0))} 秒`,
  };
  const rowIssues = new Map<number, string>();
  const withOutro = new Set<number>();
  for (const clip of clips) {
    const outro = clip.segments.find((segment) => segment.role === "outro");
    if (outro?.filePath.trim()) withOutro.add(clip.no);
    if ((clip.outroId || outro) && !outro?.filePath.trim()) {
      rowIssues.set(clip.no, `第 ${clip.no} 条片尾缺失，请返回审片更换或取消片尾`);
    } else if (!clip.segments.length || clip.segments.some((segment) => !segment.filePath.trim())) {
      rowIssues.set(clip.no, `第 ${clip.no} 条缺少片段路径，请返回审片核对素材`);
    }
  }
  const forScope = (scope: readonly number[]): PreflightCheck[] => {
    if (!scope.length) return [];
    const detail = scope.map((no) => rowIssues.get(no)).filter(Boolean).join("；");
    const count = scope.filter((no) => withOutro.has(no)).length;
    const missing = session.enableOutro && count < scope.length;
    return [{
      id: "outro", label: "片尾", status: detail ? "blocker" : missing ? "warning" : "pass",
      detail: detail || (missing ? `${scope.length - count} 条未配置片尾，请确认是否仅导出正片。`
        : count ? `${count} 条含片尾` : "未启用片尾"),
    }];
  };
  return { duration, rowIssues, forScope };
}

function gate(checks: PreflightCheck[]) {
  const stop = checks.find((check) => check.status === "blocker")
    ?? checks.find((check) => check.status === "unchecked");
  return { checks, disabledReason: stop && (stop.detail || stop.label) };
}

/** Project the same session into separate draft, batch MP4 and selected MP4 checks. */
export function buildDeliveryPreflight(input: DeliveryInputs) {
  const { session, env, selectedClipNos, busyReason, mp4QueuedNotice } = input;
  const clips = "rows" in session ? session.rows : session.clips;
  const snapshot = "rows" in session
    ? projectSeriesSnapshot({ ...input, session })
    : projectMashupSnapshot({ ...input, session });
  const selectedNos = new Set(selectedClipNos);
  const selectedItems = snapshot.reviewItems.filter((_, index) => selectedNos.has(clips[index].no));
  const validation = "rows" in session ? seriesValidation(session) : undefined;
  const conflict = validation?.validationBlockTitle;
  const planCheck = snapshot.preflight.checks.find(({ id }) => id === "plan");
  const plan: PreflightCheck = conflict
    ? { id: "plan", label: "整批校验", status: "blocker", detail: conflict }
    : planCheck ?? { id: "plan", label: "方案校验", status: "unchecked", detail: "请返回审片复检" };
  const selectedPlan: PreflightCheck = conflict && !selectedClipNos.some((no) => validation?.validationConflictRows.has(no))
    ? { ...plan, status: "warning", detail: "整批校验未通过，所选条目未命中冲突，允许试导。" }
    : plan;
  const common: PreflightCheck[] = snapshot.preflight.checks.filter(({ id }) =>
    id === "environment_missing" || id === "source_missing",
  );
  if (!env) {
    common.push({ id: "environment", label: "运行环境", status: "unchecked", detail: "请等待环境检测完成或重新检测" });
  }
  common.push({ id: "job", label: "当前任务", status: busyReason ? "blocker" : "pass", detail: busyReason });
  const mashup = "clips" in session ? mashupChecks(session) : undefined;
  if (mashup) common.push(mashup.duration);
  const allItems: PreflightCheck[] = snapshot.preflight.checks.filter(({ id }) => id === "no_clips" || id === "review");
  if (mashup) allItems.push(...mashup.forScope(clips.map((clip) => clip.no)));
  const mp4: PreflightCheck[] = [{
    id: "output", label: "输出目录", status: mp4QueuedNotice ? "blocker" : "warning",
    detail: mp4QueuedNotice
      ? `已有 ${mp4QueuedNotice.count} 条 MP4 正在排队或渲染，请在任务坞查看进度或取消。输出至 ${mp4QueuedNotice.outputDir}`
      : "提交时选择保存目录，请确认路径与同名文件。",
  }];
  if (env?.ffmpegAvailable && !env.hardwareEncoder) {
    mp4.push({ id: "encoder", label: "编码器", status: "warning", detail: "硬件编码能力待检测，可使用 CPU 编码。" });
  }
  const draft = gate([plan, ...common, ...allItems, ...draftChecks(input)]);
  const selection: PreflightCheck[] = evaluateDeliveryPreflight({ reviewItems: selectedItems }).checks;
  if (selectedClipNos.length !== selectedItems.length) {
    selection.unshift({ id: "selection", label: "勾选范围", status: "blocker", detail: "成片已变更，请重新选择" });
  }
  if (mashup) selection.push(...mashup.forScope(selectedClipNos));
  const selected = gate([selectedPlan, ...common, ...selection, ...mp4]);
  const all = gate([plan, ...common, ...allItems, ...mp4]);
  const trialDisabledReason = gate([...(conflict ? [] : [plan]), ...common, ...mp4]).disabledReason;
  const trialIssues = mashup?.rowIssues ?? new Map<number, string>();
  clips.forEach((clip, index) => {
    if (validation?.validationConflictRows.has(clip.no)) {
      trialIssues.set(clip.no, `第 ${clip.no} 条命中整批校验冲突，请返回审片修复`);
    } else if (snapshot.reviewItems[index].status === "blocked") {
      trialIssues.set(clip.no, `第 ${clip.no} 条体检未通过，请返回审片复检`);
    }
  });
  const trialReason = (no: number) => trialDisabledReason || trialIssues.get(no);
  return { draft, selected, all, validation, trialDisabledReason, trialReason, receipts: snapshot.receipts };
}

export interface DeliveryReceiptSummary {
  targetLabel?: string;
  succeeded: number;
  failed: number;
  skipped: number;
  /** Already included in succeeded. */
  reused: number;
  stale: boolean;
  path?: string;
}

export interface DeliveryPreflightPanelProps {
  targets: readonly DeliveryTarget[];
  target: string | null;
  onTargetChange: (id: string) => void;
  targetContent?: ReactNode;
  checks: readonly PreflightCheck[];
  deliveryAction?: PreflightAction;
  receipt?: DeliveryReceiptSummary | null;
  onOpenPath?: (path: string) => void;
  onViewLog?: () => void;
  onViewFailures?: () => void;
}

type DeliveryButtonProps = Omit<ComponentProps<"button">, "disabled" | "type"> & { disabledReason?: string };

export function DeliveryButton({ disabledReason, ...props }: DeliveryButtonProps) {
  const id = useId();
  return (
    <>
      <button
        {...props}
        type="button"
        disabled={Boolean(disabledReason)}
        title={disabledReason || props.title}
        aria-describedby={disabledReason ? id : undefined}
      />
      {disabledReason && (
        <p id={id} className="basis-full text-[12px] text-[color:var(--ios-label-2)] [overflow-wrap:anywhere]">
          {disabledReason}
        </p>
      )}
    </>
  );
}

const targetLabels = { jianying: "剪映草稿", mp4: "MP4 视频", audit_bundle: "交付审计包" };
type Target = keyof typeof targetLabels;
type ExportTarget = Exclude<Target, "audit_bundle">;

interface Submission {
  previous: DeliveryInputs["draftResult"] | DeliveryInputs["mp4Result"];
  project: string;
  selection: string;
  scope: Set<number>;
  includeAuditBundle: boolean;
  includeSubtitleTrack: boolean;
}

/** The target selector changes the inspection scope. Only the existing export buttons submit work. */
export function useDeliveryPreflight(input: DeliveryInputs & {
  onBackToStep2: () => void;
  setIncludeAuditBundle: (checked: boolean) => void;
  includeSubtitleTrack: boolean;
}) {
  const { session, mp4Result, draftResult, selectedClipNos, includeAuditBundle, onBackToStep2 } = input;
  const result = buildDeliveryPreflight(input);
  const [target, setTarget] = useState<Target>(mp4Result && !draftResult ? "mp4" : "jianying");
  const draftField = useRef<HTMLInputElement>(null);
  const mp4Section = useRef<HTMLElement>(null);
  const { draft, selected, receipts } = result;
  const record = receipts.find((item) => item.target === target);
  // Legacy results carry neither a revision nor the requested clip numbers. Only associate a
  // new result with an observed request, and retain the user's checkbox state during a trial.
  const clips = "rows" in session ? session.rows : session.clips;
  const clipCount = clips.length;
  const project = JSON.stringify([session.sessionId, "revision" in session ? session.revision : 0]);
  const selection = selectedClipNos.join(",");
  const [requests, setRequests] = useState<Partial<Record<ExportTarget, Submission>>>({});
  const startDelivery = (kind: ExportTarget, scope = selectedClipNos) => {
    setTarget(kind);
    setRequests((prev) => ({ ...prev, [kind]: {
      previous: kind === "mp4" ? mp4Result : draftResult, project, selection, scope: new Set(scope),
      includeAuditBundle, includeSubtitleTrack: input.includeSubtitleTrack,
    } }));
  };
  const parent = target === "audit_bundle"
    ? record?.outputPath && record.outputPath === mp4Result?.auditBundleDir ? "mp4" : "jianying"
    : target;
  const request = requests[parent];
  const output = parent === "mp4" ? mp4Result : draftResult;
  const observed = request && output && output !== request.previous && request.project === project;
  const expected = observed && request.selection === selection ? request.scope : new Set(selectedClipNos);
  const scopeChanged = parent === "mp4" && mp4Result
    ? mp4Result.exportedFiles.length !== expected.size || mp4Result.exportedFiles.some((f) => !expected.has(f.clipNo))
    : parent === "jianying" && draftResult
      ? draftResult.timelineCount !== clipCount || pathKey(input.draftsRootInput) !== pathKey(draftResult.draftsRoot)
        || (input.draftNameInput.trim() || session.draftName) !== draftResult.draftName
        || Boolean(observed && request.includeSubtitleTrack !== input.includeSubtitleTrack)
      : false;
  const receipt: DeliveryReceiptSummary | null = record ? {
    targetLabel: targetLabels[target], path: record.outputPath,
    succeeded: record.succeededCount, failed: record.failedCount, skipped: 0, reused: record.reusedCount,
    stale: (record.stale && !observed) || scopeChanged || Boolean(observed && request.includeAuditBundle !== includeAuditBundle),
  } : null;
  const auditChecks: PreflightCheck[] = [
    { id: "audit", label: "同步生成审计包", status: includeAuditBundle ? "pass" : "blocker",
      detail: includeAuditBundle ? "交付时一并保存运行日志与排片记录。" : "请先开启同步生成交付审计包。" },
    { id: "audit-path", label: "随草稿或 MP4 输出",
      status: draft.disabledReason && selected.disabledReason ? "blocker"
        : draft.disabledReason || selected.disabledReason ? "warning" : "pass",
      detail: `草稿：${draft.disabledReason || "随草稿写入生成"}。MP4：${selected.disabledReason || "随所选成片生成"}。` },
  ];
  const checks = target === "audit_bundle" ? auditChecks : target === "mp4" ? selected.checks : draft.checks;
  const reviewCheck = checks.find((check) =>
    check.status !== "pass" && ["plan", "review", "duration", "outro", "source_missing"].includes(check.id),
  );
  const panel: DeliveryPreflightPanelProps = {
    targets: [
      { id: "jianying", label: targetLabels.jianying, description: `写入全部 ${clipCount} 条时间线` },
      { id: "mp4", label: targetLabels.mp4, description: `检查已选 ${selectedClipNos.length} 条，支持单条试导` },
      { id: "audit_bundle", label: targetLabels.audit_bundle, description: `随草稿或 MP4 生成 · ${includeAuditBundle ? "已开启" : "已关闭"}` },
    ],
    target, receipt,
    onTargetChange: (id) => {
      if (id === "jianying" || id === "mp4" || id === "audit_bundle") setTarget(id);
    },
    onViewFailures: target === "mp4" && receipt?.failed
      ? () => mp4Section.current?.querySelector<HTMLElement>(".delivery-report")?.focus() : undefined,
    checks: checks.map((check) => check === reviewCheck
      ? { ...check, action: { label: "返回审片复核", onClick: onBackToStep2 } } : check),
    targetContent: target === "audit_bundle" ? (
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={includeAuditBundle} onChange={(e) => input.setIncludeAuditBundle(e.target.checked)} />
        同步生成交付审计包
      </label>
    ) : (
      <button
        type="button" className="ios-btn-tinted ios-press px-3 py-2"
        onClick={() => (target === "jianying" ? draftField.current : mp4Section.current)?.focus()}
      >
        {target === "jianying" ? "前往草稿设置" : "前往勾选 MP4 成片"}
      </button>
    ),
  };
  const locateClip = (no: number) => {
    const input = mp4Section.current?.querySelector<HTMLInputElement>(`input[data-clip-no="${no}"]`);
    if (!input) {
      onBackToStep2();
      return;
    }
    const focusTarget = input.disabled ? input.closest<HTMLElement>(".selection-row") : input;
    focusTarget?.focus();
    focusTarget?.scrollIntoView({ block: "center" });
  };
  return { ...result, panel, startDelivery, draftField, mp4Section, locateClip };
}

const states = {
  blocker: { rank: 0, label: "阻塞", tone: "fail", Icon: ShieldAlert },
  unchecked: { rank: 1, label: "待检查", tone: "unchecked", Icon: CircleHelp },
  warning: { rank: 2, label: "警告", tone: "warn", Icon: AlertTriangle },
  pass: { rank: 3, label: "通过", tone: "pass", Icon: CheckCircle2 },
};

function PreflightList({ checks }: { checks: readonly PreflightCheck[] }) {
  const ordered = [...checks].sort((a, b) => states[a.status].rank - states[b.status].rank);
  return (
    <ul className="qc-list">
      {ordered.map(({ id, label, detail, status, action }) => {
        const state = states[status];
        return (
          <li key={id} data-status={state.tone} className="flex flex-wrap items-center justify-between gap-2 bg-[var(--report-bg)]">
            <div className="min-w-0 flex-[1_1_180px]">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <strong className="inline-flex items-center gap-1 text-[color:var(--report-color)]">
                  <state.Icon size={14} aria-hidden="true" />{state.label}
                </strong>
                <span className="font-semibold">{label}</span>
              </div>
              {detail && <p className="mt-1">{detail}</p>}
            </div>
            {action && <ActionButton action={action} />}
          </li>
        );
      })}
    </ul>
  );
}

function ActionButton({ action, primary }: { action: PreflightAction; primary?: boolean }) {
  const hintId = useId();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={Boolean(action.disabledReason)}
        title={action.disabledReason}
        aria-describedby={action.disabledReason ? hintId : undefined}
        className={`${primary ? "ios-btn-primary muxi-cta" : "ios-btn-tinted"} ios-press px-3 py-1.5 font-semibold`}
        style={action.disabledReason ? { color: "var(--ios-label-2)", background: "var(--ios-disabled-bg)" } : undefined}
        onClick={action.onClick}
      >
        {action.label}
      </button>
      {action.disabledReason && <span id={hintId} className="text-[color:var(--ios-label-2)]">{action.disabledReason}</span>}
    </div>
  );
}

export function DeliveryPreflightPanel({
  targets, target, onTargetChange, targetContent, checks, deliveryAction, receipt, onOpenPath, onViewLog, onViewFailures,
}: DeliveryPreflightPanelProps) {
  const groupId = useId();
  const path = receipt?.path;
  const selected = targets.find((item) => item.id === target);
  const summary = summarizePreflightChecks(checks);
  const checkReason = !checks.length ? "请先完成交付检查"
    : summary.blockers ? `请先解决 ${summary.blockers} 项阻塞`
    : summary.unchecked ? `还有 ${summary.unchecked} 项待检查` : undefined;
  const disabledReason = !selected ? "请先选择交付目标"
    : selected.disabledReason || deliveryAction?.disabledReason || checkReason;

  return (
    <div className="delivery-grid text-[12px] [overflow-wrap:anywhere]">
      <section aria-label="交付目标" className="ios-card grid min-w-0 gap-3">
        <h2 className="flex items-center gap-2"><Target aria-hidden="true" size={18} />交付目标</h2>
        {targets.length ? (
          <div role="radiogroup" aria-label="选择交付目标" className="grid gap-2">
            {targets.map(({ id, label, description, disabledReason }, index) => {
              const hintId = disabledReason || description ? `${groupId}-hint-${index}` : undefined;
              return (
                <label
                  key={id}
                  className="ios-subcard flex min-w-0 cursor-pointer items-start gap-2.5 p-3 has-disabled:cursor-not-allowed"
                  style={target === id ? { background: "var(--ios-blue-tint)", borderColor: "var(--ios-blue-border)" } : undefined}
                >
                  <input
                    type="radio"
                    className="mt-0.5 size-[15px] shrink-0"
                    name={groupId}
                    value={id}
                    checked={target === id}
                    disabled={Boolean(disabledReason)}
                    aria-label={label}
                    aria-describedby={hintId}
                    onChange={() => onTargetChange(id)}
                  />
                  <span className="min-w-0">
                    <strong className="text-[13px]">{label}</strong>
                    {hintId && (
                      <span id={hintId} className="block text-[color:var(--ios-label-2)]">
                        {description}
                        {disabledReason && <span className="tone-warn block">{disabledReason}</span>}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        ) : <p role="status">暂无交付目标</p>}
        {targetContent}
      </section>
      <section aria-label="交付前检查单" className="ios-card grid min-w-0 gap-3">
        <h2 className="flex items-center gap-2"><ListChecks aria-hidden="true" size={18} />交付前检查单</h2>
        <p role={summary.blockers ? "alert" : "status"} className="tabular-nums text-[color:var(--ios-label-2)]">
          {checks.length
            ? `通过 ${summary.passed} · 警告 ${summary.warnings} · 阻塞 ${summary.blockers} · 待检查 ${summary.unchecked}`
            : "尚未检查，请先选择目标并完成检查。"}
        </p>
        {checks.length > 0 && <PreflightList checks={checks} />}
        {deliveryAction && <ActionButton action={{ ...deliveryAction, disabledReason }} primary />}
      </section>
      <section aria-label="交付结果与回执" className="ios-card col-span-full grid min-w-0 gap-3">
        <h2 className="flex items-center gap-2"><ReceiptText aria-hidden="true" size={18} />交付结果与回执</h2>
        {receipt ? (
          <>
            <div role="status" className="delivery-overview">
              {receipt.targetLabel && <strong>{receipt.targetLabel}</strong>}
              {receipt.stale && (
                <strong className="tone-warn inline-flex items-center gap-1">
                  <AlertTriangle aria-hidden="true" size={14} />回执已过期，仅供查阅
                </strong>
              )}
              <span className={!receipt.stale && receipt.succeeded ? "tone-good" : undefined}>
                成功 {receipt.succeeded}（其中复用 {receipt.reused}）
              </span>
              <span className={receipt.failed ? "tone-danger font-semibold" : undefined}>失败 {receipt.failed}</span>
              <span>跳过 {receipt.skipped}</span>
            </div>
            {path && <p className="select-text font-mono text-[color:var(--ios-label-2)]">{path}</p>}
            {((path && onOpenPath) || onViewLog || (receipt.failed > 0 && onViewFailures)) && (
              <div className="flex flex-wrap gap-2">
                {receipt.failed > 0 && onViewFailures && (
                  <button type="button" className="ios-btn-tinted ios-press px-3" onClick={onViewFailures}>
                    查看失败项
                  </button>
                )}
                {path && onOpenPath && (
                  <button
                    type="button" onClick={() => onOpenPath(path)}
                    className="ios-btn-glass ios-press inline-flex items-center gap-1.5 px-3"
                  >
                    <FolderOpen aria-hidden="true" size={14} />打开路径
                  </button>
                )}
                {onViewLog && (
                  <button
                    type="button" onClick={onViewLog}
                    className="ios-btn-glass ios-press inline-flex items-center gap-1.5 px-3"
                  >
                    <FileText aria-hidden="true" size={14} />查看日志
                  </button>
                )}
              </div>
            )}
          </>
        ) : <p role="status">暂无交付回执</p>}
      </section>
    </div>
  );
}
