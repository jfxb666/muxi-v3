/** 领域状态不依赖 IPC、存储或时钟。时间均由调用方提供，沿用会话的 ISO 时间。 */
export type WorkflowType = "series" | "mashup";
export type WorkflowView = "home" | WorkflowType;
export type WorkflowStage =
  | "idle" | "intake" | "inspecting" | "planning"
  | "review" | "ready_to_deliver" | "exporting" | "delivered";
export type WorkflowSubStatus = "active" | "paused" | "failed" | "cancelled" | "blocked" | "resumable";
export type WorkflowStepId = 1 | 2 | 3;

export type WorkflowErrorCode =
  | "environment_missing" | "source_missing" | "no_clips" | "quality_redline" | "quality_unchecked" | "quality_warning"
  | "duplicate_opening" | "duplicate_ending" | "seam_anomaly"
  | "jianying_unavailable" | "output_path_conflict" | "revision_stale"
  | "task_failed" | "task_failed_recoverable" | "cloud_authorization_unconfirmed";

export interface ProjectSummary {
  projectId: string;
  workflowType: WorkflowType;
  title: string;
  revision: number;
  deliveryRevision?: number;
  updatedAt: string;
  sourcePath?: string;
  clipCount: number;
  lockedCount: number;
}

export interface WorkflowRunState {
  runId: string;
  projectId: string;
  workflowType: WorkflowType;
  stage: WorkflowStage;
  subStatus: WorkflowSubStatus;
  progress?: number;
  stageLabel?: string;
  errorCode?: WorkflowErrorCode;
  errorMessage?: string;
  resumableFromStage?: WorkflowStage;
  startedAt?: string;
  updatedAt: string;
}

const stages: Record<WorkflowStage, { step: WorkflowStepId; next: WorkflowStage[]; back: WorkflowStage[] }> = {
  idle: { step: 1, next: ["intake"], back: [] },
  intake: { step: 1, next: ["inspecting", "planning"], back: ["idle"] },
  inspecting: { step: 1, next: ["planning"], back: ["intake"] },
  planning: { step: 1, next: ["review"], back: ["intake", "inspecting"] },
  review: { step: 2, next: ["ready_to_deliver"], back: ["intake", "planning"] },
  ready_to_deliver: { step: 3, next: ["exporting"], back: ["intake", "review"] },
  exporting: { step: 3, next: ["delivered"], back: ["ready_to_deliver", "review"] },
  delivered: { step: 3, next: [], back: ["intake", "review", "ready_to_deliver"] },
};

export function deriveStepFromStage(stage: WorkflowStage): WorkflowStepId {
  return stages[stage].step;
}

type RunPatch = Partial<Omit<WorkflowRunState, "runId" | "projectId" | "workflowType" | "stage" | "startedAt">>;
export type StageTransition =
  | { ok: true; state: WorkflowRunState }
  | { ok: false; state: WorkflowRunState; reason: string };

export function transitionStage(run: WorkflowRunState, nextStage: WorkflowStage, patch: RunPatch = {}): StageTransition {
  const { next, back } = stages[run.stage];
  const moving = nextStage !== run.stage;
  if (moving && !back.includes(nextStage) && !(run.subStatus === "active" && next.includes(nextStage))) {
    return { ok: false, state: run, reason: `不能从 ${run.stage} 直接进入 ${nextStage}` };
  }
  // 同阶段更新保留断点，显式恢复或退回上游才清除旧错误。
  const subStatus = patch.subStatus ?? (moving ? "active" : run.subStatus);
  const checkpoint = patch.resumableFromStage ?? (moving ? nextStage : run.resumableFromStage ?? run.stage);
  if (subStatus !== "active" && checkpoint !== nextStage && !stages[nextStage].back.includes(checkpoint)) {
    return { ok: false, state: run, reason: "恢复点必须是当前阶段或允许回退的阶段" };
  }
  const state: WorkflowRunState = {
    ...run,
    stage: nextStage,
    subStatus,
    progress: patch.progress ?? (moving ? undefined : run.progress),
    stageLabel: patch.stageLabel ?? (moving ? undefined : run.stageLabel),
    updatedAt: patch.updatedAt ?? run.updatedAt,
    resumableFromStage: subStatus === "active" ? undefined : checkpoint,
    errorCode: subStatus === "active" ? undefined : patch.errorCode ?? (moving ? undefined : run.errorCode),
    errorMessage: subStatus === "active" ? undefined : patch.errorMessage ?? (moving ? undefined : run.errorMessage),
  };
  return { ok: true, state };
}

export type DeliveryTarget = "jianying" | "mp4" | "audit_bundle" | "publish_kit";

export interface DeliveryReceiptRecord {
  receiptId: string;
  projectId: string;
  revision: number;
  target: DeliveryTarget;
  outcome: "succeeded" | "partial" | "failed" | "skipped";
  succeededCount: number;
  failedCount: number;
  /** 复用数为成功数的子集。 */
  reusedCount: number;
  outputPath?: string;
  logPath?: string;
  createdAt: string;
  stale: boolean;
}

/** undefined 表示尚无回执。回执只有和当前版本完全匹配时才有效。 */
export function isDeliveryStale(projectRevision: number, receiptRevision: number | undefined): boolean {
  return receiptRevision !== undefined && receiptRevision !== projectRevision;
}

export function markReceiptsStale(
  receipts: readonly DeliveryReceiptRecord[], currentRevision: number,
): DeliveryReceiptRecord[] {
  return receipts.map((receipt) => ({ ...receipt, stale: isDeliveryStale(currentRevision, receipt.revision) }));
}

export type ReviewStatus = "unseen" | "confirmed" | "edited" | "locked" | "blocked";
export type GateSeverity = "info" | "warning" | "blocker";

export interface GateBlocker {
  id: string;
  code: WorkflowErrorCode;
  severity: GateSeverity;
  title: string;
  message: string;
  targetClipIds?: string[];
  actionLabel?: string;
  actionKind?: string;
  stage: WorkflowStage;
}

export interface ReviewItemState {
  clipId: string;
  label: string;
  sourceRef?: string;
  startSec?: number;
  endSec?: number;
  score?: number;
  status: ReviewStatus;
  locked: boolean;
  issues: GateBlocker[];
  rationale?: string;
  updatedAt: string;
}

function isLocked(item: ReviewItemState): boolean {
  return item.locked || item.status === "locked";
}

/** 按同一项目的 clipId 合并增量重审。保留原顺序和缺席项，重复提案取最后一份。 */
export function mergeAiRereviewPreservingLocked(existing: readonly ReviewItemState[], incoming: readonly ReviewItemState[]) {
  const proposals = new Map(incoming.map((item) => [item.clipId, item]));
  const preservedLockedIds = existing.filter(isLocked).map((item) => item.clipId);
  for (const id of preservedLockedIds) proposals.delete(id);

  const updatedIds: string[] = [];
  const items = existing.map((item) => {
    const replacement = proposals.get(item.clipId);
    if (!replacement) return item;
    updatedIds.push(item.clipId);
    proposals.delete(item.clipId);
    return replacement;
  });
  return {
    items: items.concat([...proposals.values()]),
    preservedLockedIds,
    updatedIds,
    addedIds: [...proposals.keys()],
  };
}

/** 锁定与体检结果相互独立，锁定项仍可能被拦截。队列同优先级保留原顺序。 */
export function summarizeReviewItems(items: readonly ReviewItemState[]) {
  const counts = { total: items.length, pending: 0, blocked: 0, confirmed: 0, edited: 0, locked: 0 };
  const blocked: ReviewItemState[] = [];
  const warnings: ReviewItemState[] = [];
  const pending: ReviewItemState[] = [];
  const reviewed: ReviewItemState[] = [];
  for (const item of items) {
    if (isLocked(item)) counts.locked++;
    if (item.status === "confirmed") counts.confirmed++;
    if (item.status === "edited") counts.edited++;
    if (item.status === "blocked" || item.issues.some((issue) => issue.severity === "blocker")) {
      counts.blocked++;
      blocked.push(item);
      continue;
    }
    const unseen = item.status === "unseen" && !isLocked(item);
    if (unseen) counts.pending++;
    if (item.issues.some((issue) => issue.severity === "warning")) warnings.push(item);
    else if (unseen) pending.push(item);
    else reviewed.push(item);
  }
  return { ...counts, queue: blocked.concat(warnings, pending, reviewed) };
}

export interface DeliveryPreflightInput {
  reviewItems: readonly ReviewItemState[];
  target?: DeliveryTarget;
  environmentReady?: boolean;
  sourcesAvailable?: boolean;
  jianyingAvailable?: boolean;
  outputPathConflict?: boolean;
  projectRevision?: number;
  /** 即将执行的导出请求所见的版本。历史回执失效不妨碍重新导出。 */
  expectedRevision?: number;
  cloudAuthorizationRequired?: boolean;
  cloudAuthorizationConfirmed?: boolean;
  /** 整批方案校验或调用端补充的门禁，不依赖 UI 文案解析。 */
  issues?: readonly GateBlocker[];
}

export interface DeliveryPreflightCheck {
  id: string;
  label: string;
  status: "pass" | "warning" | "blocker";
  detail?: string;
  issues: GateBlocker[];
}

function reviewIssues(item: ReviewItemState): GateBlocker[] {
  const issues = item.issues.map((issue) =>
    issue.targetClipIds?.length ? issue : { ...issue, targetClipIds: [item.clipId] },
  );
  if (item.status === "blocked" && !issues.some((issue) => issue.severity === "blocker")) {
    issues.push({
      id: `blocked:${item.clipId}`, code: "quality_redline", severity: "blocker", title: "成片体检",
      message: `${item.label} 未通过体检，请复检`, stage: "review", targetClipIds: [item.clipId],
    });
  }
  return issues;
}

/** 只列出当前目标适用且有输入的检查。ready 表示这些检查中没有阻塞项。 */
export function evaluateDeliveryPreflight(input: DeliveryPreflightInput) {
  const checks: DeliveryPreflightCheck[] = [];
  const add = (id: string, label: string, issues: readonly GateBlocker[]) => {
    const status = issues.some((issue) => issue.severity === "blocker") ? "blocker"
      : issues.some((issue) => issue.severity === "warning") ? "warning" : "pass";
    const detail = [...new Set(issues.map((issue) => issue.message))].join("；") || undefined;
    checks.push({ id, label, status, detail, issues: [...issues] });
  };
  const requireCheck = (
    passed: boolean | undefined, code: WorkflowErrorCode, title: string, message: string,
    stage: WorkflowStage = "ready_to_deliver",
  ) => {
    if (passed === undefined) return;
    add(code, title, passed ? [] : [
      { id: code, code, title, severity: "blocker", message, stage },
    ]);
  };

  requireCheck(input.environmentReady, "environment_missing", "运行环境", "请检查 FFmpeg 和 FFprobe", "intake");
  requireCheck(input.sourcesAvailable, "source_missing", "素材", "请重新定位缺失的素材", "intake");
  requireCheck(input.reviewItems.length > 0, "no_clips", "成片数量", "请先生成或选择成片", "planning");
  if (input.reviewItems.length) add("review", "成片体检", input.reviewItems.flatMap(reviewIssues));
  if (input.issues) add("plan", "方案校验", input.issues);
  requireCheck(input.target === "jianying" ? input.jianyingAvailable : undefined,
    "jianying_unavailable", "剪映", "请检查剪映和草稿目录");
  requireCheck(input.outputPathConflict === undefined ? undefined : !input.outputPathConflict,
    "output_path_conflict", "输出路径", "目标路径冲突，请更换输出位置");
  requireCheck(input.expectedRevision === undefined ? undefined : input.expectedRevision === input.projectRevision,
    "revision_stale", "项目版本", "项目已经更新，请刷新后重新导出");
  requireCheck(input.cloudAuthorizationRequired ? input.cloudAuthorizationConfirmed === true : undefined,
    "cloud_authorization_unconfirmed", "云端授权", "请先确认云端处理授权", "intake");

  const issues = checks.flatMap((check) => check.issues);
  const blockers = issues.filter((issue) => issue.severity === "blocker");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  return { ready: blockers.length === 0, blockers, warnings, checks };
}
