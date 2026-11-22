import { useEffect, useState, useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Film, Layers, Pencil, Plus, Trash2 } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import {
  ConfirmDialog, EmptyState, ErrorBanner, Field, PageHeader, Panel, PanelHead, shortTimecode,
} from "../components/ui";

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
  const navigate = useNavigate();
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
    else setError(clipsRes.error || "加载片段失败");
    if (assetsRes.ok) {
      const list = ((assetsRes.data as Asset[]) || []).filter((a) => a.availability_status === "available");
      setAssets(list);
      if (list.length > 0 && !assetId) setAssetId(list[0].id);
    }
  }, [projectId, assetId]);

  useEffect(() => { load(); }, [load]);

  const editingAsset = editingClip
    ? assets.find((a) => a.id === editingClip.asset_id)
    : assets.find((a) => a.id === assetId);
  const editingDurationMs = editingAsset?.duration_ms ?? null;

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

  // C-01：删除片段改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [deleteConfirm, setDeleteConfirm] = useState<{ clipId: string; name: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const requestDelete = (clipId: string) => {
    const clip = clips.find((c) => c.id === clipId);
    setError(null);
    setDeleteConfirm({ clipId, name: clip?.name || clipId.slice(0, 8) });
    setDeleteBusy(false);
  };

  const handleDelete = async (clipId: string) => {
    if (deleteBusy) return;
    setDeleteBusy(true);
    const res = (await window.muxi.clips.delete({ clipId })) as IpcResult;
    setDeleteBusy(false);
    setDeleteConfirm(null);
    if (!res.ok) setError(res.error || "删除失败");
    load();
  };

  const getAssetName = (aid: string) => {
    const a = assets.find((x) => x.id === aid);
    return a ? a.source_path.split(/[\\/]/).pop() || aid : aid.slice(0, 8);
  };

  return (
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="composition"
        eyebrow="片段工具"
        icon={Film}
        title="剪辑片段"
        subtitle="从单个原始视频设置入点和出点，截取一段可用于渲染与组合的片段。多个片段的编排组合请前往「组合编排」。"
        actions={(
          <>
            {assets.length > 0 && (
              <button className="mui-btn mui-btn-primary" onClick={() => { setShowCreate(true); setEditingClip(null); }}>
                <Plus size={14} /> 新建片段
              </button>
            )}
            <button className="mui-btn" onClick={() => navigate(`/project/${projectId}/composition`)}>
              <Layers size={13} /> 前往组合编排
            </button>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="composition">{error}</ErrorBanner>}

      {assets.length === 0 && (
        <EmptyState
          icon={Film}
          title="还没有可用素材"
          hint="请先在素材管理扫描项目目录或导入视频，再回到这里创建片段。"
          action={(
            <button className="mui-btn mui-btn-primary" onClick={() => navigate(`/project/${projectId}/assets`)}>
              去素材管理
            </button>
          )}
        />
      )}

      {(showCreate || editingClip) && assets.length > 0 && (
        <Panel className="mb-4">
          <PanelHead
            title={editingClip ? `编辑片段时间 · ${editingClip.name || "未命名片段"}` : "新建片段"}
            icon={Pencil}
            meta={editingDurationMs !== null ? `素材总时长 ${shortTimecode(editingDurationMs)}` : undefined}
          />
          <div className="p-3.5 space-y-3">
            {!editingClip && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="选择素材">
                  <select className="mui-select" value={assetId} onChange={(e) => setAssetId(e.target.value)}>
                    {assets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.source_path.split(/[\\/]/).pop()} ({a.duration_ms ? `${Math.round(a.duration_ms / 1000)}s` : "未知时长"})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="片段名称（可选）">
                  <input
                    className="mui-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：开场冲突"
                  />
                </Field>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="起始（秒）">
                <input
                  className="mui-input"
                  type="number" min="0" step="0.1"
                  value={startSec}
                  onChange={(e) => setStartSec(e.target.value)}
                  placeholder="0.0"
                />
              </Field>
              <Field label="结束（秒）">
                <input
                  className="mui-input"
                  type="number" min="0" step="0.1"
                  value={endSec}
                  onChange={(e) => setEndSec(e.target.value)}
                  placeholder="30.0"
                />
              </Field>
            </div>
            {editingDurationMs !== null && (
              <p className="mui-hint">
                合法范围：0 – {(editingDurationMs / 1000).toFixed(1)} 秒（素材真实时长）；入点必须小于出点。
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <button className="mui-btn mui-btn-ghost" onClick={() => { setShowCreate(false); setEditingClip(null); }}>
                取消
              </button>
              <button className="mui-btn mui-btn-primary" onClick={editingClip ? handleUpdateRange : handleCreate}>
                {editingClip ? "保存" : "创建"}
              </button>
            </div>
          </div>
        </Panel>
      )}

      {assets.length > 0 && clips.length === 0 && !showCreate && (
        <EmptyState
          icon={Film}
          title="暂无片段"
          hint="创建一个片段并设置起止时间，然后用 FFmpeg 渲染输出真实视频。"
          action={(
            <button className="mui-btn mui-btn-primary" onClick={() => { setShowCreate(true); setEditingClip(null); }}>
              <Plus size={13} /> 创建第一个片段
            </button>
          )}
        />
      )}

      {clips.length > 0 && (
        <Panel>
          <PanelHead title="片段列表" icon={Film} meta={`共 ${clips.length} 个`} />
          <div className="mui-table-wrap !border-0">
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>素材</th>
                  <th>时间范围</th>
                  <th>时长</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {clips.map((c) => (
                  <tr key={c.id}>
                    <td>{c.name || "（未命名）"}</td>
                    <td>{getAssetName(c.asset_id)}</td>
                    <td>{msToTimecode(c.start_ms)} → {msToTimecode(c.end_ms)}</td>
                    <td>{((c.end_ms - c.start_ms) / 1000).toFixed(1)}s</td>
                    <td><StatusBadge status={c.status} /></td>
                    <td>
                      <div className="flex gap-0.5">
                        <button
                          className="mui-icon-btn !w-7 !h-7"
                          onClick={() => {
                            setEditingClip(c);
                            setShowCreate(false);
                            setStartSec((c.start_ms / 1000).toString());
                            setEndSec((c.end_ms / 1000).toString());
                          }}
                          title="编辑时间"
                          aria-label={`编辑片段 ${c.name || "未命名"}`}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="mui-icon-btn !w-7 !h-7"
                          style={{ color: "var(--color-error)" }}
                          onClick={() => requestDelete(c.id)} data-testid="clip-delete"
                          title="删除片段"
                          aria-label={`删除片段 ${c.name || "未命名"}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {deleteConfirm && (
        <ConfirmDialog
          open
          onCancel={() => { if (!deleteBusy) setDeleteConfirm(null); }}
          onConfirm={() => void handleDelete(deleteConfirm.clipId)}
          busy={deleteBusy}
          title="删除片段"
          confirmLabel="删除片段"
          busyLabel="删除中…"
          description={<>确定删除片段「{deleteConfirm.name}」吗？片段记录将被移除，已渲染的输出文件不会被删除。该操作无法撤销。</>}
        />
      )}
    </div>
  );
}