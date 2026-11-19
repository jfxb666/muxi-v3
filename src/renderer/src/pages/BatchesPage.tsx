import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Plus, Play, RefreshCw } from "lucide-react";

interface Batch {
  id: string; name: string; target_count: number; min_count: number; max_count: number;
  duration_min_sec: number; duration_max_sec: number; status: string;
  estimated_capacity_min: number | null; estimated_capacity_max: number | null; estimated_reason: string | null;
}

interface Variant {
  id: string; strategy_type: string; title: string; hook: string; status: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

export function BatchesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedBatch, setExpandedBatch] = useState<string | null>(null);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [estimate, setEstimate] = useState<{ minCapacity: number; maxCapacity: number; usableCount: number; assumptions: string[] } | null>(null);

  const [form, setForm] = useState({
    name: "", targetCount: 10, minCount: 1, maxCount: 20,
    durationMinSec: 30, durationMaxSec: 60, qualityThreshold: "medium", dedupeThreshold: 0.65, strategy: "auto",
  });

  const load = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.batches.list({ projectId })) as IpcResult;
    if (res.ok) setBatches((res.data as Batch[]) || []);
    else setError(res.error || "加载失败");
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const handleEstimate = async () => {
    setError(null);
    const res = (await window.muxi.batches.estimate({ projectId: projectId!, durationMinSec: form.durationMinSec, durationMaxSec: form.durationMaxSec })) as IpcResult;
    if (res.ok) setEstimate(res.data as { minCapacity: number; maxCapacity: number; usableCount: number; assumptions: string[] });
    else setError(res.error || "估算失败");
  };

  const handleCreate = async () => {
    setError(null);
    const res = (await window.muxi.batches.create({ projectId: projectId!, ...form })) as IpcResult;
    if (res.ok) { setShowCreate(false); load(); } else setError(res.error || "创建失败");
  };

  const handleGenerate = async (batchId: string) => {
    setError(null);
    const res = (await window.muxi.batches.generatePlan({ batchId })) as IpcResult;
    const data = res.data as { ok: boolean; errorSummary?: string; variantCount?: number } | undefined;
    if (res.ok && data?.ok) { setError(null); load(); } else setError(data?.errorSummary || res.error || "生成失败");
  };

  const loadVariants = async (batchId: string) => {
    const res = (await window.muxi.batches.variants({ batchId })) as IpcResult;
    if (res.ok) { setVariants((res.data as Variant[]) || []); setExpandedBatch(batchId); }
  };

  const handleStartRender = async (variantId: string) => {
    if (!expandedBatch) return;
    setError(null);
    const res = (await window.muxi.batches.startRender({ projectId: projectId!, batchId: expandedBatch, variantId })) as IpcResult;
    if (!res.ok) setError(res.error || "启动渲染失败");
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-bold">批量生产</h1>
        <div className="flex gap-2">
          <button className="flex items-center gap-1 px-3 py-1.5 rounded text-sm" style={{ border: "1px solid var(--color-border)" }} onClick={load}>
            <RefreshCw size={13} /> 刷新
          </button>
          <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
            onClick={() => setShowCreate(true)}>
            <Plus size={15} /> 新建批次
          </button>
        </div>
      </div>

      <p className="text-xs mb-6" style={{ color: "var(--color-text-muted)" }}>
        目标数量不是承诺：先估算可产能，再启动生产。质量优先，不凑数。
      </p>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}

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
          </div>

          {estimate && (
            <div className="p-3 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-primary)" }}>
              <div className="font-medium mb-1">产能估算（估算不是保证）</div>
              <div>预计可产 {estimate.minCapacity}–{estimate.maxCapacity} 条（可用候选 {estimate.usableCount} 条）</div>
              {estimate.assumptions.length > 0 && (
                <div className="text-xs mt-1" style={{ color: "var(--color-warning)" }}>{estimate.assumptions.join("；")}</div>
              )}
            </div>
          )}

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
            <div key={b.id} className="px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
              <div className="flex items-center justify-between mb-2">
                <div className="font-medium text-sm">{b.name || "（未命名批次）"}</div>
                <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  目标 {b.target_count} · 估算 {b.estimated_capacity_min ?? "?"}–{b.estimated_capacity_max ?? "?"} · {b.status}
                </div>
              </div>
              {b.estimated_reason && <div className="text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>{b.estimated_reason}</div>}
              <div className="flex gap-2">
                <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                  onClick={() => handleGenerate(b.id)}>
                  <Play size={12} /> 生成方案
                </button>
                <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                  onClick={() => loadVariants(b.id)}>
                  {expandedBatch === b.id ? "收起方案" : "查看方案"}
                </button>
              </div>
              {expandedBatch === b.id && (
                <div className="mt-3 space-y-2">
                  {variants.length === 0 ? (
                    <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>暂无方案，请先生成。</div>
                  ) : variants.map((v) => (
                    <div key={v.id} className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                      <div>
                        <div className="text-xs font-medium">{v.title} · {v.strategy_type}</div>
                        <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>{v.hook}</div>
                      </div>
                      <button className="text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                        onClick={() => handleStartRender(v.id)}>
                        渲染
                      </button>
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
