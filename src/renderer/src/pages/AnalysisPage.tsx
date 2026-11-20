import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Sparkles, Eye, Mic, Scissors } from "lucide-react";

interface Asset { id: string; source_path: string; duration_ms: number | null; availability_status: string; }

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface PreviewData {
  providerName: string;
  model: string;
  purpose: string;
  fields: Array<{ name: string; included: boolean; note: string }>;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsdMin: number | null;
  estimatedCostUsdMax: number | null;
  costNote: string;
}

interface AsrStatus {
  ready: boolean;
  cliPath: string;
  modelPath: string;
  modelName: string;
  error?: string;
}

interface TranscriptRow {
  id: string;
  start_ms: number;
  end_ms: number;
  text: string;
  source: string;
}

interface TranscriptionData {
  created: number;
  cached: boolean;
  language: string;
  model: string;
  elapsedMs: number;
  segments: Array<{ id: string; startMs: number; endMs: number; text: string }>;
  warning?: string;
}

function msToTimecode(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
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
  const [detecting, setDetecting] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [sceneInfo, setSceneInfo] = useState<string | null>(null);
  const [transcriptInfo, setTranscriptInfo] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<TranscriptRow[]>([]);
  const [asrStatus, setAsrStatus] = useState<AsrStatus | null>(null);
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

  useEffect(() => {
    (async () => {
      const res = (await window.muxi.system.asrStatus()) as IpcResult;
      if (res.ok) setAsrStatus(res.data as AsrStatus);
    })();
  }, []);

  useEffect(() => {
    (async () => {
      if (!assetId) {
        setTranscripts([]);
        return;
      }
      const res = (await window.muxi.evidence.transcripts({ assetId })) as IpcResult;
      if (res.ok) {
        const rows = (res.data as TranscriptRow[]) || [];
        setTranscripts(rows);
        setTranscriptInfo(rows.length > 0 ? `已有本地转写：${rows.length} 段` : null);
      }
    })();
  }, [assetId]);

  const loadPreview = async () => {
    const res = (await window.muxi.ai.requestPreview({
      userHint: userHint || undefined,
      assetId: assetId || undefined,
      targetCount,
    })) as IpcResult;
    if (res.ok) { setPreview(res.data as PreviewData); setConsent(false); }
    else setError(res.error || "获取预览失败");
  };

  const handleEnsureEvidence = async () => {
    if (!projectId || !assetId) return;
    setError(null); setDetecting(true); setSceneInfo(null);
    const res = (await window.muxi.evidence.ensure({ projectId, assetId })) as IpcResult;
    setDetecting(false);
    const data = res.data as { created: number; sceneCount: number; frameCount: number; warning?: string } | undefined;
    if (res.ok && data) {
      setSceneInfo(`本地场景切分完成：${data.sceneCount} 个场景，${data.frameCount} 张关键帧${data.warning ? `（${data.warning}）` : ""}`);
      loadPreview();
    } else {
      setError(res.error || "场景切分失败");
    }
  };

  const handleTranscribe = async () => {
    if (!projectId || !assetId) return;
    setError(null); setTranscribing(true); setTranscriptInfo(null);
    const res = (await window.muxi.evidence.transcribe({ projectId, assetId })) as IpcResult;
    setTranscribing(false);
    const data = res.data as TranscriptionData | undefined;
    if (!res.ok || !data) {
      setError(res.error || "本地转写失败");
      return;
    }
    setTranscripts(data.segments.map((segment) => ({
      id: segment.id,
      start_ms: segment.startMs,
      end_ms: segment.endMs,
      text: segment.text,
      source: "whisper.cpp",
    })));
    setTranscriptInfo(
      data.warning
        ? data.warning
        : `本地转写${data.cached ? "已存在" : "完成"}：${data.created} 段 · 模型 ${data.model} · 语言 ${data.language} · ${(data.elapsedMs / 1000).toFixed(1)} 秒`
    );
    if (!data.warning) loadPreview();
  };

  const handleAnalyze = async () => {
    if (!consent) { setError("请先确认请求预览"); return; }
    setError(null); setResult(null); setRunning(true);
    const res = (await window.muxi.ai.analyze({ projectId: projectId!, assetId, userHint: userHint || undefined, targetCount })) as IpcResult;
    setRunning(false);
    const data = res.data as {
      ok: boolean; errorSummary?: string; warning?: string; candidatesCreated?: number; rejectedCount?: number;
      summary?: string; sceneCount?: number; transcriptCount?: number; transcriptTruncated?: boolean;
      evidencedCount?: number; inferredCount?: number;
      inputTokens?: number; outputTokens?: number; usageEstimated?: boolean; estimatedCostUsd?: number;
    } | undefined;
    if (res.ok && data?.ok) {
      setResult(
        `分析完成：生成 ${data.candidatesCreated ?? 0} 条候选，越界拒绝 ${data.rejectedCount ?? 0} 条。` +
        `本地场景 ${data.sceneCount ?? 0} 个，本地对白 ${data.transcriptCount ?? 0} 段，有证据候选 ${data.evidencedCount ?? 0} 条，模型推断 ${data.inferredCount ?? 0} 条。` +
        `${data.transcriptTruncated ? " 对白过多，发送给模型时已截断。" : ""}` +
        `${data.inputTokens !== undefined ? ` Token${data.usageEstimated ? "（估算）" : ""}：${data.inputTokens} 输入 / ${data.outputTokens ?? 0} 输出。` : ""}` +
        `${data.estimatedCostUsd !== undefined ? ` 估算成本 $${data.estimatedCostUsd.toFixed(4)}。` : ""}` +
        `${data.warning ? ` 注意：${data.warning}` : ""}${data.summary ? ` 剧情摘要：${data.summary}` : ""}`
      );
      setSceneInfo(`当前素材场景证据：${data.sceneCount ?? 0} 个`);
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
      {sceneInfo && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}>{sceneInfo}</div>}
      {transcriptInfo && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}>{transcriptInfo}</div>}
      {asrStatus && !asrStatus.ready && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)", color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}>
          {asrStatus.error}
        </div>
      )}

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
                value={assetId} onChange={(e) => { setAssetId(e.target.value); setSceneInfo(null); setTranscriptInfo(null); setPreview(null); setConsent(false); }}>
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
              <div className="text-xs mb-3" style={{ color: "var(--color-text-muted)" }}>
                预计 Token：{preview.estimatedInputTokens} 输入 / {preview.estimatedOutputTokens} 输出 ·{" "}
                {preview.estimatedCostUsdMin !== null && preview.estimatedCostUsdMax !== null
                  ? `成本约 $${preview.estimatedCostUsdMin.toFixed(4)}–$${preview.estimatedCostUsdMax.toFixed(4)}`
                  : "金额未知"}
                <span className="block mt-0.5">{preview.costNote}</span>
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

          {transcripts.length > 0 && (
            <div className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm font-medium">本地对白转写</div>
                <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>{transcripts.length} 段 · 仅本地保存</div>
              </div>
              <div className="space-y-1 max-h-40 overflow-auto">
                {transcripts.slice(0, 8).map((item) => (
                  <div key={item.id} className="text-xs">
                    <span style={{ color: "var(--color-text-muted)" }}>{msToTimecode(item.start_ms)} - {msToTimecode(item.end_ms)}</span>{" "}
                    <span>{item.text}</span>
                  </div>
                ))}
              </div>
              {transcripts.length > 8 && (
                <div className="text-xs mt-2" style={{ color: "var(--color-text-muted)" }}>仅显示前 8 段，完整转写已写入证据库。</div>
              )}
            </div>
          )}

          <div className="flex gap-2 justify-end">
            <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}
              onClick={handleEnsureEvidence} disabled={detecting || !assetId}>
              <Scissors size={14} /> {detecting ? "场景切分中…" : "本地场景切分"}
            </button>
            <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}
              onClick={handleTranscribe} disabled={transcribing || !assetId || asrStatus?.ready === false}>
              <Mic size={14} /> {transcribing ? "本地转写中…" : "本地转写"}
            </button>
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
