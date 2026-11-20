import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Upload, Trash2, RefreshCw, Play } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import { VideoPreviewModal } from "../components/VideoPreviewModal";

interface Asset {
  id: string;
  source_path: string;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  video_codec: string | null;
  has_audio: number;
  file_size_bytes: number | null;
  availability_status: string;
  probe_error: string | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatSize(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024 * 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function AssetsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.assets.list({ projectId })) as IpcResult;
    if (res.ok) setAssets((res.data as Asset[]) || []);
    else setError(res.error || "加载失败");
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const handleImport = async () => {
    setError(null);
    setNotice(null);
    const fileRes = (await window.muxi.dialog.selectFile()) as IpcResult;
    if (!fileRes.ok || !fileRes.data) return;
    setImporting(true);
    const res = (await window.muxi.assets.import({ projectId: projectId!, filePath: fileRes.data as string })) as IpcResult;
    setImporting(false);
    if (!res.ok) {
      setError(res.error || "导入失败");
    } else {
      const duplicates = (res.data as { duplicate_candidates?: Array<{ source_path: string }> })?.duplicate_candidates ?? [];
      if (duplicates.length > 0) {
        setNotice(`检测到 ${duplicates.length} 个内容相同的素材：${duplicates.map((item) => item.source_path.split(/[\\\\/]/).pop()).join("、")}`);
      }
    }
    load();
  };

  const handleRemove = async (assetId: string, fileName: string) => {
    if (!window.confirm(`确定从项目中移除素材 "${fileName}" 吗？源文件不会被删除。`)) return;
    const res = (await window.muxi.assets.remove({ assetId })) as IpcResult;
    if (!res.ok) setError(res.error || "移除失败");
    load();
  };

  const handleRecheck = async (assetId: string) => {
    const res = (await window.muxi.assets.recheck({ assetId })) as IpcResult;
    if (!res.ok) setError(res.error || "检查失败");
    load();
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold">素材管理</h1>
        <button
          className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white disabled:opacity-50"
          style={{ background: "var(--color-primary-strong)" }}
          onClick={handleImport}
          disabled={importing}
        >
          <Upload size={16} /> {importing ? "导入中…" : "导入视频"}
        </button>
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>
          {error}
        </div>
      )}

      {notice && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-warning)", color: "#2a1b05" }}>
          {notice}。MUXI 只做引用提示，不会自动删除或去重文件。
        </div>
      )}

      {assets.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无素材</p>
          <p className="text-sm">点击「导入视频」添加本地视频文件。MUXI 不会复制或上传你的原始素材。</p>
        </div>
      ) : (
        <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--color-border)" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "var(--color-surface-raised)" }}>
                <th className="text-left px-4 py-2.5">文件名</th>
                <th className="text-left px-4 py-2.5">时长</th>
                <th className="text-left px-4 py-2.5">分辨率</th>
                <th className="text-left px-4 py-2.5">帧率</th>
                <th className="text-left px-4 py-2.5">编码</th>
                <th className="text-left px-4 py-2.5">大小</th>
                <th className="text-left px-4 py-2.5">状态</th>
                <th className="text-left px-4 py-2.5">操作</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => {
                const fileName = a.source_path.split(/[\\/]/).pop() || a.source_path;
                return (
                  <tr key={a.id} className="border-t" style={{ borderColor: "var(--color-border)" }}>
                    <td className="px-4 py-2.5" title={a.source_path}>{fileName}</td>
                    <td className="px-4 py-2.5">{formatDuration(a.duration_ms)}</td>
                    <td className="px-4 py-2.5">{a.width && a.height ? `${a.width}×${a.height}` : "—"}</td>
                    <td className="px-4 py-2.5">{a.fps ? `${a.fps.toFixed(1)} fps` : "—"}</td>
                    <td className="px-4 py-2.5">{a.video_codec || "—"}{a.has_audio ? " 🔊" : " 🔇"}</td>
                    <td className="px-4 py-2.5">{formatSize(a.file_size_bytes)}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={a.availability_status} />
                      {a.probe_error && <div className="text-xs mt-1" style={{ color: "var(--color-error)" }}>{a.probe_error.slice(0, 80)}</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex gap-1">
                        {a.availability_status === "available" && (
                          <button className="p-1.5 rounded" style={{ color: "var(--color-mint)" }}
                            onClick={() => setPreviewAsset(a)} title="预览">
                            <Play size={13} />
                          </button>
                        )}
                        <button className="p-1.5 rounded" style={{ color: "var(--color-text-muted)" }}
                          onClick={() => handleRecheck(a.id)} title="重新检查文件">
                          <RefreshCw size={13} />
                        </button>
                        <button className="p-1.5 rounded" style={{ color: "var(--color-error)" }}
                          onClick={() => handleRemove(a.id, fileName)} title="移除引用（不删除源文件）">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {previewAsset && (
        <VideoPreviewModal
          assetId={previewAsset.id}
          title={previewAsset.source_path.split(/[\\/]/).pop() || "视频预览"}
          onClose={() => setPreviewAsset(null)}
        />
      )}
    </div>
  );
}
