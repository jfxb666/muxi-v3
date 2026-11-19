import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Trash2, Pencil } from "lucide-react";

interface Project {
  id: string;
  name: string;
  root_path: string;
  created_at: string;
  updated_at: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const load = async () => {
    const res = (await window.muxi.projects.list()) as IpcResult;
    if (res.ok) setProjects((res.data as Project[]) || []);
    else setError(res.error || "加载失败");
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    setError(null);
    if (!name.trim()) { setError("请填写项目名称"); return; }
    if (!rootPath) { setError("请选择工作目录"); return; }
    const res = (await window.muxi.projects.create({ name: name.trim(), rootPath })) as IpcResult;
    if (res.ok) {
      setShowCreate(false);
      setName("");
      setRootPath("");
      load();
    } else {
      setError(res.error || "创建失败");
    }
  };

  const handleDelete = async (projectId: string, projectName: string) => {
    if (!window.confirm(`确定删除项目 "${projectName}" 吗？项目下的素材引用和片段将一并删除（不会删除源文件）。`)) return;
    const res = (await window.muxi.projects.delete({ projectId })) as IpcResult;
    if (res.ok) load();
    else setError(res.error || "删除失败");
  };

  const selectDirectory = async () => {
    const res = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (res.ok && res.data) setRootPath(res.data as string);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold">项目总览</h1>
        <button
          className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white"
          style={{ background: "var(--color-primary-strong)" }}
          onClick={() => setShowCreate(true)}
        >
          <Plus size={16} /> 新建项目
        </button>
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>
          {error}
        </div>
      )}

      {showCreate && (
        <div className="mb-6 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
          <div>
            <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>项目名称</label>
            <input
              className="w-full px-3 py-2 rounded text-sm outline-none"
              style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：夜色短剧"
            />
          </div>
          <div>
            <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>工作目录</label>
            <div className="flex gap-2">
              <input
                className="flex-1 px-3 py-2 rounded text-sm outline-none"
                style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="选择本地目录"
                readOnly
              />
              <button
                className="px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-border)", color: "var(--color-text)" }}
                onClick={selectDirectory}
              >
                浏览
              </button>
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button className="px-4 py-2 rounded text-sm" onClick={() => setShowCreate(false)}
              style={{ color: "var(--color-text-muted)" }}>
              取消
            </button>
            <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
              onClick={handleCreate}>
              创建
            </button>
          </div>
        </div>
      )}

      {projects.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">还没有项目</p>
          <p className="text-sm">点击右上角「新建项目」开始你的第一条短剧生产链路。</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {projects.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between px-4 py-3 rounded-lg cursor-pointer hover:opacity-90"
              style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}
              onClick={() => navigate(`/project/${p.id}/assets`)}
            >
              <div>
                <div className="font-medium">{p.name}</div>
                <div className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                  {p.root_path}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  className="p-1.5 rounded hover:bg-[var(--color-surface-raised)]"
                  style={{ color: "var(--color-text-muted)" }}
                  onClick={(e) => { e.stopPropagation(); navigate(`/project/${p.id}/assets`); }}
                  title="打开项目"
                >
                  <Pencil size={14} />
                </button>
                <button
                  className="p-1.5 rounded hover:bg-[var(--color-surface-raised)]"
                  style={{ color: "var(--color-error)" }}
                  onClick={(e) => { e.stopPropagation(); handleDelete(p.id, p.name); }}
                  title="删除项目"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
