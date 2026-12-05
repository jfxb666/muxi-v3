import { useEffect, useState, useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Boxes, Plus, Play, RefreshCw, AlertTriangle, Wallet } from "lucide-react";
import { PageHeader, ErrorBanner, NoticeBanner } from "../components/ui";
import { WorkflowModeDetail } from "../components/WorkflowModeDetail";
import { exportRoute } from "../lib/delivery-deep-link";

interface BudgetStatus {
  scope: "project_ai_spend";
  batchId: string;
  budgetUsd: number | null;
  spentUsd: number | null;
  spentIsLowerBound: boolean;
  remainingUsd: number | null;
  pricedRuns: number;
  unpricedRuns: number;
  completedRuns: number;
  allowed: boolean;
  verified: boolean;
  severity: "unset" | "ok" | "at_limit" | "over" | "unknown";
  reason: string;
  note: string;
}

interface Batch {
  id: string; name: string; target_count: number; min_count: number; max_count: number;
  duration_min_sec: number; duration_max_sec: number; duration_tolerance_sec: number; status: string;
  estimated_capacity_min: number | null; estimated_capacity_max: number | null; estimated_reason: string | null;
  platform: string; aspect_ratio: string; api_budget_usd: number | null; budget?: BudgetStatus;
  max_hook_reuse?: number; max_ending_reuse?: number;
}

interface Variant {
  id: string; plan_run_id: string | null; planner_type: string | null; plan_run_created_at: string | null;
  strategy_type: string; title: string; hook: string; status: string;
  plan_status: string; segment_count: number; total_duration_ms: number;
}

interface PlanReuse {
  batchId: string;
  hook: Record<string, number>; ending: Record<string, number>;
  hookLabels: Record<string, string>; endingLabels: Record<string, string>;
  hookLimit: number; endingLimit: number;
}

interface LibraryItem { id: string; name: string; asset_kind?: string; content_text?: string; version: number; }

interface SimilarityPair {
  aId: string; bId: string; score: number; reasons: string[];
}

interface QualityReport {
  variantCount: number;
  averages: { hookEvidence: number; endingSuspense: number; maxSimilarity: number; densityPerMinute: number };
  threshold: string;
  gate: {
    threshold: string;
    passed: boolean;
    failures: Array<{ metric: string; message: string; actual: number; required: number }>;
    skipped: Array<{ metric: string; reason: string }>;
  };
  /** 策划落地时的快照；空对象表示这一批还没跑过带门槛的策划。 */
  stored: { passed?: boolean; threshold?: string; generatedAt?: string; nextStep?: string | null };
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function formatUsd(value: number | null, decimals = 4): string {
  return value === null ? "未知" : `$${value.toFixed(decimals)}`;
}

function budgetLabel(status?: BudgetStatus): string {
  switch (status?.severity) {
    case "ok": return "预算内";
    case "over": return "超预算";
    case "at_limit": return "达到上限";
    case "unknown": return "无法核对";
    default: return "未设预算";
  }
}

function budgetColor(status?: BudgetStatus): string {
  if (status?.severity === "over" || status?.severity === "at_limit") return "var(--color-error)";
  if (status?.severity === "unknown") return "var(--color-warning)";
  if (status?.severity === "ok") return "var(--color-mint)";
  return "var(--color-text-muted)";
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * 质量卡片：把"这批方案到底好不好"摊开成四个可核对数字 + 门槛结论。
 * 明确区分"现在重算"与"策划当时"——素材变了以后两者会不一致，界面必须说出来。
 */
function QualityCard({ batchId, report }: { batchId: string; report: QualityReport }) {
  const { gate, averages, stored } = report;
  const passed = gate.passed;
  const color = passed ? "var(--color-mint)" : "var(--color-error)";
  const changedSincePlan = typeof stored.passed === "boolean" && stored.passed !== passed;
  return (
    <div className="mb-2 px-3 py-2 rounded text-[11px]"
      data-testid={`batch-quality-${batchId}`}
      style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span style={{ color: "var(--color-text-muted)" }}>质量门槛</span>
        <span className="font-medium">{gate.threshold}</span>
        <span className="px-1.5 py-0.5 rounded text-[10px]"
          data-testid={`batch-quality-badge-${batchId}`}
          style={{ color, border: `1px solid ${color}` }}>
          {report.variantCount === 0 ? "暂无可评估方案" : passed ? "已达标" : "未达标"}
        </span>
        <span style={{ color: "var(--color-text-muted)" }}>
          开场证据 {percent(averages.hookEvidence)} · 悬念结尾 {percent(averages.endingSuspense)} · 同批相似度 {averages.maxSimilarity.toFixed(2)} · 密度 {averages.densityPerMinute.toFixed(1)}/分
        </span>
      </div>
      {gate.failures.map((failure) => (
        <div key={failure.metric} className="mt-1 flex items-start gap-1" style={{ color: "var(--color-error)" }}>
          <AlertTriangle size={11} className="mt-0.5 flex-shrink-0" />
          <span>{failure.message}</span>
        </div>
      ))}
      {gate.skipped.map((item) => (
        <div key={item.metric} className="mt-1" style={{ color: "var(--color-text-dim)" }}>未评估：{item.reason}</div>
      ))}
      {stored.nextStep && <div className="mt-1" style={{ color: "var(--color-warning)" }}>下一步：{stored.nextStep}</div>}
      {changedSincePlan && (
        <div className="mt-1" style={{ color: "var(--color-warning)" }}>
          策划当时{stored.passed ? "达标" : "未达标"}，按现在的数据{passed ? "已达标" : "未达标"}（素材或剧情线已变动）
        </div>
      )}
    </div>
  );
}

export function BatchesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedBatch, setExpandedBatch] = useState<string | null>(null);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [similarities, setSimilarities] = useState<SimilarityPair[]>([]);
  const [planReuse, setPlanReuse] = useState<PlanReuse | null>(null);
  const [qualityReports, setQualityReports] = useState<Record<string, QualityReport>>({});
  const [templateLibrary, setTemplateLibrary] = useState<LibraryItem[]>([]);
  const [outroLibrary, setOutroLibrary] = useState<LibraryItem[]>([]);
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<string[]>([]);
  const [selectedOutroIds, setSelectedOutroIds] = useState<string[]>([]);
  const [packagingStrategy, setPackagingStrategy] = useState<"balanced_rotation" | "random" | "content_match" | "brand_consistency" | "grouped_batch">("balanced_rotation");
  const [packagingAssignments, setPackagingAssignments] = useState<{ templates: Array<{ variant_title: string; snapshot_json: string }>; outros: Array<{ variant_title: string; snapshot_json: string }> } | null>(null);
  const [estimate, setEstimate] = useState<{ minCapacity: number; maxCapacity: number; usableCount: number; assumptions: string[] } | null>(null);
  const [editingBudget, setEditingBudget] = useState<string | null>(null);
  const [budgetDraft, setBudgetDraft] = useState("");
  // 高级输出设置（分辨率/帧率/质量）由工作模式控制默认展开状态。

  const [form, setForm] = useState({
    name: "", targetCount: 10, minCount: 1, maxCount: 20,
    durationMinSec: 30, durationMaxSec: 60, durationToleranceSec: 30, qualityThreshold: "medium", dedupeThreshold: 0.65, strategy: "auto",
    maxHookReuse: 3, maxEndingReuse: 3,
    platform: "generic", aspectRatio: "9:16", resolution: "1080p", fps: 30, crf: 23, apiBudgetUsd: "",
  });

  const load = useCallback(async () => {
    if (!projectId) return;
    const [res, templateResult, outroResult] = await Promise.all([
      window.muxi.batches.list({ projectId }) as Promise<IpcResult>,
      window.muxi.templates.list({ projectId }) as Promise<IpcResult>,
      window.muxi.outros.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (res.ok) setBatches((res.data as Batch[]) || []);
    else setError(res.error || "加载失败");
    if (templateResult.ok) setTemplateLibrary((templateResult.data as LibraryItem[]) || []);
    if (outroResult.ok) setOutroLibrary((outroResult.data as LibraryItem[]) || []);
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    setSelectedTemplateIds([]);
    setSelectedOutroIds([]);
    setPackagingAssignments(null);
  }, [projectId]);

  const handleEstimate = async () => {
    setError(null);
    const res = (await window.muxi.batches.estimate({ projectId: projectId!, durationMinSec: form.durationMinSec, durationMaxSec: form.durationMaxSec })) as IpcResult;
    if (res.ok) setEstimate(res.data as { minCapacity: number; maxCapacity: number; usableCount: number; assumptions: string[] });
    else setError(res.error || "估算失败");
  };

  const handleCreate = async () => {
    setError(null);
    const { resolution, apiBudgetUsd, ...rest } = form;
    const presets: Record<string, Record<string, [number, number]>> = {
      "9:16": { "720p": [720, 1280], "1080p": [1080, 1920] },
      "16:9": { "720p": [1280, 720], "1080p": [1920, 1080] },
      "1:1": { "720p": [720, 720], "1080p": [1080, 1080] },
      "4:5": { "720p": [720, 900], "1080p": [1080, 1350] },
    };
    const size = presets[form.aspectRatio]?.[resolution];
    const renderPreset = size
      ? { width: size[0], height: size[1], fps: form.fps, crf: form.crf, preset: "veryfast" }
      : undefined;
    const budgetValue = apiBudgetUsd.trim() === "" ? null : Number(apiBudgetUsd);
    const res = (await window.muxi.batches.create({
      projectId: projectId!, ...rest, apiBudgetUsd: budgetValue, renderPreset,
    })) as IpcResult;
    if (res.ok) {
      setShowCreate(false);
      setEstimate(null);
      setForm({ ...form, name: "", apiBudgetUsd: "" });
      load();
    } else setError(res.error || "创建失败");
  };

  const handleUpdateBudget = async (batchId: string) => {
    setError(null);
    const value = budgetDraft.trim() === "" ? null : Number(budgetDraft);
    const res = (await window.muxi.batches.updateBudget({ batchId, apiBudgetUsd: value })) as IpcResult;
    if (res.ok) {
      setEditingBudget(null);
      setBudgetDraft("");
      load();
    } else {
      setError(res.error || "预算更新失败");
    }
  };

  const handleGenerate = async (batchId: string) => {
    setError(null); setNotice(null);
    const res = (await window.muxi.batches.generatePlan({ batchId })) as IpcResult;
    const data = res.data as { ok: boolean; errorSummary?: string; variantCount?: number; dedupeMerged?: number; excludedNoEvidence?: number; quality?: { passed: boolean; summary: string } } | undefined;
    if (res.ok && data?.ok) {
      setNotice(`生成 ${data.variantCount ?? 0} 条差异方案；因相似度或时长跳过 ${data.dedupeMerged ?? 0} 条；排除无证据候选 ${data.excludedNoEvidence ?? 0} 条。${data.quality ? ` ${data.quality.summary}` : ""}`);
      load();
      loadVariants(batchId);
    } else {
      setError(data?.errorSummary || res.error || "生成失败");
    }
  };

  const handleGenerateStoryPlan = async (batchId: string) => {
    setError(null); setNotice(null);
    const res = (await window.muxi.batches.generateStoryPlan({ batchId })) as IpcResult;
    const data = res.data as {
      ok: boolean; errorSummary?: string; warning?: string; variantCount?: number; requestedCount?: number;
      hookReuse?: Record<string, number>; endingReuse?: Record<string, number>;
      hookReuseLabels?: Record<string, string>; endingReuseLabels?: Record<string, string>;
      hookLimit?: number; endingLimit?: number;
      quality?: { passed: boolean; summary: string };
    } | undefined;
    if (res.ok && data?.ok) {
      setPlanReuse({
        batchId,
        hook: data.hookReuse ?? {}, ending: data.endingReuse ?? {},
        hookLabels: data.hookReuseLabels ?? {}, endingLabels: data.endingReuseLabels ?? {},
        hookLimit: data.hookLimit ?? 3, endingLimit: data.endingLimit ?? 3,
      });
      setNotice(`剧情线策划生成 ${data.variantCount ?? 0}/${data.requestedCount ?? 0} 条。${data.warning ? ` ${data.warning}` : ""}${data.quality ? ` ${data.quality.summary}` : ""}`);
      load();
      loadVariants(batchId);
    } else {
      setPlanReuse(null);
      setError(data?.errorSummary || res.error || "剧情线策划失败");
    }
  };

  // 质量基线用当前数据重算，因此每次展开批次都重新取一次，才能反映"改了素材之后"的真实状态。
  const loadQuality = async (batchId: string) => {
    const res = (await window.muxi.quality.baseline({ batchId })) as IpcResult;
    if (!res.ok) return;
    const data = res.data as QualityReport | undefined;
    if (!data) return;
    setQualityReports((prev) => ({ ...prev, [batchId]: data }));
  };

  const loadVariants = async (batchId: string) => {
    const [res, simRes, packagingRes] = await Promise.all([
      window.muxi.batches.variants({ batchId }) as Promise<IpcResult>,
      window.muxi.batches.similarities({ batchId }) as Promise<IpcResult>,
      window.muxi.batches.packagingAssignments({ batchId, projectId: projectId! }) as Promise<IpcResult>,
    ]);
    if (res.ok) { setVariants((res.data as Variant[]) || []); setExpandedBatch(batchId); }
    if (simRes.ok) setSimilarities((simRes.data as SimilarityPair[]) || []);
    if (packagingRes.ok) setPackagingAssignments(packagingRes.data as typeof packagingAssignments);
    void loadQuality(batchId);
  };

  const handleAssignTemplates = async (batchId: string) => {
    if (selectedTemplateIds.length === 0) { setError("请先选择至少一个模板"); return; }
    const res = (await window.muxi.batches.assignTemplates({ batchId, templateIds: selectedTemplateIds, strategy: packagingStrategy })) as IpcResult;
    if (!res.ok) { setError(res.error || "模板分配失败"); return; }
    setNotice("模板已按所选策略分配到批次成片；历史分配会保存版本快照。");
    loadVariants(batchId);
  };

  const handleAssignOutros = async (batchId: string) => {
    if (selectedOutroIds.length === 0) { setError("请先选择至少一个片尾"); return; }
    const res = (await window.muxi.batches.assignOutros({ batchId, outroIds: selectedOutroIds, strategy: packagingStrategy })) as IpcResult;
    if (!res.ok) { setError(res.error || "片尾分配失败"); return; }
    setNotice("片尾已按所选策略轮换分配；每条成片默认使用一个片尾。");
    loadVariants(batchId);
  };

  const handleStartRender = async (variantId: string) => {
    if (!expandedBatch) return;
    setError(null); setNotice(null);
    const batch = batches.find((item) => item.id === expandedBatch);
    if (batch?.budget && !batch.budget.allowed) {
      setError(batch.budget.reason);
      return;
    }
    const res = (await window.muxi.batches.startRender({ projectId: projectId!, batchId: expandedBatch, variantId })) as IpcResult;
    if (!res.ok) {
      setError(res.error || "启动渲染失败");
      load();
    }
    else setNotice("渲染任务已排队，可到「组合编排」查看进度与交付审核。");
  };

  const variantGroups = variants.reduce<Array<{ key: string; label: string; items: Variant[] }>>((groups, variant) => {
    const key = variant.plan_run_id || "legacy";
    let group = groups.find((item) => item.key === key);
    if (!group) {
      const plannerLabel = variant.planner_type === "story-aware" ? "剧情线策划" : variant.planner_type === "standard" ? "常规策划" : "历史方案";
      const timeLabel = variant.plan_run_created_at ? ` · ${variant.plan_run_created_at}` : "";
      const roundNumber = groups.filter((item) => item.key !== "legacy").length + 1;
      const label = key === "legacy" ? "历史方案（未记录轮次）" : `第 ${roundNumber} 轮 · ${plannerLabel}${timeLabel}`;
      group = { key, label, items: [] };
      groups.push(group);
    }
    group.items.push(variant);
    return groups;
  }, []);

  return (
    <div className="mui-page mui-page-tight mui-batches-page">
      <PageHeader
        helpArticleId="batches-overview"
        eyebrow="批量流水线"
        icon={Boxes}
        title="批量生产"
        subtitle="目标数量不是承诺：先估算可产能，再启动生产。时长允许在容忍值内有限超出，优先保证剧情完整。核心目标设置完成后，可在高级输出设置中调整分辨率、帧率与质量。"
        actions={(
          <>
            <button className="mui-btn" onClick={load}>
              <RefreshCw size={13} /> 刷新
            </button>
            <button className="mui-btn mui-btn-primary" onClick={() => setShowCreate(true)}>
              <Plus size={14} /> 新建批次
            </button>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="batches-overview">{error}</ErrorBanner>}
      {notice && <NoticeBanner>{notice}</NoticeBanner>}

      {showCreate && (
        <div className="mb-6 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>批次名称</label>
              <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：晚间批次" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>目标数量</label>
              <input type="number" min={1} max={100} className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.targetCount} onChange={(e) => setForm({ ...form, targetCount: Number(e.target.value) })} />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>时长下限（秒）</label>
              <input type="number" min={5} max={600} className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.durationMinSec} onChange={(e) => setForm({ ...form, durationMinSec: Number(e.target.value) })} />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>时长上限（秒）</label>
              <input type="number" min={10} max={900} className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.durationMaxSec} onChange={(e) => setForm({ ...form, durationMaxSec: Number(e.target.value) })} />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>时长超出容忍值（秒）</label>
              <input type="number" min={0} max={600} step={1} className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.durationToleranceSec} onChange={(e) => setForm({ ...form, durationToleranceSec: Number(e.target.value) })} />
              <div className="text-[10px] mt-1" style={{ color: "var(--color-text-dim)" }}>优先保证剧情完整；超过目标上限但未超过此容忍值时仅提示，不强行删减关键剧情。</div>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>开头复用上限（次）</label>
              <input type="number" min={1} max={20} step={1} data-testid="batch-max-hook-reuse"
                className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.maxHookReuse} onChange={(e) => setForm({ ...form, maxHookReuse: Number(e.target.value) })} />
              <div className="text-[10px] mt-1" style={{ color: "var(--color-text-dim)" }}>同一开头在同项目所有批次里累计最多出现几次。</div>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>结尾复用上限（次）</label>
              <input type="number" min={1} max={20} step={1} data-testid="batch-max-ending-reuse"
                className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.maxEndingReuse} onChange={(e) => setForm({ ...form, maxEndingReuse: Number(e.target.value) })} />
              <div className="text-[10px] mt-1" style={{ color: "var(--color-text-dim)" }}>超过上限时策划会换用其他结尾，而不是重复拼接。</div>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>API 预算上限（USD，可选）</label>
              <input type="number" min={0} max={10000} step={0.01} data-testid="batch-api-budget"
                className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.apiBudgetUsd} onChange={(e) => setForm({ ...form, apiBudgetUsd: e.target.value })}
                placeholder="例如 5.00；留空不设上限" />
              <div className="text-[10px] mt-1" style={{ color: "var(--color-text-dim)" }}>
                按项目累计 AI 成本核对；未设置预算时不阻断。
              </div>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>目标平台</label>
              <select className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
                <option value="generic">通用</option>
                <option value="douyin">抖音</option>
                <option value="kuaishou">快手</option>
                <option value="wechat_channels">视频号</option>
                <option value="xiaohongshu">小红书</option>
                <option value="youtube_shorts">YouTube Shorts</option>
              </select>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>画幅</label>
              <select className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={form.aspectRatio} onChange={(e) => setForm({ ...form, aspectRatio: e.target.value })}>
                <option value="original">保持原始</option>
                <option value="9:16">9:16 竖屏</option>
                <option value="16:9">16:9 横屏</option>
                <option value="1:1">1:1 方形</option>
                <option value="4:5">4:5 竖版</option>
              </select>
            </div>
          </div>

          <WorkflowModeDetail testId="batch-advanced-output-detail">
            <div className="grid grid-cols-2 gap-3 pb-3">
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>输出分辨率</label>
                  <select className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.resolution} onChange={(e) => setForm({ ...form, resolution: e.target.value })} disabled={form.aspectRatio === "original"}>
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>帧率 / 质量</label>
                  <div className="flex gap-2">
                    <select className="flex-1 px-2 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                      value={form.fps} onChange={(e) => setForm({ ...form, fps: Number(e.target.value) })}>
                      <option value={30}>30 fps</option>
                      <option value={25}>25 fps</option>
                      <option value={60}>60 fps</option>
                    </select>
                    <select className="flex-1 px-2 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                      value={form.crf} onChange={(e) => setForm({ ...form, crf: Number(e.target.value) })}>
                      <option value={20}>高质量</option>
                      <option value={23}>标准</option>
                      <option value={26}>小体积</option>
                    </select>
                  </div>
                </div>
                <div className="col-span-2 text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                  保持原始画幅时无法选择分辨率；输出预设会随批次一起保存。
                </div>
              </div>
          </WorkflowModeDetail>

          {estimate && (
            <div className="p-3 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-primary)" }}>
              <div className="font-medium mb-1">产能估算（估算不是保证）</div>
              <div>预计可产 {estimate.minCapacity}–{estimate.maxCapacity} 条（可用候选 {estimate.usableCount} 条）</div>
              {estimate.assumptions.length > 0 && (
                <div className="text-xs mt-1" style={{ color: "var(--color-warning)" }}>{estimate.assumptions.join("；")}</div>
              )}
            </div>
          )}

          <div className="flex items-start gap-2 rounded px-3 py-2 text-[11px]"
            style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
            <Wallet size={13} className="mt-0.5 flex-shrink-0" />
            <span>预算口径：项目累计 AI 分析成本（分析记录当前未绑定批次）。金额未知时不会显示为“预算通过”。</span>
          </div>

          <div className="flex gap-2 justify-end">
            <button className="px-4 py-2 rounded text-sm" onClick={() => setShowCreate(false)} style={{ color: "var(--color-text-muted)" }}>取消</button>
            <button className="px-4 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)" }} onClick={handleEstimate}>估算产能</button>
            <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={handleCreate}>创建批次</button>
          </div>
        </div>
      )}

      {batches.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无批次</p>
          <p className="text-sm">创建一个批次，基于已通过的高光候选生成多条差异化方案。</p>
        </div>
      ) : (
        <div className="space-y-3">
          {batches.map((b) => (
            <div key={b.id} data-testid={`batch-card-${b.id}`} className="px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
              <div className="flex items-center justify-between mb-2">
                <div className="font-medium text-sm">{b.name || "（未命名批次）"}</div>
                <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  目标 {b.target_count} · 时长 {b.duration_min_sec}–{b.duration_max_sec}s（可超 +{b.duration_tolerance_sec}s） · 复用上限 开头 {b.max_hook_reuse ?? 3} / 结尾 {b.max_ending_reuse ?? 3} 次 · 估算 {b.estimated_capacity_min ?? "?"}–{b.estimated_capacity_max ?? "?"} · {b.status} · {b.platform} · {b.aspect_ratio}
                </div>
              </div>
              {b.estimated_reason && <div className="text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>{b.estimated_reason}</div>}
              {qualityReports[b.id] && <QualityCard batchId={b.id} report={qualityReports[b.id]} />}
              {(b.budget || b.api_budget_usd !== null) && (
                <div className="mb-2 px-3 py-2 rounded text-[11px]"
                  data-testid={`batch-budget-${b.id}`}
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Wallet size={12} style={{ color: budgetColor(b.budget) }} />
                    <span style={{ color: "var(--color-text-muted)" }}>API 预算</span>
                    <span className="font-medium">{b.api_budget_usd === null ? "未设置" : formatUsd(b.api_budget_usd, 2)}</span>
                    <span style={{ color: "var(--color-text-muted)" }}>
                      项目累计已用 {b.budget ? formatUsd(b.budget.spentUsd) : "未知"}
                      {b.budget?.spentIsLowerBound ? "（下限）" : ""}
                    </span>
                    {b.budget && b.budget.remainingUsd !== null && (
                      <span style={{ color: b.budget.remainingUsd < 0 ? "var(--color-error)" : "var(--color-text-muted)" }}>
                        {b.budget.remainingUsd < 0
                          ? `超出 ${formatUsd(Math.abs(b.budget.remainingUsd))}`
                          : `剩余 ${formatUsd(b.budget.remainingUsd)}`}
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded text-[10px]"
                      data-testid={`batch-budget-badge-${b.id}`}
                      style={{ color: budgetColor(b.budget), border: `1px solid ${budgetColor(b.budget)}` }}>
                      {budgetLabel(b.budget)}
                    </span>
                    <button className="ml-auto text-[10px] px-1.5 py-0.5 rounded"
                      data-testid={`batch-budget-edit-${b.id}`}
                      style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                      onClick={() => {
                        setEditingBudget(b.id);
                        setBudgetDraft(b.api_budget_usd === null ? "" : String(b.api_budget_usd));
                      }}>
                      调整预算
                    </button>
                  </div>
                  <div className="mt-1" data-testid={`batch-budget-reason-${b.id}`} style={{ color: budgetColor(b.budget) }}>
                    {b.budget?.reason || "预算状态未知"}
                  </div>
                  <div className="mt-1 text-[10px]" style={{ color: "var(--color-text-dim)" }}>{b.budget?.note}</div>
                  {editingBudget === b.id && (
                    <div className="flex items-center gap-2 mt-2">
                      <input type="number" min={0} max={10000} step={0.01}
                        data-testid={`batch-budget-input-${b.id}`}
                        className="px-2 py-1 rounded text-xs w-36"
                        style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                        value={budgetDraft}
                        onChange={(event) => setBudgetDraft(event.target.value)}
                        placeholder="留空表示不设上限" />
                      <button className="text-[10px] px-2 py-1 rounded"
                        data-testid={`batch-budget-save-${b.id}`}
                        style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                        onClick={() => handleUpdateBudget(b.id)}>
                        保存预算
                      </button>
                      <button className="text-[10px] px-2 py-1 rounded" style={{ color: "var(--color-text-muted)" }}
                        onClick={() => { setEditingBudget(null); setBudgetDraft(""); }}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="flex gap-2">
                <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                  onClick={() => handleGenerate(b.id)}>
                  <Play size={12} /> 生成方案
                </button>
                <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                  data-testid={`batch-story-plan-${b.id}`}
                  onClick={() => handleGenerateStoryPlan(b.id)}>
                  <Play size={12} /> 剧情线整组策划
                </button>
                <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                  onClick={() => loadVariants(b.id)}>
                  {expandedBatch === b.id ? "收起方案" : "查看方案"}
                </button>
              </div>
              {expandedBatch === b.id && (
                <div className="mt-3 space-y-2">
                  {planReuse && planReuse.batchId === b.id && (
                    <div className="p-2 rounded text-xs space-y-1" data-testid={`batch-plan-reuse-${b.id}`} style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                      <div className="font-semibold">本轮开头/结尾复用（累计上限：开头 {planReuse.hookLimit} 次、结尾 {planReuse.endingLimit} 次，跨批次累计）</div>
                      {Object.entries(planReuse.hook).map(([candidateId, count]) => (
                        <div key={`hook-${candidateId}`}>开头 · {planReuse.hookLabels[candidateId] ?? candidateId.slice(0, 8)}：本轮 {count} 次</div>
                      ))}
                      {Object.entries(planReuse.ending).map(([candidateId, count]) => (
                        <div key={`ending-${candidateId}`}>结尾 · {planReuse.endingLabels[candidateId] ?? candidateId.slice(0, 8)}：本轮 {count} 次</div>
                      ))}
                    </div>
                  )}
                  {similarities.length > 0 && (
                    <div className="p-2 rounded text-xs" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-warning)", color: "var(--color-warning)" }}>
                      <div className="flex items-center gap-1 mb-1"><AlertTriangle size={12} /> 近重复方案提示（仅提示，不会阻止建批）</div>
                      {similarities.map((pair) => {
                        const a = variants.find((v) => v.id === pair.aId)?.title || pair.aId.slice(0, 6);
                        const c = variants.find((v) => v.id === pair.bId)?.title || pair.bId.slice(0, 6);
                        return <div key={`${pair.aId}-${pair.bId}`}>{a} ↔ {c}：相似度 {pair.score}（{pair.reasons.join("、")}）</div>;
                      })}
                    </div>
                  )}
                  <div className="rounded-lg p-3 space-y-3" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold">模板与片尾批量分配</div>
                      <select className="px-2 py-1 rounded text-xs" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                        value={packagingStrategy} onChange={(event) => setPackagingStrategy(event.target.value as typeof packagingStrategy)}>
                        <option value="balanced_rotation">均衡轮换</option>
                        <option value="content_match">内容匹配</option>
                        <option value="brand_consistency">品牌统一</option>
                        <option value="grouped_batch">分组轮换</option>
                        <option value="random">稳定随机</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                      <div className="space-y-2">
                        <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>选择多个模板（全程展示）</div>
                        {templateLibrary.length === 0 ? <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>模板库为空，先到「模板与片尾」添加。</div> : templateLibrary.map((item) => (
                          <label key={item.id} className="flex items-center gap-2 text-xs">
                            <input type="checkbox" checked={selectedTemplateIds.includes(item.id)} onChange={(event) => setSelectedTemplateIds((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} />
                            <span>{item.name}</span><span style={{ color: "var(--color-text-dim)" }}>v{item.version}</span>
                          </label>
                        ))}
                        <button className="mui-btn mui-btn-sm" disabled={selectedTemplateIds.length === 0 || variants.length === 0} onClick={() => void handleAssignTemplates(b.id)}>分配模板到本批次</button>
                      </div>
                      <div className="space-y-2">
                        <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>选择多个片尾（每条成片分配一个）</div>
                        {outroLibrary.length === 0 ? <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>片尾库为空，先到「模板与片尾」添加。</div> : outroLibrary.map((item) => (
                          <label key={item.id} className="flex items-center gap-2 text-xs">
                            <input type="checkbox" checked={selectedOutroIds.includes(item.id)} onChange={(event) => setSelectedOutroIds((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} />
                            <span>{item.name}</span><span style={{ color: "var(--color-text-dim)" }}>v{item.version}</span>
                          </label>
                        ))}
                        <button className="mui-btn mui-btn-sm" disabled={selectedOutroIds.length === 0 || variants.length === 0} onClick={() => void handleAssignOutros(b.id)}>轮换片尾到本批次</button>
                      </div>
                    </div>
                    {packagingAssignments && (packagingAssignments.templates.length > 0 || packagingAssignments.outros.length > 0) && (
                      <div className="text-[10px] space-y-1" style={{ color: "var(--color-text-muted)" }}>
                        <div className="font-semibold">当前分配快照</div>
                        {packagingAssignments.templates.map((item, index) => {
                          let snapshot: { templateName?: string } = {};
                          try { snapshot = JSON.parse(item.snapshot_json); } catch { /* keep safe fallback */ }
                          return <div key={`template-${index}`}>{item.variant_title} · 模板：{snapshot.templateName || "已分配"}</div>;
                        })}
                        {packagingAssignments.outros.map((item, index) => {
                          let snapshot: { outroName?: string } = {};
                          try { snapshot = JSON.parse(item.snapshot_json); } catch { /* keep safe fallback */ }
                          return <div key={`outro-${index}`}>{item.variant_title} · 片尾：{snapshot.outroName || "已分配"}</div>;
                        })}
                      </div>
                    )}
                  </div>
                  {variants.length === 0 ? (
                    <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>暂无方案，请先生成。</div>
                  ) : variantGroups.map((group) => (
                    <div key={group.key} className="space-y-2">
                      <div className="flex items-center gap-2 pt-2 text-[11px] font-semibold" style={{ color: "var(--color-text-muted)" }}>
                        <span>{group.label}</span>
                        <span className="font-normal">· {group.items.length} 条成片</span>
                      </div>
                      {group.items.map((v) => (
                        <div key={v.id} className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                          <div>
                            <div className="text-xs font-medium">
                              {v.title} · {v.strategy_type} · {v.segment_count} 段 · {(v.total_duration_ms / 1000).toFixed(1)}s
                              <span className="ml-2" style={{ color: v.plan_status === "valid" ? "var(--color-mint)" : "var(--color-error)" }}>{v.plan_status}</span>
                            </div>
                            <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>{v.hook}</div>
                          </div>
                          <button className="text-xs px-2 py-1 rounded disabled:opacity-40"
                            data-testid={`variant-render-${v.id}`}
                            title={b.budget && !b.budget.allowed ? b.budget.reason : undefined}
                            style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                            onClick={() => handleStartRender(v.id)}
                            disabled={v.plan_status !== "valid" || b.budget?.allowed === false}>
                            渲染
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
