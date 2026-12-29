import { useMemo } from "react";
import type {
  BackgroundJobDto, CutPlanSessionDto, CutRowDto, EnvironmentStatusDto, InputInspectionDto,
  ExportJianyingDraftResultDto, ExportMp4ResultDto, MashupClipDto, MashupPlanSessionDto,
  MashupSourceInspectionDto, ProgressEventDto,
} from "@shared/duanju-ipc";
import {
  deriveStepFromStage, evaluateDeliveryPreflight, markReceiptsStale, summarizeReviewItems,
  type DeliveryPreflightInput, type DeliveryReceiptRecord, type GateBlocker, type ProjectSummary,
  type ReviewItemState, type WorkflowRunState, type WorkflowStage, type WorkflowStepId,
} from "@shared/workflow-state";

interface SnapshotOptions extends Omit<DeliveryPreflightInput, "reviewItems"> {
  updatedAt?: string;
  confirmedClipNos?: readonly number[];
  reviewComplete?: boolean;
  /** MP4 未指定时检查全部，显式空选时禁止提交。整批方案校验始终生效。 */
  selectedClipNos?: readonly number[];
  env?: Pick<EnvironmentStatusDto, "ffmpegAvailable" | "ffprobeAvailable"> | null;
  customDramaTitle?: string;
  inspecting?: boolean;
  exporting?: boolean;
  jobs?: readonly BackgroundJobDto[];
  foregroundJobId?: string | null;
  progress?: ProgressEventDto | null;
  /** 已归一化的回执，按最新在前提供。传入时优先采用，避免重复计入旧 DTO。 */
  receipts?: readonly DeliveryReceiptRecord[];
  /** 旧 DTO 不带版本，需由调用方记录导出时的版本。不同批次请分别传 receipts。 */
  deliveryRevision?: number;
  deliveryCreatedAt?: string;
  draftResult?: ExportJianyingDraftResultDto | null;
  mp4Result?: ExportMp4ResultDto | null;
}

export interface SeriesSnapshotInput extends SnapshotOptions {
  session: CutPlanSessionDto | null;
  episodesDir?: string;
  inspection?: InputInspectionDto | null;
  rerunningSeriesAi?: boolean;
  exportingBundle?: boolean;
}

export interface MashupSnapshotInput extends SnapshotOptions {
  session: MashupPlanSessionDto | null;
  sourcesDir?: string;
  inspection?: MashupSourceInspectionDto | null;
  rerunningAi?: boolean;
}

export type UnifiedProjectInput =
  | ({ workflowType: "series" } & SeriesSnapshotInput)
  | ({ workflowType: "mashup" } & MashupSnapshotInput);

export interface UnifiedProjectState {
  project: ProjectSummary;
  run: WorkflowRunState;
  step: WorkflowStepId;
  reviewItems: ReviewItemState[];
  reviewSummary: ReturnType<typeof summarizeReviewItems>;
  preflight: ReturnType<typeof evaluateDeliveryPreflight>;
  receipts: DeliveryReceiptRecord[];
  hasStaleDelivery: boolean;
}

function boundaryScore(row: CutRowDto): number | undefined {
  const scores = [row.openScore, row.endScore].filter((n): n is number => Number.isFinite(n));
  return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : undefined;
}

type Clip = CutRowDto | MashupClipDto;
type Session = CutPlanSessionDto | MashupPlanSessionDto;

function clipIssues(clip: Clip, clipId: string): GateBlocker[] {
  const issues: GateBlocker[] = [];
  const add = (code: GateBlocker["code"], severity: GateBlocker["severity"], title: string, message: string) => {
    issues.push({
      id: `${clipId}:${code}:${issues.length}`, stage: "review", targetClipIds: [clipId],
      code, severity, title, message,
    });
  };
  if (!clip.health) {
    add("quality_unchecked", "warning", "成片体检", "缺少体检记录，请复检");
  }
  for (const check of clip.health?.checks ?? []) {
    if (check.status === "pass") continue;
    const seam = check.gate === "splice_continuity" || check.gate === "seam_repeat";
    const blocked = check.status === "blocked";
    add(seam ? "seam_anomaly" : blocked ? "quality_redline" : "quality_warning",
      blocked ? "blocker" : "warning", check.label, check.message);
  }
  // 旧会话可能只剩汇总原因；有分项证据时不重复展示。
  if (clip.health?.status === "blocked" && !issues.some((issue) => issue.severity === "blocker")) {
    add("quality_redline", "blocker", "成片体检", clip.health.blockedReasons.join("；") || "体检未通过");
  }
  if (clip.health && !issues.some((issue) => issue.severity === "warning")) {
    const detail = clip.health.warnings.join("；");
    if (detail || clip.health.status === "repaired_warn") add("quality_warning", "warning", "成片体检", detail || "已自动修复，请复核");
  }
  const audioWarning = !clip.audioCheckOk || ("audioCheckStatus" in clip && clip.audioCheckStatus !== "pass");
  if (audioWarning && !clip.health?.checks.some((check) => check.gate === "audio_cut_clean" && check.status !== "pass")) {
    add("quality_warning", "warning", "音频复核", clip.audioNote || "请复核音频切点");
  }
  return issues;
}

function planIssues(session: Session): GateBlocker[] {
  const { validation } = session;
  const count = "rows" in session ? session.rows.length : session.clips.length;
  const issues: GateBlocker[] = [];
  const add = (code: GateBlocker["code"], message: string, severity: GateBlocker["severity"] = "blocker") => {
    issues.push({ id: `plan:${code}:${issues.length}`, code, severity, title: "方案校验", message, stage: "review" });
  };
  if ("maxOpeningReuse" in validation && validation.maxOpeningReuse > 2) {
    add("duplicate_opening", "同开头复用超过两次");
  }
  if (validation.uniqueEndings !== undefined && validation.uniqueEndings < count) {
    add("duplicate_ending", "成片结尾必须全批唯一");
  }
  if ("uniqueCombos" in validation && validation.uniqueCombos < count) {
    add("quality_redline", "混剪组合重复");
  }
  for (const message of validation.violations) add("quality_redline", message);
  if (!validation.passed && !issues.length) add("quality_redline", "方案未通过校验");
  for (const message of validation.warnings) add("quality_warning", message, "warning");
  return issues;
}

function reviewItem(clip: Clip, projectId: string, updatedAt: string, confirmed: boolean): ReviewItemState {
  const clipId = `${projectId}:${clip.no}`;
  const issues = clipIssues(clip, clipId);
  const blocked = clip.health?.status === "blocked" || issues.some((issue) => issue.severity === "blocker");
  const base: ReviewItemState = {
    clipId, label: clip.title, issues, locked: Boolean(clip.locked), updatedAt: clip.health?.checkedAt ?? updatedAt,
    status: blocked ? "blocked" : clip.locked ? "locked" : confirmed ? "confirmed"
      : clip.origin === "user_edited" ? "edited" : "unseen",
  };
  if ("startAbsSec" in clip) {
    return {
      ...base, sourceRef: `episode:${clip.startEpisodeNum}`, startSec: clip.startAbsSec, endSec: clip.endAbsSec,
      score: boundaryScore(clip), rationale: clip.rationale?.whyOpenWorks ?? clip.openReason ?? clip.storyArc,
    };
  }
  // 混剪片段可能来自不同源，首尾使用成片时间轴，不能相减两个素材的局部时间。
  return {
    ...base, sourceRef: clip.hookSourceId, startSec: 0, endSec: clip.totalDurationSec,
    score: clip.directorQuality?.totalScore ?? clip.aiScore ?? clip.originality.totalScore,
    rationale: clip.whyThisCombo ?? clip.hookSelectionReason ?? clip.criticNote,
  };
}

function directoryKey(path?: string): string | undefined {
  if (!path || !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return path;
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 手动编辑路径到触发下一次探测之间，也不能沿用旧目录的检查结果。 */
export function selectCurrentInspection<
  T extends Pick<InputInspectionDto, "episodesDir"> | Pick<MashupSourceInspectionDto, "sourcesDir">,
>(directory: string | undefined, inspection?: T | null): T | null {
  if (!directory?.trim() || !inspection) return null;
  const path = "episodesDir" in inspection ? inspection.episodesDir : inspection.sourcesDir;
  return directoryKey(directory.trim()) === directoryKey(path) ? inspection : null;
}

function scopeSnapshot(input: UnifiedProjectInput) {
  const series = input.workflowType === "series";
  const directory = (series ? input.episodesDir : input.sourcesDir)?.trim();
  const loadedPath = series ? input.session?.episodesDir : input.session?.sourcesDir;
  const inspectedPath = series ? input.inspection?.episodesDir : input.inspection?.sourcesDir;
  const sourcePath = directory ?? loadedPath ?? inspectedPath;
  const sourceKey = directoryKey(sourcePath);
  const session = sourceKey === directoryKey(loadedPath) ? input.session : null;
  const inspection = selectCurrentInspection(sourcePath, input.inspection);
  const mp4Kind = series ? "export_mp4" : "mashup_mp4";
  const planKind = series ? "generate_plan" : "mashup_plan";
  // JobManager 按新到旧排列。导出任务的 episodesDir 是输出路径，只能按会话归属匹配。
  const jobs = (input.jobs ?? []).filter((job) => {
    if (job.kind === mp4Kind || job.kind === "export_draft") return session && job.sessionId === session.sessionId;
    if (job.kind !== planKind) return false;
    if (job.sessionId) return job.sessionId === session?.sessionId;
    if (sourcePath && directoryKey(job.episodesDir) !== sourceKey) return false;
    return job.jobId === input.foregroundJobId || (!session && Boolean(sourcePath));
  });
  const relevant = jobs.filter((entry) => {
    if (!input.target || entry.kind === planKind) return true;
    return entry.kind === mp4Kind ? input.target === "mp4" : input.target === "jianying";
  });
  const job = relevant.find((entry) => entry.jobId === input.foregroundJobId)
    ?? relevant.find((entry) => entry.status === "running" || entry.status === "queued") ?? relevant[0];
  return { session, inspection, sourcePath, job, mp4Job: jobs.find((entry) => entry.kind === mp4Kind) };
}

function progressStage(stage: ProgressEventDto["stage"]): WorkflowStage {
  if (stage === "draft" || stage === "mp4") return "exporting";
  return stage === "probe" || stage === "overlay" ? "inspecting" : "planning";
}

function jobUpdatedAt(job: BackgroundJobDto): string {
  const checkpoint = new Date(Date.parse(job.createdAt) + Math.max(0, job.elapsedMs));
  return Number.isFinite(checkpoint.getTime()) ? checkpoint.toISOString() : job.createdAt;
}

function projectActivity(
  input: UnifiedProjectInput, job: BackgroundJobDto | undefined, hasSession: boolean,
): Partial<WorkflowRunState> | undefined {
  if (hasSession && (input.exporting || (input.workflowType === "series" && input.exportingBundle))) {
    return { stage: "exporting" };
  }
  if (hasSession && (input.workflowType === "series" ? input.rerunningSeriesAi : input.rerunningAi)) {
    return { stage: "planning" };
  }
  if (job && job.status !== "completed") {
    const stage = job.kind === "generate_plan" || job.kind === "mashup_plan" ? progressStage(job.stage) : "exporting";
    const failed = job.status === "failed" || job.status === "interrupted";
    const retry = failed && (job.canRetry ?? job.status === "interrupted");
    return {
      runId: job.jobId, stage, stageLabel: job.message, progress: job.percent, startedAt: job.createdAt,
      updatedAt: jobUpdatedAt(job),
      subStatus: job.status === "cancelled" ? "cancelled"
        : job.status === "interrupted" && retry ? "resumable" : failed ? "failed" : "active",
      errorCode: failed ? (retry ? "task_failed_recoverable" : "task_failed") : undefined,
      errorMessage: failed ? job.error || job.message : undefined,
      resumableFromStage: retry ? stage : undefined,
    };
  }
  if (input.progress && !input.progress.jobId) {
    const { stage, percent, message } = input.progress;
    return { stage: progressStage(stage), progress: percent, stageLabel: message };
  }
  // 恢复混剪会话时会在后台重新探测同一目录，不应退出审片。
  if (!hasSession && input.inspecting) return { stage: "inspecting" };
}

function legacyReceipts(
  input: SnapshotOptions, projectId: string, mp4Job?: BackgroundJobDto,
): DeliveryReceiptRecord[] {
  // 零版本兼容未版本化的旧会话，不能拿编辑后的项目版本回填历史交付。
  const revision = input.deliveryRevision ?? 0;
  const receipts: DeliveryReceiptRecord[] = [];
  const add = (
    target: DeliveryReceiptRecord["target"], outputPath: string, total: number, failedCount: number,
    reusedCount: number, job?: BackgroundJobDto,
  ) => {
    const succeededCount = total - failedCount;
    receipts.push({
      receiptId: `${projectId}:${target}:${revision}:${job?.jobId ?? outputPath}`,
      projectId, revision, target, outputPath, succeededCount, failedCount, stale: false,
      reusedCount: Math.min(reusedCount, succeededCount),
      createdAt: input.deliveryCreatedAt ?? (job ? jobUpdatedAt(job) : ""),
      outcome: !total ? "skipped" : !failedCount ? "succeeded" : succeededCount ? "partial" : "failed",
    });
  };
  const mp4 = mp4Job ? (mp4Job.status === "completed" ? mp4Job.mp4Result : undefined) : input.mp4Result;
  if (mp4) {
    const files = mp4.exportedFiles;
    const failed = files.filter((file) => file.qc?.status === "fail").length;
    const reused = files.filter((file) => file.reused && file.qc?.status !== "fail").length;
    const failures = Math.min(files.length, Math.max(failed, mp4.qcSummary?.failed ?? 0));
    add("mp4", mp4.outputDir, files.length, failures, reused, mp4Job);
  }
  const draft = input.draftResult;
  if (draft) {
    const count = draft.timelineCount;
    add("jianying", draft.draftPath, count, draft.verify.ok ? 0 : count, draft.reused ? count : 0);
  }
  if (mp4?.auditBundleDir) add("audit_bundle", mp4.auditBundleDir, 1, 0, 0, mp4Job);
  if (draft?.auditBundleDir && draft.auditBundleDir !== mp4?.auditBundleDir) {
    add("audit_bundle", draft.auditBundleDir, 1, 0, 0);
  }
  return receipts;
}

function projectPreflight(
  input: SnapshotOptions, session: Session | null, project: ProjectSummary,
  clips: readonly Clip[], reviewItems: ReviewItemState[],
) {
  const sources = session && ("rows" in session ? session.inspection.episodes : session.sources);
  const issues = [...(input.issues ?? []), ...(session ? planIssues(session) : [])];
  let targeted = reviewItems;
  if (input.target === "mp4" && input.selectedClipNos) {
    const selected = new Set(input.selectedClipNos);
    targeted = reviewItems.filter((_, index) => selected.has(clips[index].no));
    if (selected.size !== targeted.length) {
      issues.push({
        id: "selection", code: "revision_stale", severity: "blocker", title: "成片选择",
        message: "所选成片与当前方案不符，请重新选择", stage: "ready_to_deliver",
      });
    }
  }
  const environmentReady = input.env ? input.env.ffmpegAvailable && input.env.ffprobeAvailable : undefined;
  return evaluateDeliveryPreflight({
    ...input, projectRevision: project.revision, reviewItems: targeted,
    sourcesAvailable: input.sourcesAvailable ?? Boolean(project.sourcePath && (!sources || sources.length)),
    issues: session || issues.length ? issues : undefined,
    environmentReady: input.environmentReady ?? environmentReady,
  });
}

function projectSnapshot(input: UnifiedProjectInput): UnifiedProjectState {
  const { workflowType } = input;
  const { session, inspection, sourcePath, job, mp4Job } = scopeSnapshot(input);
  const projectId = session?.sessionId ?? job?.jobId ?? `${workflowType}:new`;
  const updatedAt = input.updatedAt ?? session?.createdAt ?? job?.createdAt ?? "";
  const confirmed = new Set(input.confirmedClipNos);
  const clips = !session ? [] : "rows" in session ? session.rows : session.clips;
  const reviewItems = clips.map((clip) => reviewItem(clip, projectId, updatedAt, confirmed.has(clip.no)));
  const reviewSummary = summarizeReviewItems(reviewItems);
  const project: ProjectSummary = {
    projectId, workflowType, sourcePath, updatedAt,
    title: session?.dramaTitle || input.customDramaTitle?.trim() || inspection?.dramaTitle || job?.dramaTitle || "",
    // 以已加载会话的版本为准，projectRevision 只补足切片和旧会话。
    revision: (session && "revision" in session ? session.revision : undefined) ?? input.projectRevision ?? 0,
    clipCount: reviewSummary.total, lockedCount: reviewSummary.locked,
  };
  const preflight = projectPreflight(input, session, project, clips, reviewItems);
  const receipts = session ? markReceiptsStale(
    input.receipts?.filter((receipt) => receipt.projectId === projectId) ?? legacyReceipts(input, projectId, mp4Job),
    project.revision,
  ) : [];
  const latest = receipts.find((receipt) => !input.target || input.target === receipt.target);
  project.deliveryRevision = latest?.revision;
  const delivered = latest?.outcome === "succeeded" && !latest.stale;
  const activity = projectActivity(input, job, Boolean(session));
  const blocker = !activity && session ? preflight.blockers[0] : undefined;
  const ready = preflight.ready && (input.reviewComplete ?? reviewSummary.pending === 0);
  let stage: WorkflowStage = sourcePath ? "intake" : "idle";
  if (session) stage = ready ? "ready_to_deliver" : "review";
  if (delivered && !blocker) stage = "delivered";
  const run: WorkflowRunState = {
    runId: projectId, projectId, workflowType, updatedAt, startedAt: session?.createdAt, stage,
    subStatus: blocker ? "blocked" : "active", errorCode: blocker?.code, errorMessage: blocker?.message,
    ...activity,
  };
  return {
    project, run, step: deriveStepFromStage(run.stage), reviewItems, reviewSummary, preflight,
    receipts, hasStaleDelivery: receipts.some((receipt) => receipt.stale),
  };
}

export function projectSeriesSnapshot(input: SeriesSnapshotInput): UnifiedProjectState {
  return projectSnapshot({ ...input, workflowType: "series" });
}

export function projectMashupSnapshot(input: MashupSnapshotInput): UnifiedProjectState {
  return projectSnapshot({ ...input, workflowType: "mashup" });
}

/** 传入稳定的只读快照。投影不订阅任务，也不回写原工作流。 */
export function useUnifiedProjectState(input: UnifiedProjectInput): UnifiedProjectState {
  return useMemo(() => projectSnapshot(input), [input]);
}
