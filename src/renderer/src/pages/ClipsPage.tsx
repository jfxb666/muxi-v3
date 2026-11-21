import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Plus, Trash2, Pencil } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";

interface Asset {
  id: string;
  source_path: string;
  duration_ms: number | null;
  availability_status: string;
}

interface Clip {
  id: string;
  asset_id: string;
  name: string;
  start_ms: number;
  end_ms: number;
  status: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function msToTimecode(ms: number): string {
  const totalSec = ms / 1000;
  const m = Math.floor(totalSec / 60);
  const s = (totalSec % 60).toFixed(1);
  return `${m}:${s.padStart(4, "0")}`;
}

export function ClipsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [assetId, setAssetId] = useState("");
  const [name, setName] = useState("");
  const [startSec, setStartSec] = useState("");
  const [endSec, setEndSec] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editingClip, setEditingClip] = useState<Clip | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const [clipsRes, assetsRes] = await Promise.all([
      window.muxi.clips.list({ projectId }) as Promise<IpcResult>,
      window.muxi.assets.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (clipsRes.ok) setClips((clipsRes.data as Clip[]) || []);
    if (assetsRes.ok) {
      const list = ((assetsRes.data as Asset[]) || []).filter((a) => a.availability_status === "available");
      setAssets(list);
      if (list.length > 0 && !assetId) setAssetId(list[0].id);
    }
  }, [projectId, assetId]);

  useEffect(() => { load(); }, [load]);

  const handleCreate = async () => {
    setError(null);
    const startMs = Math.round(Number(startSec) * 1000);
    const endMs = Math.round(Number(endSec) * 1000);
    if (!assetId) { setError("请选择素材"); return; }
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) { setError("请输入有效的时间（秒）"); return; }
    const res = (await window.muxi.clips.create({ projectId: projectId!, assetId, name: name.trim() || undefined, startMs, endMs })) as IpcResult;
    if (res.ok) {
      setShowCreate(false);
      setName(""); setStartSec(""); setEndSec("");
      load();
    } else {
      setError(res.error || "创建失败");
    }
  };

  const handleUpdateRange = async () => {
    if (!editingClip) return;
    setError(null);
    const startMs = Math.round(Number(startSec) * 1000);
    const endMs = Math.round(Number(endSec) * 1000);
    const res = (await window.muxi.clips.updateRange({ clipId: editingClip.id, startMs, endMs })) as IpcResult;
    if (res.ok) {
      setEditingClip(null);
      setStartSec(""); setEndSec("");
      load();
    } else {
      setError(res.error || "更新失败");
    }
  };

  const handleDelete = async (clipId: string) => {
    if (!window.confirm("确定删除该片段吗？已渲染的输出文件不会被删除。")) return;
    const res = (await window.muxi.clips.delete({ clipId })) as IpcResult;
    if (!res.ok) setError(res.error || "删除失败");
    load();
  };

  const getAssetName = (aid: string) => {
    const a = assets.find((x) => x.id === aid);
    return a ? a.source_path.split(/[\\/]/).pop() || aid : aid.slice(0, 8);
  };

  return (
    <div className="mui-page mui-utility-page mui-clips-page">
      <div className="mui-utility-head flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold">剪辑片段</h1>
        {assets.length > 0 && (
          <button
            className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white"
            style={{ background: "var(--color-primary-strong)" }}
            onClick={() => { setShowCreate(true); setEditingClip(null); }}
          >
            <Plus size={16} /> 新建片段
          </button>
        )}
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>
          {error}
        </div>
      )}

      {assets.length === 0 && (
        <div className="mui-empty-state text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p>请先在「素材管理」导入至少一个可用视频。</p>
        </div>
      )}

      {(showCreate || editingClip) && (
        <div className="mui-clip-editor mb-6 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
          <div className="text-sm font-medium">{editingClip ? "编辑片段时间" : "新建片段"}</div>
          {!editingClip && (
            <>
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>选择素材</label>
                <select
                  className="w-full px-3 py-2 rounded text-sm"
                  style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                  value={assetId}
                  onChange={(e) => setAssetId(e.target.value)}
                >
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.source_path.split(/[\\/]/).pop()} ({a.duration_ms ? `${Math.round(a.duration_ms / 1000)}s` : "未知时长"})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>片段名称（可选）</label>
                <input
                  className="w-full px-3 py-2 rounded text-sm"
                  style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：开场冲突"
                />
              </div>
            </>
          )}
          <div className="mui-clip-editor-fields flex gap-3">
            <div className="mui-clip-editor-field flex-1">
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>起始（秒）</label>
              <input
                className="w-full px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                type="number" min="0" step="0.1"
                value={startSec}
                onChange={(e) => setStartSec(e.target.value)}
                placeholder="0.0"
              />
            </div>
            <div className="mui-clip-editor-field flex-1">
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>结束（秒）</label>
              <input
                className="w-full px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                type="number" min="0" step="0.1"
                value={endSec}
                onChange={(e) => setEndSec(e.target.value)}
                placeholder="30.0"
              />
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button className="px-4 py-2 rounded text-sm" style={{ color: "var(--color-text-muted)" }}
              onClick={() => { setShowCreate(false); setEditingClip(null); }}>
              取消
            </button>
            <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
              onClick={editingClip ? handleUpdateRange : handleCreate}>
              {editingClip ? "保存" : "创建"}
            </button>
          </div>
        </div>
      )}

      {assets.length > 0 && clips.length === 0 && !showCreate && (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无片段</p>
          <p className="text-sm">创建一个片段并设置起止时间，然后用 FFmpeg 渲染输出真实视频。</p>
        </div>
      )}

      {clips.length > 0 && (
        <div className="mui-clips-table rounded-lg overflow-hidden" style={{ border: "1px solid var(--color-border)" }}>
          <table className="w-full text-sm">
            <thead>
              <tr style={{ background: "var(--color-surface-raised)" }}>
                <th className="text-left px-4 py-2.5">名称</th>
                <th className="text-left px-4 py-2.5">素材</th>
                <th className="text-left px-4 py-2.5">时间范围</th>
                <th className="text-left px-4 py-2.5">时长</th>
                <th className="text-left px-4 py-2.5">状态</th>
                <th className="text-left px-4 py-2.5">操作</th>
              </tr>
            </thead>
            <tbody>
              {clips.map((c) => (
                <tr key={c.id} className="border-t" style={{ borderColor: "var(--color-border)" }}>
                  <td className="px-4 py-2.5">{c.name || "（未命名）"}</td>
                  <td className="px-4 py-2.5">{getAssetName(c.asset_id)}</td>
                  <td className="px-4 py-2.5">{msToTimecode(c.start_ms)} → {msToTimecode(c.end_ms)}</td>
                  <td className="px-4 py-2.5">{((c.end_ms - c.start_ms) / 1000).toFixed(1)}s</td>
                  <td className="px-4 py-2.5"><StatusBadge status={c.status} /></td>
                  <td className="px-4 py-2.5">
                    <div className="flex gap-1">
                      <button className="p-1.5 rounded" style={{ color: "var(--color-text-muted)" }}
                        onClick={() => {
                          setEditingClip(c);
                          setStartSec((c.start_ms / 1000).toString());
                          setEndSec((c.end_ms / 1000).toString());
                        }}
                        title="编辑时间">
                        <Pencil size={13} />
                      </button>
                      <button className="p-1.5 rounded" style={{ color: "var(--color-error)" }}
                        onClick={() => handleDelete(c.id)} title="删除片段">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
