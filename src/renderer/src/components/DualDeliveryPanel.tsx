import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2, ClipboardList, Film, FolderOpen, Layers, Loader2, Play, RefreshCcw, RotateCcw,
  Scissors, ShieldAlert, ShieldCheck, Square, XCircle, ClipboardCopy,
} from "lucide-react";
import { Chip, EmptyState, formatDateTime, InlineNote, Panel, PanelHead, ProgressBar, useConfirmRequest } from "./ui";
import { canRetry, deliveryErrorCopy, deliveryStageCopy } from "../lib/delivery-copy";
import { deliveryEvidence } from "../lib/delivery-evidence";
import { buildCheckReport, copyText, failedCheckLines } from "../lib/delivery-report";
import { troubleshootingFor } from "../lib/delivery-troubleshooting";

import { compareDirectionNote, compareOptions, compareValidation, defaultBaselineId } from "../lib/plan-chain-compare";
import { describeRetryOutcome } from "../lib/delivery-queue";
import { reuseNote } from "../lib/delivery-reuse-note";
import { buildHandoffText } from "../lib/delivery-handoff";
import { comparisonNote } from "../lib/delivery-comparison";
import { variantEntryNotice } from "../lib/delivery-deep-link";
import { escalateEnvironment } from "../lib/delivery-env-escalation";
import { chainLines, chainSummary } from "../lib/delivery-chain-view";
import { chainJump, scrollPlanIntoView } from "../lib/delivery-chain-jump";
import { EnvEscalationStrip } from "./EnvEscalationStrip";
import { burnChoiceHint, readBurnChoice, saveBurnChoice, type BurnChoice } from "../lib/caption-burn-choice";
import { onboardingComplete, onboardingSteps } from "../lib/delivery-onboarding";
import {
  PLAN_FILTERS,
  filterPlans,
  hiddenSelectionNotice,
  needsCurrentVersionDelivery,
  planFilterCounts,
  type PlanFilterId,
} from "../lib/plan-filter";
import { PLAN_SORTS, sortPlans, type PlanSort } from "../lib/plan-sort";
import { budgetLine, diskFreeFromPreflight, estimateBudget, formatDiskBytes } from "../lib/delivery-budget";
import { lastReclaimLine, reclaimPrompt, reclaimSummary } from "../lib/reclaim-confirm";
import {
  impactLine,
  selectionImpact,
  selectionState,
  toggleAll,
  togglePlan,
} from "../lib/plan-selection";
import { blockerLine, planBlockers, planNeedsAttention } from "../lib/plan-blockers";
import { indexDeliveryCounts, planDeliveryBadge } from "../lib/plan-delivery-badge";
import { rowDeliveryAction } from "../lib/delivery-row-action";
import { snapSummary } from "../lib/delivery-snap-view";
import { needsPreflightFirst } from "../lib/preflight-view";
import { summarizeBatchStart } from "../lib/delivery-batch-result";
import { recreateCandidates, recreateNote } from "../lib/delivery-batch-recreate";
import {
  currentVersionNotice,
  deliverButtonLabel,
  versionDeliveryNote,
  versionDeliveryTone,
} from "../lib/plan-version-view";
import { batchIdsToFetch, mergeVariantTitles, planOriginLabel } from "../lib/plan-origin";
import { planChainDeltas } from "../lib/plan-chain-delta";
import { captionNote, ROLE_LABELS, segmentRows, segmentSummary } from "../lib/plan-segments";
import { isActivationKey, isRowMoveKey, nextRowIndex } from "../lib/plan-keyboard";
import { elapsedSince, estimateRemainingMs, formatDuration as formatElapsed } from "../lib/delivery-timing";
import { EditPlanSegmentEditor, type DraftSegment } from "./EditPlanSegmentEditor";
import { DeliveryJobCard } from "./DeliveryJobCard";
import { PolicyNotesPanel } from "./PolicyNotesPanel";
import { DeliveryQueue } from "./DeliveryQueue";
import { DeliveryAuditPanel } from "./DeliveryAuditPanel";
import { auditAgeNote, auditFor, auditScopeNote, type ScopedAudit } from "../lib/delivery-audit-scope";
import { timelineLines, type TimelineLine } from "../lib/delivery-timeline";
import { DeliveryDiagnosticSummary } from "./DeliveryDiagnosticSummary";
import type { TimingBaseline } from "../lib/delivery-timings";
import { statsLine, statsScopeNote, statsTone, windowLine } from "../lib/delivery-stats-view";
import { matchesQuery, parseEntryMemory, pickBatchId, pickVariantId, serializeEntryMemory } from "../lib/cep-entry";
import { DeliveryPreflightPanel } from "./DeliveryPreflightPanel";
import { healthChip } from "../lib/delivery-health-view";
import { PlanDiffPanel } from "./PlanDiffPanel";
import { PLAN_BUCKET_COPY, bucketForCounts } from "../lib/delivery-plan-view";
import { returnLinks, returnNote } from "../lib/delivery-return-link";
import { batchDeliverableNote, batchDeliverablePlans } from "../lib/delivery-batch-select";
import { footprintLine } from "../../../shared/plan-footprint";
import { timelineCostText } from "../../../shared/draft-timelines";
import { useNavigate } from "react-router-dom";
import { tasksLinkForVariant } from "../lib/delivery-task-link";
import { clearVariantOnBatchChange, entryFromPlan } from "../lib/delivery-entry-sync";
import { planMemoryKey, parsePlanMemory, pickRestoredPlanId, serializePlanMemory } from "../lib/delivery-selection-memory";
import { ACTIVE, JOB_STATUS, PLAN_STATUS, TARGET_LABEL, formatDuration } from "../lib/delivery-labels";
import { failureFocusText, failureSegmentIndex } from "../lib/delivery-failure-focus";
import { revisionCanDeliver, revisionHandoffText, type RevisionHandoff } from "../lib/delivery-revision-handoff";
import { batchFailureItems, failureScopeText, type BatchFailureItem } from "../lib/delivery-batch-failures";
import { retrySplit } from "../lib/delivery-retry-env";
import { planCheckIssues, planCheckNote, planCheckSummary, policyRowNote } from "../lib/delivery-plan-checks";
import { captionDiff, captionDiffNote } from "../lib/caption-diff";
import { planLockBadge, planVersionTitle } from "../lib/delivery-plan-view";

/**
 * 双交付面板（导出页）：把 CEP 计划与 MP4 / 剪映两条交付任务暴露给用户。
 *
 * 为什么放在导出页：原先「开始交付」只能通过 IPC 手动触发，界面上完全没有入口，
 * 用户看到的就是“点了没反应”。这里至少给出：列表 → 状态 → 进度 → 重试/取消/重建。
 *
 * 轮询策略：有 queued/running/verifying 的任务时 2.5s 一次，全部终态后降到 10s，
 * 页面隐藏时停轮询——避免空转刷新拖慢渲染进程。
 */

import type {
  DeliveryAggregateDto,
  DeliveryAggregateDto as AggregateRow,
  DeliveryJobViewDto as DeliveryJobRow,
  DraftFootprintDto,
  EditPlanDiffDto,
  EditPlanListDto as EditPlanPage,
  PlanChainEntryDto,
  PreflightResultDto,
  DiskUsageReportDto,
  ReclaimReportDto,
  ReclaimHistoryDto,
  ReclaimRecordDto,
  ReclaimRunResultDto,
  EnvironmentHealthDto,
  DeliveryAuditDto,
  DeliveryRetryFailedResultDto,
  DeliveryOverviewDto,
  DeliveryStatsDto,
  DeliveryDiagnosticsDto,
  DeliveryChainHistoryDto,
  DeliveryStartManyResultDto,
  EditPlanViewDto as EditPlanRow,
  SnapEditPlanResultDto,
} from "../../../shared/schemas/delivery-ipc";

type IpcFailure = { ok: false; error: string; code?: string; message?: string; retryable?: boolean; details?: unknown };
type IpcResult<T> = { ok: true; data: T } | IpcFailure;

/** 从 IPC 错误的 details 里取出预检提醒条目（服务层只传 checks 数组）。 */
function extractPreflightChecks(details: unknown): Array<{ id: string; message: string }> {
  if (!details || typeof details !== "object") return [];
  const checks = (details as { checks?: unknown }).checks;
  if (!Array.isArray(checks)) return [];
  return checks
    .filter((item): item is { id: string; message: string } => {
      return Boolean(item) && typeof (item as { id?: unknown }).id === "string";
    })
    .map((item) => ({ id: item.id, message: String(item.message ?? "") }));
}


const PLAN_PAGE_SIZE = 30;
/** 队列一次读多少条；读满时 DeliveryQueue 会在表头说明还有更早的没读（§26.115）。 */
const JOB_PAGE_LIMIT = 40;

export function DualDeliveryPanel({
  projectId,
  initialPlanId,
  initialVariantId = "",
  initialAudit = false,
}: {
  projectId: string;
  initialPlanId?: string;
  /** 从概览页「去自检」进来时，落地就跑一次只读自检（§26.52）。 */
  initialAudit?: boolean;
  initialVariantId?: string;
}) {
  // 注意：hooks 必须在任何 return 之前——空 projectId 的守卫放在调用点（ExportPage）。
  const navigate = useNavigate();
  const [plans, setPlans] = useState<EditPlanRow[]>([]);
  // 计划行的交付足迹：一次请求拿全项目，不逐行查（§25.111）。
  const [deliveryCounts, setDeliveryCounts] = useState<Map<string, import("../../../shared/schemas/delivery-ipc").PlanDeliveryCountDto>>(new Map());
  const [planFilter, setPlanFilter] = useState<PlanFilterId>("all");
  // 一屏几十行时「哪条最该先看」靠排序，不靠读（§25.112）。
  // 计划行上的检查明细展开状态（§26.86）：一次只展开一行，避免整屏铺满红字。
  const [expandedChecks, setExpandedChecks] = useState<string | null>(null);
  const [planSort, setPlanSort] = useState<PlanSort>("version");
  // 跨计划选择集：批量操作前先把「这 N 条各自会怎样」摆出来（§25.113）。
  const [selectedPlanIds, setSelectedPlanIds] = useState<string[]>([]);
  const [planTotal, setPlanTotal] = useState(0);
  const [variantTitles, setVariantTitles] = useState<Record<string, string>>({});
  const loadedBatchIds = useRef(new Set<string>());
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [aggregate, setAggregate] = useState<AggregateRow | null>(null);
  // 这条方案的历史统计：次数、成败、成功率。重试决策的依据，此前只能靠数队列。
  const [stats, setStats] = useState<DeliveryStatsDto | null>(null);
  // 耗时显示要有"现在"。只在有任务跑的时候每秒推进一次，静止时不动。
  const [nowMs, setNowMs] = useState(() => Date.now());
  const anyRunning = (aggregate?.jobs ?? []).some((job) => job.status === "running" || job.status === "verifying");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [anyRunning]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 字幕烧录意图（§25.125）：初值来自本项目的记忆，生成时随 CEP 一起写进去。
  const [burnChoice, setBurnChoice] = useState<BurnChoice>(() => {
    try {
      return readBurnChoice(window.localStorage, projectId);
    } catch {
      return "oversight";
    }
  });
  // 预检提醒需要用户二次确认：这里存待确认的那一组 checks，避免“点一次就偷偷放行”。
  const [ackNeeded, setAckNeeded] = useState<{ planId: string; mode: "ensure" | "recreate"; checks: Array<{ id: string; message: string }> } | null>(null);
  const [busy, setBusy] = useState<string>("");
  /** 改版刚保存时记下它：条带上直接给「用新版交付」，不用用户滚回去找（§26.27）。 */
  const [revisionHandoff, setRevisionHandoff] = useState<RevisionHandoff | null>(null);
  /** 批量交付没起来的那几条：汇总行只说「3 条」，这里逐条列出来（§26.28）。 */
  const [batchFailures, setBatchFailures] = useState<BatchFailureItem[]>([]);
  // 锁定不可撤销（只能另存新版本），所以要一次确认；原生 confirm 会冻结渲染进程。
  const { confirm, dialog } = useConfirmRequest();
  const [loading, setLoading] = useState(true);
  // 项目级交付队列：面板只显示「选中的那个计划」的两条任务，
  // 20 个变体里到底哪一条挂了，此前在界面上看不出来。
  const [queueJobs, setQueueJobs] = useState<DeliveryJobRow[]>([]);
  // 自检结论带着项目走：切项目后旧结论必须作废，否则会显示成新项目的残留（§26.77）。
  const [scopedAudit, setScopedAudit] = useState<ScopedAudit | null>(null);
  const audit = auditFor(scopedAudit, projectId);
  const auditScopeNoteText = auditScopeNote(scopedAudit, projectId);
  // 自检不会自己刷新：让用户看见它有多旧（§26.78）。
  const auditAgeText = auditAgeNote(scopedAudit, projectId, Date.now());
  const [timeline, setTimeline] = useState<{ jobId: string; lines: TimelineLine[] } | null>(null);
  const [diagnostics, setDiagnostics] = useState<DeliveryDiagnosticsDto | null>(null);
  const [queueFilter, setQueueFilter] = useState<string | null>(null);
  // 历史耗时基准：项目 + 目标维度，一次取两条；卡片据此把「31.2s」写成倍数。
  const [baselines, setBaselines] = useState<{ mp4: TimingBaseline | null; jianying: TimingBaseline | null }>({
    mp4: null,
    jianying: null,
  });
  // 从「整组策划」结果生成 CEP：此前界面完全没有入口，面板永远是空列表。
  const [batches, setBatches] = useState<Array<{ id: string; name: string; minSec: number | null; maxSec: number | null }>>([]);
  const [variants, setVariants] = useState<Array<{ id: string; title: string }>>([]);
  const [genBatch, setGenBatch] = useState("");
  const [genVariant, setGenVariant] = useState("");
  // 批次多了以后翻下拉等于滚动找茬：给两个选择器各配一个过滤框。
  const [batchQuery, setBatchQuery] = useState("");
  const [variantQuery, setVariantQuery] = useState("");
  // 记住上次选到哪（每项目一份），下次进来直接站在同一个工作现场。
  const memoryKey = `muxi.cep.entry.${projectId}`;
  const [memory, setMemory] = useState<{ batchId: string; variantId: string } | null>(null);
  const loadSeq = useRef(0);
  const selectedRef = useRef("");
  const aggregateRef = useRef<AggregateRow | null>(null);
  selectedRef.current = selectedPlanId;
  aggregateRef.current = aggregate;

  const call = useCallback(async <T,>(fn: () => Promise<unknown>): Promise<IpcResult<T>> => {
    return (await fn()) as IpcResult<T>;
  }, []);

  // 从方案页跳过来时，目标可能是「该方案的最新计划」而不是某个具体 planId（§26.9）。
  const variantPlans = useMemo(() => {
    if (!initialVariantId) return [];
    return plans
      .filter((item) => item.variantId === initialVariantId)
      .sort((left, right) => right.planVersion - left.planVersion);
  }, [initialVariantId, plans]);

  // 方案页带来的落点提示：只在「该方案还没有任何计划」时出现（§26.9）。
  useEffect(() => {
    if (!initialVariantId || loading) return;
    if (variantPlans.length === 0) setNotice((current) => current ?? variantEntryNotice(initialVariantId));
  }, [initialVariantId, loading, variantPlans.length]);

  const loadPlans = useCallback(async () => {
    const seq = ++loadSeq.current;
    const result = await call<EditPlanPage>(() => window.muxi.editPlans.list({ projectId, limit: PLAN_PAGE_SIZE }));
    if (seq !== loadSeq.current) return;
    setLoading(false);
    if (!result.ok) {
      setError(result.message || result.error || "读取交付计划失败");
      return;
    }
    setPlans(result.data.plans);
    void window.muxi.delivery
      .planHistory({ projectId })
      .then((history) => {
        if (history.ok) setDeliveryCounts(indexDeliveryCounts(history.data));
      })
      .catch(() => {
        // 足迹是加分项：取不到就不显示徽标，不打扰主流程。
      });
    setPlanTotal(result.data.total);
    if (!selectedRef.current) {
      const memory = parsePlanMemory(window.localStorage.getItem(planMemoryKey(projectId)));
      // 从别的页面点过来的目标计划优先于记忆（§25.151）。
      const newestForVariant = initialVariantId
        ? result.data.plans
            .filter((item) => item.variantId === initialVariantId)
            .sort((left, right) => right.planVersion - left.planVersion)[0]?.id
        : undefined;
      const preferred =
        (initialPlanId && result.data.plans.some((item) => item.id === initialPlanId) ? initialPlanId : undefined) ??
        newestForVariant ??
        memory;
      const restored = pickRestoredPlanId(result.data.plans, preferred);
      if (restored) setSelectedPlanId(restored);
    }
  }, [call, initialPlanId, initialVariantId, projectId]);

  const loadDelivery = useCallback(async (planId: string) => {
    if (!planId) {
      setAggregate(null);
      return;
    }
    const [result, statsResult] = await Promise.all([
      call<AggregateRow>(() => window.muxi.delivery.aggregate({ editPlanId: planId })),
      call<DeliveryStatsDto>(() => window.muxi.delivery.stats({ projectId, editPlanId: planId, sinceDays: 7 })),
    ]);
    if (statsResult.ok) setStats(statsResult.data);
    if (planId !== selectedRef.current) return;
    if (!result.ok) {
      setError(result.message || result.error || "读取交付状态失败");
      return;
    }
    setAggregate(result.data);
  }, [call, projectId]);

  // 基准随队列刷新：新任务成功会改变中位数，所以它不能只在挂载时读一次。
  const loadBaselines = useCallback(async () => {
    const targets = ["mp4", "jianying"] as const;
    const results = await Promise.all(
      targets.map((target) => call<TimingBaseline>(() => window.muxi.delivery.baseline({ projectId, target }))),
    );
    // 读失败保持上一次的值：基准是辅助信息，不该把面板顶成错误态。
    setBaselines((previous) => ({
      mp4: results[0]?.ok ? results[0].data : previous.mp4,
      jianying: results[1]?.ok ? results[1].data : previous.jianying,
    }));
  }, [call, projectId]);

  // 轮询走一次性快照：四个接口各自读库，读的时刻不同，同一屏会自相矛盾。
  const loadOverview = useCallback(
    async (planId: string) => {
      const result = await call<DeliveryOverviewDto>(() =>
        window.muxi.delivery.overview({ projectId, editPlanId: planId || null, queueLimit: 40 }),
      );
      // 快照是辅助视图：读失败保持上一次的值，不把面板顶成错误态。
      if (!result.ok) return;
      setStats(result.data.stats);
      setHealth(result.data.health);
      setQueueJobs(result.data.queue);
      if (planId && planId === selectedRef.current) setAggregate(result.data.aggregate);
    },
    [call, projectId],
  );

  const loadQueue = useCallback(async () => {
    const result = (await window.muxi.delivery.list({ projectId, limit: JOB_PAGE_LIMIT })) as IpcResult<DeliveryJobRow[]>;
    // 队列是辅助视图：读失败不该把面板顶成错误态，用户仍可在计划卡片上操作。
    if (!result.ok) return;
    setQueueJobs(result.data);
  }, [projectId]);

  useEffect(() => {
    void loadPlans();
    void loadQueue();
    void loadBaselines();
  }, [loadPlans, loadQueue]);

  // 只在队列里真有事在跑时才轮询；全部终态就停，避免空转。
  const anyQueueActive = queueJobs.some((job) => ACTIVE.has(job.status));
  // 批量重试的候选：只含后端判定可重试且次数未用尽的失败件。
  useEffect(() => {
    if (!anyQueueActive) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadOverview(selectedRef.current);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [anyQueueActive, loadOverview]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = (await window.muxi.batches.list({ projectId })) as IpcResult<
        Array<{ id: string; name: string; duration_min_sec?: number | null; duration_max_sec?: number | null }>
      >;
      if (cancelled || !result.ok) return;
      setBatches(result.data.map((row) => ({
        id: row.id,
        name: row.name,
        minSec: row.duration_min_sec ?? null,
        maxSec: row.duration_max_sec ?? null,
      })));
      // 记忆先读、再判兼容：批次被删掉时不能拿不存在的 id 当选中值。
      let stored = null as ReturnType<typeof parseEntryMemory>;
      try {
        stored = parseEntryMemory(window.localStorage.getItem(memoryKey));
      } catch {
        // localStorage 本身不可用（隐私模式）时同样按「没有记忆」处理。
      }
      setMemory(stored);
      setGenBatch((current) => pickBatchId(current, stored, result.data));
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, memoryKey]);

  useEffect(() => {
    if (!genBatch) {
      setVariants([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const result = (await window.muxi.batches.variants({ batchId: genBatch })) as IpcResult<
        Array<{ id: string; title: string | null }>
      >;
      if (cancelled || !result.ok) return;
      setVariants(result.data.map((row) => ({ id: row.id, title: row.title ?? row.id.slice(0, 8) })));
      // 记忆里的方案只有在它属于当前批次时才可用，否则会把别的批次的选择带过来。
      setGenVariant((current) => pickVariantId(current, memory, genBatch, result.data));
    })();
    return () => {
      cancelled = true;
    };
  }, [genBatch, memory]);

  async function createFromVariant() {
    if (!genVariant) return;
    setBusy("generate");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.createFromVariant({
        variantId: genVariant,
        createdBy: "renderer",
        burnCaptions: burnChoice === "burn",
      })) as IpcResult<{ plan: EditPlanRow; warnings: string[] }>;
      if (!result.ok) {
        setError(result.message || result.error || "生成 CEP 失败");
        return;
      }
      setSelectedPlanId(result.data.plan.id);
      setNotice(
        result.data.warnings.length > 0
          ? `已生成 CEP v${result.data.plan.planVersion}（${result.data.plan.status}）。提示：${result.data.warnings[0]}`
          : `已生成 CEP v${result.data.plan.planVersion}（${result.data.plan.status}），可以点「校验」。`
      );
      await loadPlans();
    } finally {
      setBusy("");
    }
  }

  // 整批派生：一次为这批里每个就绪方案各生成一份 CEP。
  // 逐条失败不打断（服务层不整体事务），把结果说清楚：成了几条、跳了几条、哪条为什么没成。
  async function createFromBatch() {
    if (!genBatch) return;
    setBusy("generate-batch");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.createFromBatch({
        batchId: genBatch,
        createdBy: "renderer",
      })) as IpcResult<{
        created: EditPlanRow[];
        skipped: Array<{ variantId: string; reason: string; detail: string }>;
        failed: Array<{ variantId: string; code: string; message: string }>;
      }>;
      if (!result.ok) {
        setError(result.message || result.error || "批量生成 CEP 失败");
        return;
      }
      const { created, skipped, failed } = result.data;
      if (created.length > 0) setSelectedPlanId(created[0]!.id);
      const parts = [`生成 ${created.length} 条`];
      if (skipped.length > 0) parts.push(`跳过 ${skipped.length} 条（${skipped[0]!.reason === "already_planned" ? "已有可用版本" : "方案未就绪"}）`);
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条：${failed[0]!.code} ${failed[0]!.message}`);
      setNotice(parts.join("；"));
      await loadPlans();
    } finally {
      setBusy("");
    }
  }

  async function regeneratePlan(row: EditPlanRow) {
    if (!row.variantId) return;
    setBusy(`regen-${row.id}`);
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.regenerate({
        editPlanId: row.id,
        createdBy: "renderer",
      })) as IpcResult<{ plan: EditPlanRow; warnings: string[] }>;
      if (!result.ok) {
        setError(result.message || result.error || "重新生成失败");
        return;
      }
      setSelectedPlanId(result.data.plan.id);
      setNotice(`已从方案重新派生 v${result.data.plan.planVersion}，取代 v${row.planVersion}；本版的段级改动已丢弃（旧版保留为 superseded）`);
      await loadPlans();
    } finally {
      setBusy("");
    }
  }

  /** 吸附建议：只读——吸附会改段长，可能撞批次预算，所以这里只给结论不下手（§26.7）。 */
  /** 批准这一版作为基线（§26.20）：locked 之后内容不再变，改版只能 supersede。 */
  async function lockRow(row: EditPlanRow) {
    confirm({
      title: "锁定这一版",
      confirmLabel: "锁定 v" + row.planVersion,
      description: (
        <span>
          v{row.planVersion} 锁定后内容不再变：吸附建议、改段、重新派生都不会再写进这一版，后续修改需要另存新版本。
        </span>
      ),
      run: async () => {
        setBusy("lock-" + row.id);
        setNotice(null);
        try {
          const raw = await window.muxi.editPlans.lock({ editPlanId: row.id });
          const result = raw as IpcResult<{ id: string; status: string }>;
          if (!result.ok) {
            setError(result.message || "锁定失败");
            return;
          }
          setNotice("已锁定 v" + row.planVersion + "：内容不再变，后续修改请另存新版本");
          await loadOverview(row.id);
        } finally {
          setBusy("");
        }
      },
    });
  }

  async function suggestSnap(row: EditPlanRow) {
    setBusy(`snap-${row.id}`);
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.snap({ editPlanId: row.id })) as IpcResult<SnapEditPlanResultDto>;
      if (!result.ok) {
        setError(result.message || result.error || "吸附建议计算失败");
        return;
      }
      setNotice(snapSummary(result.data, { previousDurationMs: row.expectedDurationMs }));
    } finally {
      setBusy("");
    }
  }

  /** 导出诊断包：失败排障时让用户一键把上下文交出来，而不是我们隔着屏幕问「几点几分点了什么」。 */
  async function exportDiagnostics(row: DeliveryJobRow) {
    setBusy(`diag-${row.id}`);
    setError(null);
    try {
      const result = (await window.muxi.delivery.exportDiagnostics({ jobId: row.id })) as IpcResult<{ path: string }>;
      if (!result.ok) {
        setError(result.message || result.error || "导出诊断包失败");
        return;
      }
      setNotice(`诊断包已写入 ${result.data.path}`);
      await window.muxi.shell.showItemInFolder(result.data.path);
    } finally {
      setBusy("");
    }
  }

  /**
   * 时间线：诊断包里的事件表读成人话。
   *
   * 放在**查看**而不是导出之后，是因为排障时最常见的动作是「这条为什么失败」——
   * 让用户先导出一个 JSON 再自己打开找，等于把我们的工作交给他。
   */
  async function loadTimeline(row: DeliveryJobRow) {
    setBusy(`timeline-${row.id}`);
    setError(null);
    try {
      const result = (await window.muxi.delivery.diagnose({ jobId: row.id })) as IpcResult<DeliveryDiagnosticsDto>;
      if (!result.ok) {
        setError(result.message || result.error || "读取时间线失败");
        return;
      }
      setTimeline({ jobId: row.id, lines: timelineLines(result.data.events, { limit: 40 }) });
      setDiagnostics(result.data);
    } finally {
      setBusy("");
    }
  }

  async function startStaleVersionBatch() {
    if (staleVersionPlans.length === 0) return;
    await startManyPlans(staleVersionPlans, "start-many");
  }

  // 一次交付整批（SPEC §26.5）：挑选规则在 delivery-batch-select，这里只管发。
  async function startBatchDelivery() {
    if (batchPicked.length === 0) return;
    await startManyPlans(batchPicked, "start-batch");
  }

  // mode 透传：批量重建（§26.23）与批量交付是同一个通道，区别只在任务是否换新。
  // 重建批量（§26.23）：只挑「最近一次交付失败」的可交付计划；换新任务而不是重试。
  async function recreateFailedBatch() {
    const picked = plans.filter((plan) => recreateList.some((item) => item.planId === plan.id));
    await startManyPlans(picked, "recreate-batch", "recreate");
  }

  async function startManyPlans(list: typeof plans, busyTag: string, mode?: "ensure" | "recreate") {
    if (list.length === 0) return;
    setBusy(busyTag);
    setError(null);
    setNotice(null);
    try {
      const expected: Record<string, string> = {};
      for (const plan of list) expected[plan.id] = plan.specSha256;
      const result = (await window.muxi.delivery.startMany({
        editPlanIds: list.map((plan) => plan.id),
        expectedSpecSha256: expected,
        mode,
      })) as IpcResult<DeliveryStartManyResultDto>;
      if (!result.ok) {
        setError(result.message || "批量交付失败");
        return;
      }
      // 局部成功是常态：按原因归组说清「起来几条、没起来几条」，不假装全成也不整批失败（§25.156）。
      const summary = summarizeBatchStart(result.data);
      setNotice(summary.line);
      setBatchFailures(batchFailureItems(result.data, list));
      await loadOverview(selectedPlanId ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  // 行尾交付：先确保有一份针对这条计划的预检结论，再开始（§25.155）。
  async function startFromRow(planId: string) {
    setSelectedPlanId(planId);
    if (needsPreflightFirst(preflight, Date.now())) {
      setBusy("start");
      setError(null);
      try {
        const result = (await window.muxi.delivery.preflight({ editPlanId: planId })) as IpcResult<unknown>;
        if (!result.ok) {
          setError(result.message || "预检失败");
          if ((result.code || result.error) === "preflight_failed") setNotice("预检未通过，先按提示处理环境再交付");
          return;
        }
        setPreflight(result.data as typeof preflight);
      } finally {
        setBusy("");
      }
    }
    await startDeliveryFlow("ensure", false, planId);
  }

  async function startDeliveryFlow(mode: "ensure" | "recreate", acknowledge = false, explicitPlanId?: string) {
    const planId = explicitPlanId ?? selectedPlanId;
    if (!planId) return;
    setBusy("start");
    setError(null);
    setNotice(null);
    try {
      // 只调一次：失败时按 code 分流，绝不重试式地再调一遍（那会重复落库）。
      const result = (await window.muxi.delivery.start({
        editPlanId: planId,
        mode,
        acknowledgeWarnings: acknowledge,
      })) as IpcResult<unknown>;
      if (!result.ok) {
        if (result.code === "preflight_needs_ack") {
          const warnings = extractPreflightChecks(result.details);
          setAckNeeded({ planId, mode, checks: warnings });
          setNotice(`预检有 ${warnings.length} 项提醒，确认后才开始交付`);
          return;
        }
        if (result.code === "preflight_failed") {
          setError(result.message || "交付前预检未通过");
          await runPreflight();
          return;
        }
        setError(result.message || result.error || "开始交付失败");
        return;
      }
      setAckNeeded(null);
      // 「复用」和「重做」都是用户看不见的动作：前者省了几分钟，后者说明产物丢了。
      // 不说明的话，「明明成功过怎么又在跑」会变成一次凭空的信任消耗（§25.121）。
      const reuse = reuseNote(result.data as { reused?: string[]; revived?: string[] });
      if (reuse) setNotice(reuse.text);
      await loadDelivery(planId);
      await loadPlans();
    } finally {
      setBusy("");
    }
  }

  /** 交接说明：只读当前状态、不改库（§25.122）。 */
  async function copyHandoff() {
    if (!plan || !aggregate) return;
    const text = buildHandoffText({
      planId: plan.id,
      planVersion: plan.planVersion,
      overall: aggregate.overall,
      mp4: aggregate.mp4,
      jianying: aggregate.jianying,
      jobs: aggregate.jobs,
    });
    if (!text) {
      setNotice("当前没有可交接的内容");
      return;
    }
    const ok = await copyText(text);
    setNotice(ok ? "已复制交接说明" : "复制失败（可展开手动选）");
  }

  async function loadMorePlans() {
    setBusy("more");
    try {
      const result = await call<EditPlanPage>(() =>
        window.muxi.editPlans.list({ projectId, limit: PLAN_PAGE_SIZE, offset: plans.length })
      );
      if (!result.ok) {
        setError(result.message || result.error || "读取更多计划失败");
        return;
      }
      const seen = new Set(plans.map((item) => item.id));
      setPlans([...plans, ...result.data.plans.filter((item) => !seen.has(item.id))]);
      setPlanTotal(result.data.total);
    } finally {
      setBusy("");
    }
  }

  async function saveRevision(segments: DraftSegment[]) {
    if (!plan) return;
    setBusy("save-revision");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.revise({
        editPlanId: plan.id,
        segments,
        createdBy: "renderer",
      })) as IpcResult<EditPlanRow>;
      if (!result.ok) {
        setError(result.message || result.error || "保存新版本失败");
        return;
      }
      setSelectedPlanId(result.data.id);
      setRevisionHandoff({ planId: result.data.id, planVersion: result.data.planVersion, status: result.data.status });
      const captionNote = (() => {
        const before = (plan.spec as { captions?: { segments?: unknown } } | null)?.captions?.segments;
        const after = (result.data.spec as { captions?: { segments?: unknown } } | null)?.captions?.segments;
        if (!Array.isArray(before) || !Array.isArray(after)) return null;
        // 字幕坐标由服务端重算（§26.47）：这里只负责说清「动了几条」（§26.48）。
        return captionDiffNote(captionDiff(before, after));
      })();
      setNotice(
        (result.data.status === "validated"
          ? `已保存 v${result.data.planVersion}，可以点「开始交付」。`
          : `已保存 v${result.data.planVersion}，但校验未通过（${result.data.status}）：先看校验原因再交付。`) +
          (captionNote ? ` ${captionNote}` : "")
      );
      await loadPlans();
    } finally {
      setBusy("");
    }
  }

  // 计划列表轻量刷新：新建计划后不用手动刷新页面。
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadPlans();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [loadPlans]);

  // 交付状态轮询：有活动任务时 2.5s 一次，全部终态后放慢到 10s；页面隐藏时暂停快轮询。
  useEffect(() => {
    if (!selectedPlanId) return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      await loadDelivery(selectedPlanId);
      if (cancelled) return;
      const current = aggregateRef.current;
      // 状态字符串决定轮询节奏：任一轨道在跑就 2.5s，否则 10s（不做无效高频轮询）。
      const active = current ? ["mp4", "jianying"].some((target) => ACTIVE.has(String(current[target as "mp4" | "jianying"]))) : false;
      timer = window.setTimeout(() => {
        if (document.visibilityState === "visible") void tick();
        else timer = window.setTimeout(() => void tick(), 1_000);
      }, active ? 2_500 : 10_000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [selectedPlanId, loadDelivery]);

  // 交付史按版本链读：v1 的失败不因为 v2 成功而消失（§25.142）。
  async function loadChain(open: boolean) {
    if (!open || !selectedPlanId) return;
    setChainBusy(true);
    const result = await window.muxi.delivery.chainHistory({ editPlanId: selectedPlanId, limit: 20 });
    setChainBusy(false);
    if (result.ok) setChainHistory(result.data);
    else setNotice(result.error);
  }

  async function retryAllFailed() {
    setBusy("retryAll");
    setError(null);
    setNotice(null);
    try {
      // 环境项没解决的失败不排进去：重试只会得到同一个错，还占掉三次尝试（§26.30）。
      const split = retrySplit(queueJobs, escalation);
      const result = (await window.muxi.delivery.retryFailed({
        projectId,
        skipCodes: split.skipCodes,
      })) as IpcResult<DeliveryRetryFailedResultDto>;
      if (!result.ok) {
        setError(result.message || result.error || "批量重试失败");
        return;
      }
      setNotice(describeRetryOutcome(result.data));
      await Promise.all([
        loadQueue(),
        loadBaselines(),
        selectedPlanId ? loadDelivery(selectedPlanId) : Promise.resolve(),
      ]);
    } finally {
      setBusy("");
    }
  }

  async function validatePlan() {
    if (!selectedPlanId) return;
    setBusy("validate");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.validate({ editPlanId: selectedPlanId })) as IpcResult<{
        status: string;
        checks: Array<{ id: string; status: string; message: string }>;
      }>;
      if (!result.ok) {
        setError(result.message || result.error || "校验失败");
        return;
      }
      const failed = result.data.checks.filter((check) => check.status === "fail");
      setNotice(
        result.data.status === "validated"
          ? "校验通过：素材、哈希与预算均满足，可以开始交付。"
          : `校验未通过：${failed.length} 项失败（${failed.slice(0, 2).map((check) => check.id).join("、") || "见校验报告"}）`
      );
      await loadPlans();
      await loadDelivery(selectedPlanId);
    } finally {
      setBusy("");
    }
  }

  async function run(action: string, fn: () => Promise<unknown>) {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const result = (await fn()) as IpcResult<unknown>;
      if (!result.ok) {
        setError(result.message || result.error || "操作失败");
        return false;
      }
      await loadDelivery(selectedPlanId);
      await loadPlans();
      return true;
    } finally {
      setBusy("");
    }
  }

  const plan = plans.find((item) => item.id === selectedPlanId) ?? null;
  // 选中计划变了对齐入口下拉；只跟 selection 走，用户手改下拉不会被弹回（§25.149）。
  const lastSyncedPlan = useRef("");
  useEffect(() => {
    if (!plan || lastSyncedPlan.current === plan.id) return;
    lastSyncedPlan.current = plan.id;
    const incoming = entryFromPlan(plan);
    if (!incoming) return;
    setGenBatch(incoming.batchId);
    setGenVariant(incoming.variantId);
  }, [plan]);
  const [diff, setDiff] = useState<EditPlanDiffDto | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  useEffect(() => {
    // 切换计划后旧的差异不再对应当前版本，清掉避免误读。
    setDiff(null);
  }, [selectedPlanId]);
  const [preflight, setPreflight] = useState<PreflightResultDto | null>(null);
  const [chainHistory, setChainHistory] = useState<DeliveryChainHistoryDto | null>(null);
  const [chainBusy, setChainBusy] = useState(false);
  // 磁盘占用：只扫不删，有界扫描；按需刷新，不跟着 3 秒轮询跑（§25.115）。
  const [usage, setUsage] = useState<DiskUsageReportDto | null>(null);
  // 可清理清单只报「无引用」项；删除是两段式（§25.117）。
  const [reclaim, setReclaim] = useState<ReclaimReportDto | null>(null);
  const [reclaimArmed, setReclaimArmed] = useState(false);
  const [reclaimHistory, setReclaimHistory] = useState<ReclaimRecordDto[]>([]);
  const [health, setHealth] = useState<EnvironmentHealthDto | null>(null);
  const loadUsage = useCallback(async () => {
    if (!projectId) return;
    const [usageResult, reclaimResult, historyResult] = await Promise.all([
      window.muxi.delivery.diskUsage({ projectId }) as Promise<IpcResult<DiskUsageReportDto>>,
      window.muxi.delivery.reclaimables({ projectId }) as Promise<IpcResult<ReclaimReportDto>>,
      window.muxi.delivery.reclaimHistory({ projectId, limit: 5 }) as Promise<IpcResult<ReclaimHistoryDto>>,
    ]);
    // 静默失败：占用与可清理项都是辅助信息，读不到不该把面板顶成错误态。
    if (usageResult.ok) setUsage(usageResult.data);
    if (reclaimResult.ok) setReclaim(reclaimResult.data);
    if (historyResult.ok) setReclaimHistory(historyResult.data.records);
  }, [projectId]);

  const runReclaim = useCallback(async () => {
    if (!projectId || !reclaim) return;
    const result = (await window.muxi.delivery.reclaim({
      projectId,
      token: reclaim.token,
      paths: reclaim.items.map((item) => item.path),
    })) as IpcResult<ReclaimRunResultDto>;
    setReclaimArmed(false);
    if (!result.ok) {
      setNotice(result.error);
      // 清单已失效时服务端一项都没删，重新扫描让用户看到新清单。
      void loadUsage();
      return;
    }
    setNotice(reclaimSummary(result.data));
    void loadUsage();
  }, [loadUsage, projectId, reclaim]);

  const loadHealth = useCallback(async () => {
    if (!projectId) return;
    const result = (await window.muxi.delivery.health({ projectId })) as IpcResult<EnvironmentHealthDto>;
    // 静默失败：环境结论是辅助信息，读取失败不该把面板顶成错误态。
    if (result.ok) setHealth(result.data);
  }, [projectId]);
  useEffect(() => {
    setHealth(null);
    setUsage(null);
    void loadHealth();
    void loadUsage();
  }, [loadHealth]);
  useEffect(() => {
    // 计划换了，上一次的预检结论就不再成立。
    setPreflight(null);
  }, [selectedPlanId]);

  // 选中计划写进项目维度记忆：切走再回来不必重新找（§25.148）。
  useEffect(() => {
    if (!selectedPlanId) return;
    window.localStorage.setItem(planMemoryKey(projectId), serializePlanMemory(selectedPlanId));
  }, [projectId, selectedPlanId]);
  const [chain, setChain] = useState<PlanChainEntryDto[]>([]);
  useEffect(() => {
    let alive = true;
    setChain([]);
    if (!selectedPlanId) return () => { alive = false; };
    void (async () => {
      const result = (await window.muxi.editPlans.chain({ editPlanId: selectedPlanId })) as IpcResult<{ plans: PlanChainEntryDto[] }>;
      // 静默失败：链只是导航辅助，不该把面板顶成错误态。
      if (alive && result.ok) setChain(result.data.plans);
    })();
    return () => { alive = false; };
  }, [selectedPlanId, plans.length]);
  const [baselineId, setBaselineId] = useState<string | null>(null);
  useEffect(() => {
    // 链换了就重算默认基线，否则会拿着上一条链的版本去对比（后端只校验同项目）。
    setBaselineId(defaultBaselineId(chain, selectedPlanId));
  }, [chain, selectedPlanId]);
  const baselineOptions = compareOptions(chain, selectedPlanId);
  const baselineVersion = chain.find((entry) => entry.planId === baselineId)?.planVersion ?? null;
  const currentVersion = chain.find((entry) => entry.planId === selectedPlanId)?.planVersion ?? null;
  const directionNote = compareDirectionNote(baselineVersion, currentVersion);

  const runPreflight = useCallback(async () => {
    if (!selectedPlanId) return;
    setBusy("preflight");
    setError(null);
    try {
      const result = (await window.muxi.delivery.preflight({ editPlanId: selectedPlanId })) as IpcResult<PreflightResultDto>;
      if (!result.ok) {
        setError(result.message || result.error || "预检失败");
        return;
      }
      setPreflight(result.data);
      // 预检即刷新环境结论：用户点过一次，就不该再点第二次才看到环境状态。
      void loadHealth();
      if (result.data.ready) setNotice("预检通过：素材、输出目录、草稿库与 CLI 就绪");
    } finally {
      setBusy("");
    }
  }, [selectedPlanId, loadHealth]);

  const runAudit = useCallback(async () => {
    setBusy("audit");
    setError(null);
    try {
      const result = (await window.muxi.delivery.audit({ projectId })) as IpcResult<DeliveryAuditDto>;
      if (!result.ok) {
        setError(result.message || result.error || "自检失败");
        return;
      }
      setScopedAudit({ projectId, audit: result.data, ranAt: new Date().toISOString() });
    } finally {
      setBusy("");
    }
  }, [projectId]);

  // 从概览页「去自检」进来：只跑一次，避免刷新后又被重跑（§26.52）。
  const initialAuditRun = useRef(false);
  useEffect(() => {
    if (!initialAudit || initialAuditRun.current) return;
    initialAuditRun.current = true;
    void runAudit();
  }, [initialAudit, runAudit]);
  const showDiff = useCallback(async () => {
    const check = compareValidation(baselineId, selectedPlanId);
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    setDiffLoading(true);
    try {
      const result = (await window.muxi.editPlans.diff({
        leftPlanId: baselineId!,
        rightPlanId: selectedPlanId!,
      })) as IpcResult<EditPlanDiffDto>;
      if (!result.ok) {
        setError(result.message || result.error || "对比失败");
        return;
      }
      setDiff(result.data);
    } finally {
      setDiffLoading(false);
    }
  }, [baselineId, selectedPlanId]);

  // aggregate.mp4 / .jianying 是状态字符串，任务行在 aggregate.jobs 里（按 target 取）。
  const jobs = aggregate ? aggregate.jobs.filter((job) => job.target === "mp4" || job.target === "jianying") : [];
  const anyActive = jobs.some((job) => ACTIVE.has(job.status));
  // 先筛后排：排序不改变筛选结果，只改读的顺序。
  const deliveryFactsOf = (plan: { id: string }) => deliveryCounts.get(plan.id);
  const visiblePlans = sortPlans(filterPlans(plans, planFilter, deliveryFactsOf), deliveryCounts, planSort);
  // 只在**当前页**内算差异：跨页比较需要把整条链取回来，那是「对比上一版」按钮的活。
  const chainDeltas = planChainDeltas(visiblePlans);

  // 逐个批次补方案标题：只在「本页出现新批次」时各拉一次，不做每行一次 IPC。
  useEffect(() => {
    const ids = batchIdsToFetch(plans, loadedBatchIds.current);
    if (ids.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const batchId of ids) {
        const result = (await window.muxi.batches.variants({ batchId })) as IpcResult<
          Array<{ id: string; title: string | null }>
        >;
        if (cancelled) return;
        // 失败不标记为已加载：下次渲染会重试，但界面已退化为「方案标题未加载」。
        if (!result.ok) continue;
        loadedBatchIds.current.add(batchId);
        setVariantTitles((current) => mergeVariantTitles(current, result.data));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [plans]);
  useEffect(() => {
    setChainHistory(null);
  }, [selectedPlanId]);
  const filterCounts = planFilterCounts(plans, deliveryFactsOf);
  const selectedPlans = plans.filter((plan) => selectedPlanIds.includes(plan.id));
  const impact = selectionImpact(selectedPlans, deliveryCounts);
  // 交付是串行的，磁盘是唯一会互相挤压的资源：把「一起点」的真实代价先算出来（§25.114）。
  const budget = estimateBudget(selectedPlans, { freeBytes: diskFreeFromPreflight(preflight) });
  const budgetText = budgetLine(budget);
  const staleVersionPlans = plans.filter((plan) => needsCurrentVersionDelivery(deliveryCounts.get(plan.id)));
  // 最近一次交付失败、且仍可交付的计划（§26.23）：批量重建只对它们有意义。
  const recreateList = recreateCandidates(plans, queueJobs);
  const batchPicked = batchDeliverablePlans(plans);
  // 批次足迹（§26.11）：只读统计「这批判交付会是几个草稿、素材复制多少」，
  // 让「一方案一草稿 vs 一草稿多时间线」的取舍有数字，不靠我口头判断。
  const pickedBatchId = batchPicked.find((plan) => plan.batchId)?.batchId ?? "";
  const [footprint, setFootprint] = useState<DraftFootprintDto | null>(null);
  useEffect(() => {
    if (!pickedBatchId) {
      setFootprint(null);
      return;
    }
    let alive = true;
    void window.muxi.delivery
      .draftFootprint({ batchId: pickedBatchId })
      .then((result) => {
        if (alive && result.ok) setFootprint(result.data);
      })
      .catch(() => {
        // 足迹是解释性数字：取不到就不显示，不影响交付。
      });
    return () => {
      alive = false;
    };
  }, [pickedBatchId]);
  const staleBudgetText = budgetLine(estimateBudget(staleVersionPlans));
  // 同一个环境项反复失败时，队列自己不会说「这是同一件事」（§25.139）。
  const escalation = escalateEnvironment(queueJobs, {
    disk: {
      requiredBytes: budget.estimatedBytes,
      freeBytes: diskFreeFromPreflight(preflight),
      reclaimableBytes: reclaim?.totalBytes ?? null,
    },
  });
  const prompt = reclaimPrompt(reclaim, reclaimArmed);
  const lastReclaim = lastReclaimLine(reclaimHistory, Date.now());
  const impactText = impactLine(impact);
  const visibleSelection = selectionState(selectedPlanIds, visiblePlans.map((plan) => plan.id));
  const hiddenNotice = hiddenSelectionNotice(selectedPlanId, visiblePlans, planFilter);
  // 三步引导：只指「下一步」，全部走通后自己消失（常驻引导会变成噪音）。
  const steps = onboardingSteps({
    planCount: planTotal,
    selectedPlanId,
    planStatus: plan?.status ?? null,
    overall: aggregate?.overall ?? null,
  });

  return (
    <Panel className="mb-3">
      {!onboardingComplete(steps) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5" data-testid="cep-onboarding">
          {steps.map((step, index) => (
            <span
              key={step.id}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px]"
              title={step.detail}
              style={{
                background: step.done ? "var(--color-mint-dim)" : step.current ? "var(--color-amber-dim)" : "var(--color-surface-2)",
                color: step.done ? "var(--color-mint)" : step.current ? "var(--color-amber)" : "var(--color-text-dim)",
              }}
            >
              {step.done ? <CheckCircle2 size={9} /> : <span className="font-mono">{index + 1}</span>}
              {step.label}
            </span>
          ))}
          <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
            {steps.find((step) => step.current)?.detail}
          </span>
        </div>
      )}

      {selectedPlanId && (
          <details
            className="mx-3 mb-1 rounded-md border px-3 py-1.5 text-[10.5px]"
            data-testid="plan-history"
            style={{ borderColor: "var(--color-border)" }}
            onToggle={(event) => void loadChain((event.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer select-none" style={{ color: "var(--color-text-dim)" }}>
              {chainBusy ? "读取交付史…" : chainHistory ? chainSummary(chainHistory, 20) : "交付史（展开看这个方案交过几次）"}
            </summary>
            {chainHistory && chainHistory.entries.length > 0 && (
              <ul className="mt-1 space-y-0.5 font-mono text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                {chainLines(chainHistory, 10).map((line, index) => {
                  const entry = chainHistory.entries[index]!;
                  const jump = chainJump(entry, plans);
                  return (
                    <li key={`${entry.planId}-${entry.target}-${index}`}>
                      <button
                        type="button"
                        data-testid={`chain-jump-${entry.planId}`}
                        className="text-left hover:underline disabled:no-underline"
                        style={{ cursor: jump.inList ? "pointer" : "default", opacity: jump.inList ? 1 : 0.7 }}
                        disabled={!jump.inList}
                        title={jump.inList ? "选中这一版并滚动到计划表" : "这一版不在当前计划列表里（换筛选或换批次）"}
                        onClick={() => {
                          setSelectedPlanId(entry.planId);
                          const found = scrollPlanIntoView(entry.planId, document);
                          if (!found) setNotice(`v${entry.planVersion} 不在当前列表里，换个筛选再找`);
                        }}
                      >
                        {line}
                        {jump.inList ? "" : "（不在当前列表）"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
        )}
      <PolicyNotesPanel />
      {dialog}
      {(() => {
        const back = returnLinks(projectId);
        const note = returnNote({ planId: initialPlanId ?? "", variantId: initialVariantId, audit: initialAudit });
        if (back.length === 0) return null;
        return (
          <div data-testid="delivery-return" className="mb-2 flex flex-wrap items-center gap-1.5 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
            {note && <span className="mr-1">{note}</span>}
            {back.map((link) => (
              <button
                key={link.key}
                data-testid={"return-" + link.key}
                className="mui-btn mui-btn-ghost h-6 px-2 text-[9.5px]"
                onClick={() => navigate(link.to)}
              >
                {link.label}
              </button>
            ))}
          </div>
        );
      })()}
      <PanelHead
        title="双交付（CEP）"
        icon={ClipboardList}
        meta={plans.length > 0 ? (planTotal > plans.length ? `${plans.length}/${planTotal} 个计划` : `${plans.length} 个计划`) : "尚未生成编辑计划"}
        actions={(
          <>
            {stats && statsLine(stats) && (
              <span
                className="text-[9.5px]"
                title={"取消不计入分母；判定少于 3 次时不给成功率。" + statsScopeNote()}
                style={{ color: "var(--color-text-dim)" }}
              >
                <Chip tone={statsTone(stats)} title={windowLine(stats) ?? undefined}>
                  {statsLine(stats)}
                </Chip>
              </span>
            )}
            {aggregate && <Chip tone={anyActive ? "warning" : aggregate.overall === "succeeded" ? "mint" : aggregate.overall === "partial" ? "warning" : "neutral"}>
              {aggregate.overall === "not_started" ? "未开始" : aggregate.overall === "partial" ? "部分成功" : aggregate.overall}
            </Chip>}
            {tasksLinkForVariant(projectId, plan?.variantId ?? null) && (
              <button
                type="button"
                className="text-[10px]"
                style={{ color: "var(--color-accent)" }}
                onClick={() => navigate(tasksLinkForVariant(projectId, plan?.variantId ?? null) as string)}
                data-testid="plan-task-link"
              >
                看该方案的渲染任务
              </button>
            )}
            <Chip tone={healthChip(health).tone} title={healthChip(health).detail}>
              {healthChip(health).label}
            </Chip>
            <button
              className="mui-btn !px-2.5 !py-1 !text-[10px]"
              disabled={!plan || busy !== ""}
              title="交付前预检：素材可读、输出目录可写、草稿库可写、capcut-cli 版本、磁盘余量"
              onClick={() => void runPreflight()}
            >
              {busy === "preflight" ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />} 预检
            </button>
            <button
              className="mui-btn !px-2.5 !py-1 !text-[10px]"
              disabled={!plan || busy !== "" || plan.status === "locked" || plan.status === "superseded"}
              title={plan?.status === "draft" ? "先做一次校验：会检查素材存在性、哈希与预算" : "重新校验计划（不会改动已锁定计划）"}
              onClick={() => void validatePlan()}
            >
              {busy === "validate" ? <Loader2 size={12} className="animate-spin" /> : <ShieldAlert size={12} />} 校验
            </button>
            <button
              className="mui-btn !px-2.5 !py-1 !text-[10px]"
              disabled={!plan || busy !== "" || plan.status === "rejected" || plan.status === "superseded" || plan.status === "draft"}
              title={
                !plan ? "先选择一个计划"
                : plan.status === "draft" ? "计划还是草稿（未通过校验），先点「校验」"
                : "按当前计划生成/刷新 MP4 与剪映草稿两条交付"
              }
              onClick={() => void startDeliveryFlow("ensure")}
            >
              {busy === "start" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
              {deliverButtonLabel(plan ? deliveryCounts.get(plan.id) : null)}
            </button>
            <button
              className="mui-btn !px-2.5 !py-1 !text-[10px]"
              disabled={!plan || !aggregate || busy !== "" || !["succeeded", "partial", "failed", "cancelled"].includes(aggregate.overall)}
              title={
                !aggregate || !["succeeded", "partial", "failed", "cancelled"].includes(aggregate.overall)
                  ? "等两个目标都到终态再交接"
                  : "复制一段交接说明：产物在哪、检查结论、下一步做什么"
              }
              onClick={() => void copyHandoff()}
            >
              <ClipboardCopy size={12} /> 交接说明
            </button>
            {baselineId && (              <button
                className="mui-btn !px-2.5 !py-1 !text-[10px]"
                disabled={diffLoading || busy !== ""}
                title="与下方选中的对比基线做段级对比（默认是上一版）：加减了几段、改了哪几段、顺序与时长变化"
                onClick={() => void showDiff()}
              >
                {diffLoading ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} 对比基线
              </button>
            )}
            <button className="mui-btn !px-2.5 !py-1 !text-[10px]" onClick={() => void loadPlans()} title="刷新列表">
              <RefreshCcw size={12} /> 刷新
            </button>
          </>
        )}
      />

      {(() => {
        const note = currentVersionNotice(plan ? deliveryCounts.get(plan.id) : null);
        if (!note) return null;
        return (
          <div
            className="mb-2 rounded-md border px-2.5 py-1.5 text-[10px]"
            data-testid="current-version-notice"
            style={{ borderColor: "var(--color-warning, #d97706)", color: "var(--color-warning, #d97706)" }}
          >
            {note}
          </div>
        );
      })()}

      {chain.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
          <span className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>版本链</span>
          {chain.map((entry, index) => (
            <button
              key={entry.planId}
              className="mui-btn !px-2 !py-0.5 !text-[10px]"
              style={entry.planId === selectedPlanId ? { borderColor: "var(--color-primary)" } : undefined}
              disabled={busy !== ""}
              title={`v${entry.planVersion} · ${PLAN_STATUS[entry.status]?.label ?? entry.status}${entry.isHead ? " · 当前版本" : ""}`}
              onClick={() => setSelectedPlanId(entry.planId)}
            >
              {index > 0 && <span className="mr-1 opacity-50">→</span>}
              v{entry.planVersion}
              {entry.isHead && <span className="ml-1 opacity-70">·</span>}
            </button>
          ))}
          {baselineOptions.length > 0 && (
            <label className="ml-1 flex items-center gap-1 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
              对比基线
              <select
                className="mui-select !px-1.5 !py-0.5 !text-[9.5px]"
                value={baselineId ?? ""}
                onChange={(event) => {
                  setBaselineId(event.target.value || null);
                  setDiff(null);
                }}
                title="同项目的任意两个版本都能对比，不必相邻"
              >
                {baselineOptions.map((option) => (
                  <option key={option.planId} value={option.planId}>{option.label}</option>
                ))}
              </select>
            </label>
          )}
          {directionNote && (
            <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>{directionNote}</span>
          )}
          {baselineId && (
            <button
              className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
              disabled={diffLoading || busy !== ""}
              title="对比选中的基线与当前版本：加减了几段、改了哪几段、顺序与时长变化"
              onClick={() => void showDiff()}
            >
              {diffLoading ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />} 对比
            </button>
          )}
        </div>
      )}

      {preflight && <DeliveryPreflightPanel preflight={preflight} nowMs={nowMs} />}

      {diff && <PlanDiffPanel diff={diff} />}

      {auditScopeNoteText && (
        <InlineNote tone="warning" icon={undefined}>
          <span className="text-[9px]">{auditScopeNoteText}</span>
        </InlineNote>
      )}
      <DeliveryAuditPanel audit={audit} busy={busy} onRun={() => void runAudit()} ranNote={auditAgeText} />

      {diagnostics && (
        <DeliveryDiagnosticSummary diagnostics={diagnostics} onClose={() => setDiagnostics(null)} />
      )}

      {timeline && (
        <div className="px-3 pt-1" data-testid="delivery-timeline">
          <div className="flex items-center gap-2">
            <span className="text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
              最近 {timeline.lines.length} 步（按写入顺序）
            </span>
            <button className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]" onClick={() => setTimeline(null)}>收起</button>
          </div>
          <ol className="mt-0.5 space-y-0.5">
            {timeline.lines.map((line) => (
              <li key={line.step} className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
                <span className="font-mono">第 {line.step} 步</span> · {line.text}
                {line.gapMs !== null && line.gapMs >= 1000 && (
                  <span
                    className="ml-1"
                    style={{ color: line.slow ? "var(--color-warning)" : "var(--color-text-dim)" }}
                    title="距上一步的时间"
                  >
                    （+{(line.gapMs / 1000).toFixed(1)}s{line.slow ? " · 偏慢" : ""}）
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {error && (
        <div className="px-3 pt-2 text-[10.5px]" style={{ color: "var(--color-error)" }}>{error}</div>
      )}
      {notice && (
        <div className="px-3 pt-2 text-[10.5px]" style={{ color: "var(--color-mint)" }}>{notice}</div>
      )}

      {escalation && <EnvEscalationStrip escalation={escalation} />}

      <DeliveryQueue
        jobs={queueJobs}
        busy={busy}
        selectedPlanId={selectedPlanId}
        onRetryAll={() => void retryAllFailed()}
        onRetryBlocked={(note) => setNotice(note)}
        onSelectPlan={(planId) => setSelectedPlanId(planId)}
        health={health}
        escalation={escalation}
        filter={queueFilter}
        onFilter={setQueueFilter}
        onOpenArtifact={(path) => void window.muxi.shell.showItemInFolder(path)}
        plans={plans}
        readLimit={JOB_PAGE_LIMIT}
        projectId={projectId}
      />

      <div className="px-3 pt-2 flex flex-wrap items-center gap-2 text-[10.5px]">
        <span style={{ color: "var(--color-text-dim)" }}>开一条新线（从方案生成）</span>
        <select
          className="mui-input !py-1 !text-[10px]"
          value={genBatch}
          onChange={(event) => {
            const next = clearVariantOnBatchChange(event.target.value, { batchId: genBatch, variantId: genVariant });
            setGenBatch(next.batchId);
            setGenVariant(next.variantId);
            try {
              window.localStorage.setItem(memoryKey, serializeEntryMemory({ batchId: event.target.value, variantId: "" }));
            } catch {
              // localStorage 不可用（隐私模式等）就跳过记忆，不挡主流程。
            }
          }}
          title="选择一组策划"
        >
          {batches.length === 0 && <option value="">（无批次）</option>}
          {batches
            .filter((row) => matchesQuery(row.name, batchQuery))
            .map((row) => (
              <option key={row.id} value={row.id}>{row.name}</option>
            ))}
        </select>
        {batches.length > 8 && (
          <input
            className="mui-input !py-1 !text-[10px] w-28"
            placeholder="过滤批次…"
            value={batchQuery}
            onChange={(event) => setBatchQuery(event.target.value)}
            title="按名称过滤批次，超过 8 个才显示"
          />
        )}
        <select
          className="mui-input !py-1 !text-[10px]"
          value={genVariant}
          onChange={(event) => {
            setGenVariant(event.target.value);
            try {
              window.localStorage.setItem(memoryKey, serializeEntryMemory({ batchId: genBatch, variantId: event.target.value }));
            } catch {
              // 同上：记忆失败不挡主流程。
            }
          }}
          title="选择要交付的方案"
        >
          {variants.length === 0 && <option value="">（该批次无方案）</option>}
          {variants
            .filter((row) => matchesQuery(row.title, variantQuery))
            .map((row) => (
              <option key={row.id} value={row.id}>{row.title}</option>
            ))}
        </select>
        {variants.length > 8 && (
          <input
            className="mui-input !py-1 !text-[10px] w-28"
            placeholder="过滤方案…"
            value={variantQuery}
            onChange={(event) => setVariantQuery(event.target.value)}
            title="按标题过滤方案，超过 8 个才显示"
          />
        )}
        <label
          className="flex items-center gap-1 text-[10px]"
          title={burnChoiceHint(burnChoice)}
          data-testid="burn-captions"
        >
          <input
            type="checkbox"
            checked={burnChoice === "burn"}
            onChange={(event) => {
              const next: BurnChoice = event.target.checked ? "burn" : "oversight";
              setBurnChoice(next);
              try {
                saveBurnChoice(window.localStorage, projectId, next);
              } catch {
                // 记忆失败不挡主流程。
              }
            }}
          />
          烧录字幕
        </label>
        <button
          className="mui-btn !px-2.5 !py-1 !text-[10px]"
          disabled={!genBatch || busy !== ""}
          onClick={() => void createFromBatch()}
          title="为这批里每个已就绪方案各派生一份 CEP；已有可用版本的方案会跳过，未就绪的也会跳过并说明原因"
        >
          {busy === "generate-batch" ? <Loader2 size={12} className="animate-spin" /> : <Layers size={12} />} 整批生成
        </button>
        <button
          className="mui-btn !px-2.5 !py-1 !text-[10px]"
          disabled={!genVariant || busy !== ""}
          onClick={() => void createFromVariant()}
          title="把方案里的片段、素材指纹与画布参数固化成一份不可变 CEP；与已有版本无关，会作为新的链头"
        >
          {busy === "generate" ? <Loader2 size={12} className="animate-spin" /> : <Scissors size={12} />} 生成
        </button>
      </div>

      {loading ? (
        <div className="p-4 text-center text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>
          <Loader2 size={13} className="animate-spin inline mr-1" /> 读取编辑计划…
        </div>
      ) : plans.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="还没有可交付的编辑计划"
          hint="计划由剧情剪辑策划生成（短期可通过 IPC muxi:editPlans:create 触发）。存在计划后可在此一键生成 MP4 与剪映草稿。"
        />
      ) : (
        <div className="p-3 space-y-3">
          <div className="flex flex-wrap items-center gap-1" data-testid="plan-filter">
            {PLAN_FILTERS.map((entry) => {
              const active = entry.id === planFilter;
              return (
                <button
                  key={entry.id}
                  className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                  title={entry.hint}
                  aria-pressed={active}
                  style={{
                    background: active ? "var(--color-mint-dim)" : undefined,
                    color: active ? "var(--color-mint)" : undefined,
                  }}
                  onClick={() => setPlanFilter(entry.id)}
                >
                  {entry.label}
                  <span className="ml-1 font-mono" style={{ color: "var(--color-text-dim)" }}>
                    {filterCounts[entry.id]}
                  </span>
                </button>
              );
            })}
            {planFilter === "unverified" && staleVersionPlans.length > 0 && (
              <button
                className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                data-testid="deliver-stale-versions"
                disabled={busy !== ""}
                title={`逐条核对每条计划的版本指纹；代价：${staleBudgetText}`}
                onClick={() => void startStaleVersionBatch()}
              >
                {busy === "start-many" ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
                交付这 {staleVersionPlans.length} 条当前版本
              </button>
            )}
            {batchPicked.length > 0 && (
              <button
                className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                data-testid="deliver-batch"
                disabled={busy !== ""}
                title={batchDeliverableNote(plans, batchPicked)}
                onClick={() => void startBatchDelivery()}
              >
                {busy === "start-batch" ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
                交付本批次 {batchPicked.length} 条
              </button>
            )}
            {recreateList.length > 0 && (
              <button
                className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                data-testid="recreate-failed-batch"
                disabled={busy !== ""}
                title={recreateNote(recreateList)}
                onClick={() => void recreateFailedBatch()}
              >
                {busy === "recreate-batch" ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
                重建失败的 {recreateList.length} 条
              </button>
            )}
            {footprint && footprint.plans > 0 && (
              <span
                className="ml-2 text-[9px]"
                data-testid="draft-footprint"
                style={{ color: "var(--color-text-muted)" }}
                title="按 validated/locked 方案与 assets.file_size_bytes 实测得出；缺失大小的素材不计入字节"
              >
                {footprintLine(footprint, formatDiskBytes)}
              </span>
            )}
            {footprint && timelineCostText(footprint.timelines) !== null && (
              <span
                className="ml-1 text-[9px]"
                data-testid="draft-timelines"
                style={{ color: "var(--color-text-muted)" }}
              >
                {timelineCostText(footprint.timelines)}
              </span>
            )}
            {hiddenNotice && (
              <span className="ml-1 text-[9px]" style={{ color: "var(--color-amber)" }}>
                {hiddenNotice}
              </span>
            )}
            <span className="ml-auto flex items-center gap-1" data-testid="plan-sort">
              <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>排序</span>
              {PLAN_SORTS.map((entry) => {
                const active = entry.value === planSort;
                return (
                  <button
                    key={entry.value}
                    className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                    aria-pressed={active}
                    style={{
                      background: active ? "var(--color-mint-dim)" : undefined,
                      color: active ? "var(--color-mint)" : undefined,
                    }}
                    onClick={() => setPlanSort(entry.value)}
                  >
                    {entry.label}
                  </button>
                );
              })}
            </span>
            <span className="ml-2 flex items-center gap-1 text-[9px]" data-testid="disk-usage">
              <span style={{ color: "var(--color-text-dim)" }}>
                {usage
                  ? `占用 ${formatDiskBytes(usage.totalBytes)}（成品 ${formatDiskBytes(usage.renders.bytes)} · 草稿 ${formatDiskBytes(usage.drafts.bytes)} · 库 ${formatDiskBytes(usage.databaseBytes)}）`
                  : "占用未读取"}
              </span>
              <button className="mui-btn !px-1.5 !py-0 !text-[9px]" title="重新扫描成品与 MUXI 草稿目录" onClick={() => void loadUsage()}>
                刷新
              </button>
              {prompt.visible && (
                <button
                  data-testid="reclaim-candidates"
                  className="mui-btn !px-1.5 !py-0 !text-[9px]"
                  title={prompt.detail}
                  style={{
                    color: prompt.armed ? "var(--color-danger)" : "var(--color-amber)",
                    borderColor: prompt.armed ? "var(--color-danger)" : "var(--color-amber)",
                  }}
                  onClick={() => (prompt.armed ? void runReclaim() : setReclaimArmed(true))}
                  onBlur={() => setReclaimArmed(false)}
                >
                  {prompt.label}
                </button>
              )}
              {lastReclaim && (
                <span data-testid="reclaim-history" style={{ color: "var(--color-text-dim)" }}>
                  {lastReclaim}
                </span>
              )}
              {usage && usage.warnings.length > 0 && (
                <span title={usage.warnings.join("；")} style={{ color: "var(--color-amber)" }}>
                  ⚠
                </span>
              )}
            </span>
          </div>
          {impactText && (
            <div
              className="flex flex-wrap items-center gap-2 rounded-md px-2 py-1 text-[9.5px]"
              data-testid="plan-impact"
              style={{ background: "var(--color-surface-2, rgba(255,255,255,0.04))" }}
            >
              <span style={{ color: impact.blocked > 0 ? "var(--color-amber)" : "var(--color-text-muted)" }}>
                {impactText}
              </span>
              {budgetText && (
                <span
                  data-testid="plan-budget"
                  className="text-[9px]"
                  style={{
                    color: budget.verdict === "over" ? "var(--color-danger)" : "var(--color-text-dim)",
                  }}
                >
                  {budgetText}
                </span>
              )}
              <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
                批量交付尚未开放：先看清每条会怎样，再一条条开始。
              </span>
              <button className="mui-btn !px-2 !py-0.5 !text-[9px]" onClick={() => setSelectedPlanIds([])}>
                清除选择
              </button>
            </div>
          )}
          <div className="mui-table-wrap !border-0">
            <table>
              <thead>
                <tr>
                  <th className="w-6">
                    <input
                      type="checkbox"
                      aria-label="全选当前筛选"
                      data-testid="plan-select-all"
                      checked={visibleSelection === "all"}
                      ref={(node) => {
                        if (node) node.indeterminate = visibleSelection === "some";
                      }}
                      disabled={visiblePlans.length === 0}
                      onChange={() => setSelectedPlanIds(toggleAll(selectedPlanIds, visiblePlans.map((plan) => plan.id)))}
                    />
                  </th>
                  <th>计划</th>
                  <th>版本</th>
                  <th>状态</th>
                  <th>预期时长</th>
                  <th>创建时间</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visiblePlans.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                      当前筛选下没有计划；切到「全部」看看。
                    </td>
                  </tr>
                )}
                {visiblePlans.map((row, index) => {
                  const meta = PLAN_STATUS[row.status] ?? { label: row.status, tone: "neutral" as const };
                  const active = row.id === selectedPlanId;
                  return (
                    <tr
                      key={row.id}
                      data-testid={`plan-row-${row.id}`}
                      tabIndex={0}
                      aria-selected={active}
                      onClick={() => setSelectedPlanId(row.id)}
                      onFocus={() => setSelectedPlanId(row.id)}
                      onKeyDown={(event) => {
                        if (isActivationKey(event.key)) {
                          event.preventDefault();
                          setSelectedPlanId(row.id);
                          return;
                        }
                        if (!isRowMoveKey(event.key)) return;
                        const next = nextRowIndex(index, visiblePlans.length, event.key);
                        if (next === null) return;
                        event.preventDefault();
                        const target = document.querySelector<HTMLTableRowElement>(
                          `[data-testid="plan-row-${visiblePlans[next]!.id}"]`,
                        );
                        target?.focus();
                      }}
                      style={{ cursor: "pointer", background: active ? "var(--color-surface-2, rgba(255,255,255,0.04))" : undefined }}
                    >
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`选择计划 ${row.id}`}
                          data-testid={`plan-select-${row.id}`}
                          checked={selectedPlanIds.includes(row.id)}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => setSelectedPlanIds(togglePlan(selectedPlanIds, row.id))}
                        />
                      </td>
                      <td title={row.id}>
                        <div className="font-mono text-[9.5px]">{row.id.slice(5, 13)}…</div>
                        <div className="max-w-[200px] truncate text-[9px]" style={{ color: "var(--color-text-dim)" }}>
                          {planOriginLabel({
                            batchId: row.batchId,
                            variantId: row.variantId,
                            batchName: batches.find((item) => item.id === row.batchId)?.name ?? null,
                            variantTitle: row.variantId ? variantTitles[row.variantId] ?? null : null,
                          }).line}
                        </div>
                        {chainDeltas.get(row.id) && (
                          <div
                            className="max-w-[200px] truncate text-[9px]"
                            title={`相对上一版：${chainDeltas.get(row.id)}`}
                            style={{ color: "var(--color-text-muted)" }}
                          >
                            {chainDeltas.get(row.id)}
                          </div>
                        )}
                        {(() => {
                          // 计划级检查（连续性、含片尾总时长等）此前只落库不展示，
                          // 提示等于没做。失败压过提示，详情进 title（§26.18）。
                          const note = planCheckNote(row.checks ?? []);
                          if (!note) return null;
                          const issues = planCheckIssues(row.checks ?? []);
                          // 计数进 title：行内只放得下「1 条提示」，但「通过 12 · 提示 1」这种
                          // 比例能说明「这条计划大体上是干净的」（§26.104）。
                          const summary = planCheckSummary(row.checks ?? []);
                          const open = expandedChecks === row.id;
                          return (
                            <div className="max-w-[220px] text-[9px]">
                              <button
                                className="truncate text-left"
                                data-testid={`plan-check-note-${row.id}`}
                                title={`${summary}｜${open ? "收起明细" : "展开明细"}`}
                                onClick={() => setExpandedChecks(open ? null : row.id)}
                                style={{
                                  color:
                                    note.tone === "danger"
                                      ? "var(--color-danger, #dc2626)"
                                      : "var(--color-warning, #d97706)",
                                }}
                              >
                                {note.label}
                              </button>
                              {open &&
                                issues.map((issue) => (
                                  <div
                                    key={issue.id}
                                    className="mt-0.5 leading-snug"
                                    data-testid={`plan-check-detail-${row.id}-${issue.id}`}
                                    style={{
                                      color:
                                        issue.status === "fail"
                                          ? "var(--color-danger, #dc2626)"
                                          : "var(--color-warning, #d97706)",
                                    }}
                                  >
                                    · {issue.message}
                                  </div>
                                ))}
                            </div>
                          );
                        })()}
                        {(() => {
                          // 口径只在真受影响的方案上显形（§26.46）。
                          const policy = policyRowNote(row.checks ?? []);
                          if (!policy) return null;
                          return (
                            <span
                              className="text-[9px]"
                              data-testid={`policy-row-note-${row.id}`}
                              style={{ color: "var(--color-warning, #d97706)" }}
                            >
                              {policy}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="whitespace-nowrap" title={planVersionTitle(row)}>
                        v{row.planVersion}
                        {(() => {
                          const lock = planLockBadge(row.lockedAt);
                          if (!lock) return null;
                          return (
                            <span
                              className="ml-1 text-[10px]"
                              data-testid={`plan-lock-${row.id}`}
                              title={lock.title}
                              style={{ color: "var(--color-mint)" }}
                            >
                              {lock.label}
                            </span>
                          );
                        })()}
                        {row.isHead ? (
                          <span className="ml-1 text-[10px]" style={{ color: "var(--color-mint)" }}>
                            链头
                          </span>
                        ) : (
                          <span className="ml-1 text-[10px]" style={{ color: "var(--color-text-muted)" }}>
                            历史
                          </span>
                        )}
                        {(() => {
                          const note = versionDeliveryNote(deliveryCounts.get(row.id));
                          if (!note) return null;
                          const tone = versionDeliveryTone(deliveryCounts.get(row.id));
                          return (
                            <div
                              className="text-[9px]"
                              data-testid="plan-version-delivery"
                              style={{ color: tone === "warning" ? "var(--color-warning, #d97706)" : "var(--color-text-dim)" }}
                            >
                              {note}
                            </div>
                          );
                        })()}
                      </td>
                      <td>
                        <Chip tone={meta.tone}>{meta.label}</Chip>
                        {(() => {
                          const counts = deliveryCounts.get(row.id);
                          const badge = planDeliveryBadge(counts);
                          const bucket = bucketForCounts(counts);
                          if (!badge) return null;
                          return (
                            <div className="mt-0.5" data-testid="plan-delivery-badge">
                              {bucket ? (
                                <button type="button" onClick={() => setQueueFilter(bucket)} title={"只看这一档：" + PLAN_BUCKET_COPY[bucket]}>
                                  <Chip tone={badge.tone}>{badge.label}</Chip>
                                </button>
                              ) : (
                                <Chip tone={badge.tone}>{badge.label}</Chip>
                              )}
                            </div>
                          );
                        })()}
                        {planNeedsAttention(row) && (
                          <div
                            className="mt-0.5 max-w-[220px] truncate text-[9px]"
                            title={planBlockers(row).map((item) => `${item.id} [${item.level}] ${item.message}`).join("\n") || "这条计划还没有校验记录"}
                            style={{ color: "var(--color-text-dim)" }}
                          >
                            {blockerLine(row) ?? "尚未校验（点「校验」看原因）"}
                          </div>
                        )}
                      </td>
                      <td>{formatDuration(row.expectedDurationMs)}</td>
                      <td className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{formatDateTime(row.createdAt)}</td>
                      <td className="text-right">
                        {(() => {
                          const action = rowDeliveryAction(row, deliveryCounts.get(row.id));
                          if (!action) return null;
                          return (
                            <button
                              className="mui-btn !px-2 !py-0.5 !text-[9.5px] mr-1"
                              disabled={busy !== "" || action.kind === "blocked"}
                              title={action.reason}
                              data-testid="plan-row-deliver"
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedPlanId(row.id);
                                void startFromRow(row.id);
                              }}
                            >
                              {action.label}
                            </button>
                          );
                        })()}
                        {row.status === "validated" && (
                          <button
                            className="mui-btn !px-2 !py-0.5 !text-[9.5px] mr-1"
                            disabled={busy !== ""}
                            title="批准这一版作为基线：内容不再变，后续修改需要另存新版本"
                            data-testid="plan-row-lock"
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedPlanId(row.id);
                              void lockRow(row);
                            }}
                          >
                            {busy === `lock-${row.id}` ? "…" : "锁定"}
                          </button>
                        )}
                        <button
                          className="mui-btn !px-2 !py-0.5 !text-[9.5px] mr-1"
                          disabled={busy !== "" || row.status === "superseded"}
                          title={
                            row.status === "superseded"
                              ? "已被取代：吸附建议只对最新版本有意义"
                              : "按静音区间算出可以吸附的切点；只给建议，不改计划"
                          }
                          data-testid="plan-row-snap"
                          onClick={(event) => {
                            event.stopPropagation();
                            void suggestSnap(row);
                          }}
                        >
                          {busy === `snap-${row.id}` ? "…" : "吸附建议"}
                        </button>
                        <button
                          className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                          disabled={busy !== "" || !row.variantId || row.status === "superseded"}
                          title="丢弃本版的段级改动，回到方案重新派生一版（旧版保留为 superseded）"
                          onClick={(event) => {
                            event.stopPropagation();
                            void regeneratePlan(row);
                          }}
                        >
                          {busy === `regen-${row.id}` ? "…" : "重生成"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {planTotal > plans.length && (
              <div className="mt-1.5 flex justify-center">
                <button
                  className="mui-btn !px-2.5 !py-1 !text-[10px]"
                  disabled={busy !== ""}
                  onClick={() => void loadMorePlans()}
                >
                  显示更多（还有 {planTotal - plans.length} 个）
                </button>
              </div>
            )}
          </div>

          {plan ? (
            <div className="mb-2 rounded-md border px-2.5 py-2" style={{ borderColor: "var(--color-border)" }} data-testid="plan-provenance">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[10px] font-medium">片段来源</div>
                <div className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                  {segmentSummary(segmentRows(plan)) ?? "这个计划还没有片段"}
                  {captionNote(plan) ? (
                    <span data-testid="plan-captions"> · {captionNote(plan)}</span>
                  ) : null}
                </div>
              </div>
              {(() => {
                const table = segmentRows(plan);
                if (table.rows.length === 0) return null;
                return (
                  <div className="mt-1.5 space-y-0.5">
                    {table.rows.map((row) => (
                      <div key={row.index} className="flex items-baseline gap-2 text-[9.5px]">
                        <span className="font-mono w-4 text-right" style={{ color: "var(--color-text-dim)" }}>{row.index + 1}</span>
                        <span className="w-10 shrink-0" style={{ color: "var(--color-text-dim)" }}>{ROLE_LABELS[row.role] ?? row.role}</span>
                        <span className="truncate" title={row.missingSource ? "引用的素材不在 sources 里，可能是旧版计划或被删素材" : row.assetLabel}>
                          {row.assetLabel}
                          {row.missingSource ? "（来源未知）" : ""}
                        </span>
                        <span className="font-mono shrink-0" style={{ color: "var(--color-text-dim)" }}>
                          {formatDuration(row.srcInMs)}–{formatDuration(row.srcOutMs)}
                        </span>
                        <span className="shrink-0" style={{ color: "var(--color-text-dim)" }}>
                          {row.continuity === "continuous" ? "接上段" : "硬切"}
                          {row.audioMode === "mute" ? " · 静音" : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          ) : null}

          {batchFailures.length > 0 ? (
            <div
              className="mb-2 rounded-[5px] px-3 py-2 text-[10.5px] leading-relaxed"
              data-testid="batch-failures"
              style={{ border: "1px solid var(--color-border-strong)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: "var(--color-warning, #f59e0b)" }}>
                  这 {batchFailures.length} 条没起来：点「看这条」跳到对应计划，消息可原样复制
                </span>
                <button
                  type="button"
                  className="mui-chip text-[9.5px]"
                  data-testid="batch-failures-dismiss"
                  onClick={() => setBatchFailures([])}
                >
                  收起
                </button>
              </div>
              <ul className="mt-1 space-y-1">
                {batchFailures.map((item) => (
                  <li key={item.editPlanId} className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[9.5px]">{item.planVersion === null ? "版本未知" : `v${item.planVersion}`}</span>
                    <span className="font-mono text-[9.5px]" style={{ color: "var(--color-danger, #e06c75)" }}>{item.code}</span>
                    <span className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{item.message}</span>
                    <span className="text-[9.5px]">→ {item.action}</span>
                    <span className="text-[9.5px]" data-testid="batch-failure-scope" style={{ color: "var(--color-text-dim)" }}>（{failureScopeText(item)}）</span>
                    <button
                      type="button"
                      className="mui-chip text-[9px]"
                      data-testid="batch-failure-open"
                      onClick={() => {
                        setSelectedPlanId(item.editPlanId);
                        setBatchFailures([]);
                      }}
                    >
                      看这条
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {revisionHandoff && revisionHandoff.planId === selectedPlanId && revisionHandoffText(revisionHandoff) ? (
            <div
              className="mb-2 rounded-[5px] px-3 py-2 text-[10.5px] leading-relaxed"
              data-testid="revision-handoff"
              style={{ border: "1px solid var(--color-border-strong)", color: "var(--color-text-dim)" }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{revisionHandoffText(revisionHandoff)}</span>
                <span className="flex items-center gap-1.5">
                  {revisionCanDeliver(revisionHandoff) ? (
                    <button
                      type="button"
                      className="mui-chip text-[9.5px]"
                      data-testid="deliver-revision"
                      disabled={busy !== ""}
                      onClick={() => void startDeliveryFlow("ensure", false, revisionHandoff.planId)}
                    >
                      用新版交付
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mui-chip text-[9.5px]"
                    data-testid="dismiss-revision"
                    onClick={() => setRevisionHandoff(null)}
                  >
                    知道了
                  </button>
                </span>
              </div>
            </div>
          ) : null}

          {plan ? (
            <div id="plan-segment-editor">
            <EditPlanSegmentEditor
              plan={plan}
              busy={busy !== ""}
              locked={plan.status === "locked"}
              window={(() => {
                const row = batches.find((item) => item.id === plan.batchId);
                if (!row || row.minSec === null || row.maxSec === null) return null;
                return { minMs: Math.round(row.minSec * 1000), maxMs: Math.round(row.maxSec * 1000) };
              })()}
              onSave={(segments) => void saveRevision(segments)}
              focusIndex={failureSegmentIndex(
                aggregate?.jobs.find((item) => item.status === "failed" && item.editPlanId === plan.id) ?? null
              )}
            />
            </div>
          ) : null}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(["mp4", "jianying"] as const).map((target) => {
              const job = aggregate ? aggregate.jobs.find((item) => item.target === target) ?? null : null;
              return (
                <DeliveryJobCard
                  key={target}
                  target={target}
                  job={job ?? null}
                  nowMs={nowMs}
                  busy={busy}
                  onRetry={() => job && void run(`retry-${job.id}`, () => window.muxi.delivery.retry({ jobId: job.id }))}
                  onCancel={() => job && void run(`cancel-${job.id}`, () => window.muxi.delivery.cancel({ jobId: job.id }))}
                  onDiagnose={() => job && void exportDiagnostics(job)}
                  baseline={baselines[target]}
                  selectedPlanSha={plan?.specSha256 ?? null}
                  selectedPlanDurationMs={plan?.expectedDurationMs ?? null}
                  comparison={job ? comparisonNote(queueJobs, job) : null}
                  onTimeline={() => job && void loadTimeline(job)}
                  onRecreate={() => void startDeliveryFlow("recreate")}
                  onFixSegment={() => document.getElementById("plan-segment-editor")?.scrollIntoView({ block: "center", behavior: "smooth" })}
                />
              );
            })}
          </div>

          {ackNeeded && ackNeeded.planId === selectedPlanId && (
            <div
              className="rounded-[5px] px-3 py-2 text-[10.5px] leading-relaxed"
              style={{ border: "1px solid var(--color-border-strong)", color: "var(--color-warning)" }}
            >
              <div className="font-medium">预检有 {ackNeeded.checks.length} 项提醒，仍要开始吗？</div>
              <ul className="mt-1 list-disc pl-4">
                {ackNeeded.checks.map((check) => (
                  <li key={check.id}>{check.message}</li>
                ))}
              </ul>
              <div className="mt-1.5 flex gap-1.5">
                <button className="mui-btn !px-2 !py-0.5 !text-[10px]" onClick={() => void startDeliveryFlow(ackNeeded.mode, true)}>
                  仍要开始
                </button>
                <button className="mui-btn !px-2 !py-0.5 !text-[10px]" onClick={() => setAckNeeded(null)}>
                  先处理
                </button>
              </div>
            </div>
          )}

          {plan?.status === "draft" && (
            <InlineNote tone="warning" icon={ShieldAlert}>
              该计划还是草稿（只过了语义校验）。先点「校验」做素材存在性、哈希与预算检查，通过后「开始交付」才会亮起。
            </InlineNote>
          )}
          {plan?.status === "validated" && !aggregate?.mp4 && (
            <InlineNote tone="neutral" icon={ShieldAlert}>
              该计划已通过语义校验；点击「开始交付」会先做素材存在性与预算检查，失败原因会落到对应任务的错误码里。
            </InlineNote>
          )}
        </div>
      )}
    </Panel>
  );
}

