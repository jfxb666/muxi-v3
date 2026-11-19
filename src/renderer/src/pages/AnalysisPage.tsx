import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Sparkles, Eye } from "lucide-react";

interface Asset { id: string; source_path: string; duration_ms: number | null; availability_status: string; }

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface PreviewData {
  providerName: string;
  model: string;
  purpose: string;
  fields: Array<{ name: string; included: boolean; note: string }>;
}

export function AnalysisPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [assetId, setAssetId] = useState("");
  const [userHint, setUserHint] = useState("");
  const [targetCount, setTargetCount] = useState(5);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.assets.list({ projectId })) as IpcResult;
    if (res.ok) {
      const list = ((res.data as Asset[]) || []).filter((a) => a.availability_status === "available");
      setAssets(list);
      if (list.length && !assetId) setAssetId(list[0].id);
    }
  }, [projectId, assetId]);

  useEffect(() => { load(); }, [load]);

  const loadPreview = async () => {
    const res = (await window.muxi.ai.requestPreview({ userHint: userHint || undefined })) as IpcResult;
    if (res.ok) { setPreview(res.data as PreviewData); setConsent(false); }
    else setError(res.error || "获取预览失败");
  };

  const handleAnalyze = async () => {
    if (!consent) { setError("请先确认请求预览"); return; }
    setError(null); setResult(null); setRunning(true);
    const res = (await window.muxi.ai.analyze({ projectId: projectId!, assetId, userHint: userHint || undefined, targetCount })) as IpcResult;
    setRunning(false);
    const data = res.data as { ok: boolean; errorSummary?: string; candidatesCreated?: number; rejectedCount?: number; summary?: string } | undefined;
    if (res.ok && data?.ok) {
      setResult(`分析完成：生成 ${data.candidatesCreated ?? 0} 条候选，越界拒绝 ${data.rejectedCount ?? 0} 条。${data.summary ? `剧情摘要：${data.summary}` : ""}`);
    } else {
      setError(data?.errorSummary || res.error || "分析失败");
    }
  };

  return (
    <div className="max-w-3xl">
      <div className="flex items-center gap-2 mb-6">
        <Sparkles size={20} style={{ color: "var(--color-primary)" }} />
        <h1 className="text-xl font-bold">AI 识别</h1>
      </div>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}
      {result && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)", color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}>{result}</div>}

      {assets.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p>请先在「素材管理」导入至少一个可用视频。</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>选择素材</label>
              <select className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={assetId} onChange={(e) => setAssetId(e.target.value)}>
                {assets.map((a) => <option key={a.id} value={a.id}>{a.source_path.split(/[\\/]/).pop()}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>剧情提示（可选，会发送给模型）</label>
              <textarea className="w-full px-3 py-2 rounded text-sm" rows={2}
                style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={userHint} onChange={(e) => setUserHint(e.target.value)}
                placeholder="例如：这是一部都市爱情短剧，重点找冲突和反转片段" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>候选数量：{targetCount}</label>
              <input type="range" min={1} max={20} value={targetCount} onChange={(e) => setTargetCount(Number(e.target.value))} className="w-full" />
            </div>
          </div>

          {preview && (
            <div className="p-4 rounded-lg" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-primary)" }}>
              <div className="font-medium mb-2 text-sm">请求预览</div>
              <div className="text-xs mb-3" style={{ color: "var(--color-text-muted)" }}>
                Provider: {preview.providerName} · 模型: {preview.model} · 用途: {preview.purpose}
              </div>
              <table className="w-full text-xs mb-3">
                <thead><tr style={{ color: "var(--color-text-muted)" }}><th className="text-left py-1">字段</th><th className="text-left py-1">是否发送</th><th className="text-left py-1">说明</th></tr></thead>
                <tbody>
                  {preview.fields.map((f) => (
                    <tr key={f.name}>
                      <td className="py-1">{f.name}</td>
                      <td className="py-1" style={{ color: f.included ? "var(--color-warning)" : "var(--color-mint)" }}>{f.included ? "发送" : "不上传"}</td>
                      <td className="py-1">{f.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                我确认同意按上述范围发送数据
              </label>
            </div>
          )}

          <div className="flex gap-2 justify-end">
            <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}
              onClick={loadPreview}>
              <Eye size={14} /> 请求预览
            </button>
            <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white disabled:opacity-50"
              style={{ background: "var(--color-primary-strong)" }}
              onClick={handleAnalyze} disabled={running || !consent || !assetId}>
              <Sparkles size={14} /> {running ? "分析中…" : "开始分析"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
