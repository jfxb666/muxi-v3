import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2, ClipboardList, Film, FolderOpen, Loader2, Play, RefreshCcw, RotateCcw, Scissors,
  ShieldAlert, ShieldCheck, Square, XCircle,
} from "lucide-react";
import { Chip, EmptyState, formatDateTime, InlineNote, Panel, PanelHead, ProgressBar } from "./ui";
import { canRetry, deliveryErrorCopy, deliveryStageCopy } from "../lib/delivery-copy";
import { deliveryEvidence } from "../lib/delivery-evidence";
import { buildCheckReport, copyText, failedCheckLines } from "../lib/delivery-report";
import { troubleshootingFor } from "../lib/delivery-troubleshooting";
import { diffDurationText, diffEmptyNotice, diffRowLabel, diffRows, diffStructuralNotes } from "../lib/plan-diff-view";
import { compareDirectionNote, compareOptions, compareValidation, defaultBaselineId } from "../lib/plan-chain-compare";
import { PREFLIGHT_STATUS_LABEL, preflightAgeLabel, preflightBlocksStart, preflightCounts, preflightExpandLabel, preflightProblems, preflightStaleNote, preflightVerdict, type PreflightStatus } from "../lib/preflight-view";
import { describeRetryOutcome, queueLine, queueSummary, retryableFailedJobs } from "../lib/delivery-queue";
import { onboardingComplete, onboardingSteps } from "../lib/delivery-onboarding";
import { PLAN_FILTERS, filterPlans, hiddenSelectionNotice, planFilterCounts, type PlanFilterId } from "../lib/plan-filter";
import { isActivationKey, isRowMoveKey, nextRowIndex } from "../lib/plan-keyboard";
import { elapsedSince, estimateRemainingMs, formatDuration as formatElapsed } from "../lib/delivery-timing";
import { EditPlanSegmentEditor, type DraftSegment } from "./EditPlanSegmentEditor";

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
  EditPlanDiffDto,
  EditPlanListDto as EditPlanPage,
  PlanChainEntryDto,
  PreflightResultDto,
  EditPlanViewDto as EditPlanRow,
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

/** 把差异折算成一行中文：只看用户关心的加减、改动、重排与时长。 */
function describeDiff(diff: EditPlanDiffDto): string {
  const parts: string[] = [];
  if (diff.segments.added.length > 0) parts.push(`+${diff.segments.added.length} 段`);
  if (diff.segments.removed.length > 0) parts.push(`−${diff.segments.removed.length} 段`);
  if (diff.segments.changed.length > 0) parts.push(`改 ${diff.segments.changed.length} 段`);
  if (diff.segments.reordered) parts.push("顺序变了");
  if (parts.length === 0) parts.push(diff.identicalContent ? "与上一版完全一致" : `内容未变段表`);
  const seconds = (diff.duration.deltaMs / 1000).toFixed(1);
  const delta = diff.duration.deltaMs === 0 ? "时长不变" : `时长 ${diff.duration.deltaMs > 0 ? "+" : "−"}${Math.abs(Number(seconds))}s`;
  return `v${diff.left.planVersion} → v${diff.right.planVersion}：${parts.join(" / ")}；${delta}`;
}

const PLAN_STATUS: Record<string, { label: string; tone: "neutral" | "primary" | "mint" | "warning" | "danger" }> = {
  draft: { label: "草稿", tone: "neutral" },
  validated: { label: "已校验", tone: "primary" },
  rejected: { label: "校验失败", tone: "danger" },
  locked: { label: "已锁定", tone: "mint" },
  superseded: { label: "已被取代", tone: "neutral" },
};

const JOB_STATUS: Record<string, { label: string; tone: "neutral" | "primary" | "mint" | "warning" | "danger" }> = {
  queued: { label: "排队中", tone: "warning" },
  running: { label: "执行中", tone: "primary" },
  verifying: { label: "校验中", tone: "primary" },
  succeeded: { label: "已完成", tone: "mint" },
  failed: { label: "失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
};

const TARGET_LABEL: Record<string, string> = { mp4: "MP4 成片", jianying: "剪映草稿" };
const PLAN_PAGE_SIZE = 30;
const ACTIVE = new Set(["queued", "running", "verifying"]);

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function DualDeliveryPanel({ projectId }: { projectId: string }) {
  // 注意：hooks 必须在任何 return 之前——空 projectId 的守卫放在调用点（ExportPage）。
  const [plans, setPlans] = useState<EditPlanRow[]>([]);
  const [planFilter, setPlanFilter] = useState<PlanFilterId>("all");
  const [planTotal, setPlanTotal] = useState(0);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [aggregate, setAggregate] = useState<AggregateRow | null>(null);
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
  // 预检提醒需要用户二次确认：这里存待确认的那一组 checks，避免“点一次就偷偷放行”。
  const [ackNeeded, setAckNeeded] = useState<{ planId: string; mode: "ensure" | "recreate"; checks: Array<{ id: string; message: string }> } | null>(null);
  const [busy, setBusy] = useState<string>("");
  const [loading, setLoading] = useState(true);
  // 项目级交付队列：面板只显示「选中的那个计划」的两条任务，
  // 20 个变体里到底哪一条挂了，此前在界面上看不出来。
  const [queueJobs, setQueueJobs] = useState<DeliveryJobRow[]>([]);
  // 从「整组策划」结果生成 CEP：此前界面完全没有入口，面板永远是空列表。
  const [batches, setBatches] = useState<Array<{ id: string; name: string }>>([]);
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
    setPlanTotal(result.data.total);
    if (!selectedRef.current && result.data.plans.length > 0) setSelectedPlanId(result.data.plans[0].id);
  }, [call, projectId]);

  const loadDelivery = useCallback(async (planId: string) => {
    if (!planId) {
      setAggregate(null);
      return;
    }
    const result = await call<AggregateRow>(() => window.muxi.delivery.aggregate({ editPlanId: planId }));
    if (planId !== selectedRef.current) return;
    if (!result.ok) {
      setError(result.message || result.error || "读取交付状态失败");
      return;
    }
    setAggregate(result.data);
  }, [call]);

  const loadQueue = useCallback(async () => {
    const result = (await window.muxi.delivery.list({ projectId, limit: 40 })) as IpcResult<DeliveryJobRow[]>;
    // 队列是辅助视图：读失败不该把面板顶成错误态，用户仍可在计划卡片上操作。
    if (!result.ok) return;
    setQueueJobs(result.data);
  }, [projectId]);

  useEffect(() => {
    void loadPlans();
    void loadQueue();
  }, [loadPlans, loadQueue]);

  // 只在队列里真有事在跑时才轮询；全部终态就停，避免空转。
  const anyQueueActive = queueJobs.some((job) => ACTIVE.has(job.status));
  // 批量重试的候选：只含后端判定可重试且次数未用尽的失败件。
  const retryableCount = retryableFailedJobs(queueJobs).length;
  useEffect(() => {
    if (!anyQueueActive) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadQueue();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [anyQueueActive, loadQueue]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = (await window.muxi.batches.list({ projectId })) as IpcResult<Array<{ id: string; name: string }>>;
      if (cancelled || !result.ok) return;
      setBatches(result.data.map((row) => ({ id: row.id, name: row.name })));
      // 先恢复上次的选择，再考虑默认第一个：记忆优先于列表顺序。
      let stored: { batchId: string; variantId: string } | null = null;
      try {
        const text = window.localStorage.getItem(memoryKey);
        if (text) {
          const parsed = JSON.parse(text) as { batchId?: string; variantId?: string };
          if (parsed && typeof parsed.batchId === "string" && typeof parsed.variantId === "string") {
            stored = { batchId: parsed.batchId, variantId: parsed.variantId };
          }
        }
      } catch {
        // 记忆损坏就当没有，不影响功能。
      }
      setMemory(stored);
      setGenBatch((current) => current || stored?.batchId || result.data[0]?.id || "");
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
      const preferred = memory?.batchId === genBatch ? memory.variantId : "";
      setGenVariant((current) => current || preferred || result.data[0]?.id || "");
    })();
    return () => {
      cancelled = true;
    };
  }, [genBatch, memory]);

  // 简单子串过滤就够：这个入口的目的是“找到那个批次”，不是全文检索。
  function matchesQuery(text: string, query: string): boolean {
    if (!query.trim()) return true;
    return text.toLowerCase().includes(query.trim().toLowerCase());
  }
  async function createFromVariant() {
    if (!genVariant) return;
    setBusy("generate");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.editPlans.createFromVariant({
        variantId: genVariant,
        createdBy: "renderer",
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

  async function startDeliveryFlow(mode: "ensure" | "recreate", acknowledge = false) {
    const planId = selectedPlanId;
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
      await loadDelivery(planId);
      await loadPlans();
    } finally {
      setBusy("");
    }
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
      setNotice(
        result.data.status === "validated"
          ? `已保存 v${result.data.planVersion}，可以点「开始交付」。`
          : `已保存 v${result.data.planVersion}，但校验未通过（${result.data.status}）：先看校验原因再交付。`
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

  async function retryAllFailed() {
    setBusy("retryAll");
    setError(null);
    setNotice(null);
    try {
      const result = (await window.muxi.delivery.retryFailed({ projectId })) as IpcResult<{
        retried: string[];
        skipped: Array<{ jobId: string; reason: "attempts_exhausted" | "not_retryable" }>;
      }>;
      if (!result.ok) {
        setError(result.message || result.error || "批量重试失败");
        return;
      }
      setNotice(describeRetryOutcome(result.data));
      await Promise.all([loadQueue(), selectedPlanId ? loadDelivery(selectedPlanId) : Promise.resolve()]);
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
  const [diff, setDiff] = useState<EditPlanDiffDto | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [showDiffRows, setShowDiffRows] = useState(false);
  const rows = diff ? diffRows(diff) : [];
  const emptyNotice = diff ? diffEmptyNotice(diff) : null;
  const notes = diff ? diffStructuralNotes(diff) : [];
  useEffect(() => {
    // 切换计划后旧的差异不再对应当前版本，清掉避免误读。
    setDiff(null);
  }, [selectedPlanId]);
  const [preflight, setPreflight] = useState<PreflightResultDto | null>(null);
  const [showAllChecks, setShowAllChecks] = useState(false);
  useEffect(() => {
    // 计划换了，上一次的预检结论就不再成立。
    setPreflight(null);
    setShowAllChecks(false);
  }, [selectedPlanId]);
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
      if (result.data.ready) setNotice("预检通过：素材、输出目录、草稿库与 CLI 都就绪");
    } finally {
      setBusy("");
    }
  }, [selectedPlanId]);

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
  const visiblePlans = filterPlans(plans, planFilter);
  const filterCounts = planFilterCounts(plans);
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
      <PanelHead
        title="双交付（CEP）"
        icon={ClipboardList}
        meta={plans.length > 0 ? (planTotal > plans.length ? `${plans.length}/${planTotal} 个计划` : `${plans.length} 个计划`) : "尚未生成编辑计划"}
        actions={(
          <>
            {aggregate && <Chip tone={anyActive ? "warning" : aggregate.overall === "succeeded" ? "mint" : aggregate.overall === "partial" ? "warning" : "neutral"}>
              {aggregate.overall === "not_started" ? "未开始" : aggregate.overall === "partial" ? "部分成功" : aggregate.overall}
            </Chip>}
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
              {busy === "start" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} 开始交付
            </button>
            {baselineId && (
              <button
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

      {preflight && (
        <div className="px-3 pt-2" data-testid="preflight-panel">
          {(() => {
            const counts = preflightCounts(preflight.checks);
            const problems = preflightProblems(preflight.checks);
            const shown = showAllChecks ? preflight.checks : problems;
            const expandLabel = preflightExpandLabel(counts, showAllChecks);
            return (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px]" style={{ color: preflightBlocksStart(counts) ? "var(--color-danger)" : "var(--color-text)" }}>
                    {preflightVerdict(preflight.checks, preflight.ready)}
                  </span>
                  <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
                    {preflightAgeLabel(preflight.checkedAt, nowMs)}
                  </span>
                  {preflightStaleNote(preflight.checkedAt, nowMs) && (
                    <span className="text-[9px]" style={{ color: "var(--color-warning)" }}>
                      {preflightStaleNote(preflight.checkedAt, nowMs)}
                    </span>
                  )}
                  {expandLabel && (
                    <button
                      className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
                      aria-expanded={showAllChecks}
                      onClick={() => setShowAllChecks((value) => !value)}
                    >
                      {expandLabel}
                    </button>
                  )}
                </div>
                {shown.length > 0 && (
                  <div className="mt-1 space-y-0.5">
                    {shown.map((check) => {
                      const status = check.status as PreflightStatus;
                      return (
                        <div key={check.id} className="flex items-start gap-1.5 text-[10px] leading-snug">
                          <span
                            className="mt-[2px] inline-block w-1.5 h-1.5 rounded-full shrink-0"
                            style={{
                              background: status === "pass" ? "var(--color-mint)" : status === "warn" ? "var(--color-warning)" : "var(--color-danger)",
                            }}
                          />
                          <span className="shrink-0" style={{ color: "var(--color-text-dim)" }}>
                            {check.label}
                          </span>
                          <span style={{ color: status === "fail" ? "var(--color-danger)" : "var(--color-text)" }}>
                            {check.message}
                          </span>
                          {status !== "pass" && (
                            <span className="ml-auto shrink-0 text-[8.5px]" style={{ color: status === "fail" ? "var(--color-danger)" : "var(--color-warning)" }}>
                              {PREFLIGHT_STATUS_LABEL[status]}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {diff && (
        <div className="px-3 pt-2" data-testid="plan-diff">
          <div className="flex flex-wrap items-center gap-2 text-[10px]">
            <span style={{ color: "var(--color-text)" }}>{describeDiff(diff)}</span>
            <span style={{ color: "var(--color-text-dim)" }}>{diffDurationText(diff)}</span>
            {diff.styleChanged && <Chip tone="warning">画布/样式不同</Chip>}
            {diff.deliveryChanged && <Chip tone="warning">交付参数不同</Chip>}
            {rows.length > 0 && (
              <button
                className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
                aria-expanded={showDiffRows}
                onClick={() => setShowDiffRows((value) => !value)}
              >
                {showDiffRows ? "收起逐段差异" : "逐段差异（" + rows.length + "）"}
              </button>
            )}
          </div>
          {emptyNotice && (
            <div className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }}>{emptyNotice}</div>
          )}
          {notes.length > 0 && (
            <div className="mt-1 text-[9px]" style={{ color: "var(--color-text-dim)" }}>{notes.join(" · ")}</div>
          )}
          {showDiffRows && rows.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {rows.map((row) => (
                <li key={row.kind + row.index + row.text} className="text-[9px]" style={{ color: "var(--color-text-muted)" }}>
                  <span className="font-mono mr-1" style={{ color: row.kind === "added" ? "var(--color-mint)" : row.kind === "removed" ? "var(--color-danger)" : "var(--color-warning)" }}>
                    #{row.index + 1} {diffRowLabel(row.kind)}
                  </span>
                  {row.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error && (
        <div className="px-3 pt-2 text-[10.5px]" style={{ color: "var(--color-error)" }}>{error}</div>
      )}
      {notice && (
        <div className="px-3 pt-2 text-[10.5px]" style={{ color: "var(--color-mint)" }}>{notice}</div>
      )}

      {queueJobs.length > 0 && (
        <div className="px-3 pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>项目交付队列</span>
            {retryableCount > 0 && (
              <button
                className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
                disabled={busy !== ""}
                title="只重排后端判定可重试、且次数未用尽的失败件；其余会被跳过并说明原因"
                onClick={() => void retryAllFailed()}
              >
                {busy === "retryAll" ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />} 重试可重试的失败件（{retryableCount}）
              </button>
            )}
            <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
              {(() => {
                const stats = queueSummary(queueJobs);
                return [
                  "进行中 " + stats.active,
                  "失败 " + stats.failed,
                  "成功 " + stats.succeeded,
                  "共 " + stats.total,
                ].join(" · ");
              })()}
            </span>
          </div>
          <div className="mt-1 max-h-44 overflow-auto rounded" style={{ border: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
            {queueJobs.map((job) => {
              const line = queueLine(job);
              const active = line.planId === selectedPlanId;
              return (
                <button
                  key={line.jobId}
                  type="button"
                  className="block w-full text-left px-2 py-1 border-b last:border-b-0"
                  style={{
                    borderColor: "var(--color-border, rgba(255,255,255,0.06))",
                    background: active ? "var(--color-surface-2, rgba(255,255,255,0.04))" : undefined,
                  }}
                  title={line.detail}
                  onClick={() => setSelectedPlanId(line.planId)}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono text-[9px]" style={{ color: "var(--color-text-dim)" }}>…{line.planShort}</span>
                    <Chip tone={line.tone}>{line.target === "mp4" ? "MP4" : "剪映"}</Chip>
                    <span className="text-[9.5px] truncate" style={{ color: "var(--color-text-muted)" }}>{line.headline}</span>
                  </span>
                  <span className="block text-[9px] truncate" style={{ color: "var(--color-text-dim)" }}>{line.detail}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="px-3 pt-2 flex flex-wrap items-center gap-2 text-[10.5px]">
        <span style={{ color: "var(--color-text-dim)" }}>开一条新线（从方案生成）</span>
        <select
          className="mui-input !py-1 !text-[10px]"
          value={genBatch}
          onChange={(event) => {
            setGenBatch(event.target.value);
            setGenVariant("");
            try {
              window.localStorage.setItem(memoryKey, JSON.stringify({ batchId: event.target.value, variantId: "" }));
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
              window.localStorage.setItem(memoryKey, JSON.stringify({ batchId: genBatch, variantId: event.target.value }));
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
            {hiddenNotice && (
              <span className="ml-1 text-[9px]" style={{ color: "var(--color-amber)" }}>
                {hiddenNotice}
              </span>
            )}
          </div>
          <div className="mui-table-wrap !border-0">
            <table>
              <thead>
                <tr>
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
                    <td colSpan={6} className="text-center text-[10px]" style={{ color: "var(--color-text-dim)" }}>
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
                      <td className="font-mono text-[9.5px]" title={row.id}>{row.id.slice(5, 13)}…</td>
                      <td>v{row.planVersion}</td>
                      <td><Chip tone={meta.tone}>{meta.label}</Chip></td>
                      <td>{formatDuration(row.expectedDurationMs)}</td>
                      <td className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{formatDateTime(row.createdAt)}</td>
                      <td className="text-right">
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
            <EditPlanSegmentEditor
              plan={plan}
              busy={busy !== ""}
              locked={plan.status === "locked"}
              onSave={(segments) => void saveRevision(segments)}
            />
          ) : null}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(["mp4", "jianying"] as const).map((target) => {
              const job = aggregate ? aggregate.jobs.find((item) => item.target === target) ?? null : null;
              return (
                <JobCard
                  key={target}
                  target={target}
                  job={job ?? null}
                  nowMs={nowMs}
                  busy={busy}
                  onRetry={() => job && void run(`retry-${job.id}`, () => window.muxi.delivery.retry({ jobId: job.id }))}
                  onCancel={() => job && void run(`cancel-${job.id}`, () => window.muxi.delivery.cancel({ jobId: job.id }))}
                  onDiagnose={() => job && void exportDiagnostics(job)}
                  onRecreate={() => void startDeliveryFlow("recreate")}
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

function JobCard({
  target,
  job,
  nowMs,
  busy,
  onRetry,
  onCancel,
  onRecreate,
  onDiagnose,
}: {
  target: "mp4" | "jianying";
  job: DeliveryJobRow | null;
  nowMs: number;
  busy: string;
  onRetry: () => void;
  onCancel: () => void;
  onRecreate: () => void;
  onDiagnose: () => void;
}) {
  const meta = job ? JOB_STATUS[job.status] ?? { label: job.status, tone: "neutral" as const } : null;
  const running = job ? ACTIVE.has(job.status) : false;
  const percent = job?.progress?.percent ?? null;
  const elapsed = job ? elapsedSince(job.startedAt, nowMs) : null;
  const remaining = job && job.status === "running" ? estimateRemainingMs({ elapsedMs: elapsed, percent }) : null;
  const failedChecks = (job?.checks ?? []).filter((check) => check.status === "fail");
  // 失败项默认只摊前两条；更多的与证据收进展开区，避免卡片被一条长错误撑开。
  const failureLines = failedCheckLines(job?.checks ?? []);
  const [showFailures, setShowFailures] = useState(false);
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const [showSteps, setShowSteps] = useState(false);
  // 一句话说「发生了什么」在卡片上，具体动作收进排查清单——两者不该抢同一行。
  const guide = job?.status === "failed" ? troubleshootingFor(job.error?.code) : null;
  // 只有终态才谈证据：排队中的任务没有 checks，显示「未校验」会吓人。
  const evidence = job && ["succeeded", "failed", "cancelled"].includes(job.status) ? deliveryEvidence(job.checks, target) : [];
  const Icon = target === "mp4" ? Film : Scissors;

  return (
    <div className="rounded-lg p-2.5" style={{ border: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
      <div className="flex items-center gap-2">
        <Icon size={12} style={{ color: "var(--color-text-muted)" }} />
        <span className="text-[10.5px]" style={{ color: "var(--color-text)" }}>{TARGET_LABEL[target]}</span>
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
          <div className="mt-1.5 text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
            {job.status === "succeeded"
              ? `已完成${job.finishedAt ? ` · ${formatDateTime(job.finishedAt)}` : ""}${job.timings ? ` · 用时 ${formatElapsed(job.timings.portMs + job.timings.qaMs)}` : ""}`
              : job.status === "failed"
              ? `${deliveryErrorCopy(job.error?.code).title}${job.error?.message ? `：${job.error.message}` : ""}`
              : job.status === "cancelled"
              ? "已取消"
              : job.progress
              ? `${deliveryStageCopy(job.progress.stage)}${percent != null ? ` · ${percent}%` : ""}${elapsed != null ? ` · 已用 ${formatElapsed(elapsed)}` : ""}${remaining != null ? ` · 约剩 ${formatElapsed(remaining)}` : ""}`
              : elapsed != null
              ? `等待执行 · 已用 ${formatElapsed(elapsed)}`
              : "等待执行"}
          </div>
          {evidence.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {evidence.map((item) => (
                <span key={item.id} title={item.detail || item.label}>
                  <Chip tone={item.tone}>{item.label}</Chip>
                </span>
              ))}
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
            {(job.status === "succeeded" || job.status === "cancelled") && (
              <button className="mui-btn !px-2 !py-1 !text-[9.5px]" disabled={busy !== ""} onClick={onRecreate} title="同一计划重新生成该目标（覆盖同名草稿会先隔离旧目录）">
                <RefreshCcw size={10} /> 重新生成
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
