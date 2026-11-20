import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, FolderOpen, Pencil, Plus, RefreshCw, Settings, Sparkles, Trash2, XCircle } from "lucide-react";
import { OnboardingWizard } from "../components/OnboardingWizard";

interface Project {
  id: string;
  name: string;
  root_path: string;
  rights_confirmed_at: string | null;
  rights_scope: string;
  created_at: string;
  updated_at: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface SystemHealth {
  appVersion: string;
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  whisper: { available: boolean; version: string | null };
}

const ONBOARDING_KEY = "muxi.onboarding.completed";

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [rightsScope, setRightsScope] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);
  const [onboardingDone, setOnboardingDone] = useState(() => localStorage.getItem(ONBOARDING_KEY) === "1");
  const navigate = useNavigate();

  const load = async () => {
    const res = (await window.muxi.projects.list()) as IpcResult;
    if (res.ok) setProjects((res.data as Project[]) || []);
    else setError(res.error || "加载失败");
    setLoaded(true);
  };

  const loadHealth = async () => {
    setCheckingHealth(true);
    const res = (await window.muxi.system.health()) as IpcResult;
    setCheckingHealth(false);
    if (res.ok) setHealth(res.data as SystemHealth);
    else setError(res.error || "系统检查失败");
  };

  useEffect(() => { load(); loadHealth(); }, []);

  const handleCreate = async () => {
    setError(null);
    if (!name.trim()) { setError("请填写项目名称"); return; }
    if (!rootPath) { setError("请选择工作目录"); return; }
    if (!rightsConfirmed) { setError("请确认素材授权声明"); return; }
    const res = (await window.muxi.projects.create({
      name: name.trim(),
      rootPath,
      rightsConfirmed: true,
      rightsScope: rightsScope.trim() || undefined,
    })) as IpcResult;
    if (res.ok) {
      setShowCreate(false);
      setName("");
      setRootPath("");
      setRightsConfirmed(false);
      setRightsScope("");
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

  const handleCreateSample = async () => {
    setCreatingSample(true);
    setError(null);
    const res = (await window.muxi.projects.createSample()) as IpcResult;
    setCreatingSample(false);
    if (!res.ok) {
      setError(res.error || "创建样例项目失败");
      return;
    }
    const project = (res.data as { project?: { id: string } } | undefined)?.project;
    if (project?.id) navigate(`/project/${project.id}/assets`);
    else load();
  };

  const toolsReady = !!health && health.ffmpeg.available && health.ffprobe.available;

  const finishOnboarding = (action: "sample" | "project" | "skip") => {
    localStorage.setItem(ONBOARDING_KEY, "1");
    sessionStorage.removeItem("muxi.onboarding.step");
    setOnboardingDone(true);
    if (action === "project") setShowCreate(true);
    if (action === "sample") handleCreateSample();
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
          {health && (!health.ffmpeg.available || !health.ffprobe.available) && (
            <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-warning)", color: "#2a1b05" }}>
              媒体工具未就绪。请安装 FFmpeg/FFprobe，或通过 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 指定路径。
            </div>
          )}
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
          <div className="p-3 rounded space-y-2" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <label className="flex items-start gap-2 text-xs cursor-pointer" style={{ color: "var(--color-text-muted)" }}>
              <input type="checkbox" className="mt-0.5" checked={rightsConfirmed} onChange={(e) => setRightsConfirmed(e.target.checked)} />
              <span>我确认拥有该项目素材的版权，或已获得必要的剪辑、改编和发布授权。该声明会记录确认时间，但不替代正式法律授权文件。</span>
            </label>
            <input className="w-full px-3 py-2 rounded text-xs" value={rightsScope}
              onChange={(e) => setRightsScope(e.target.value)}
              placeholder="授权范围 / 来源备注（可选，例如：自制短剧，拥有完整版权）"
              style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }} />
          </div>
          <div className="flex gap-2 justify-end">
            <button className="px-4 py-2 rounded text-sm" onClick={() => setShowCreate(false)}
              style={{ color: "var(--color-text-muted)" }}>
              取消
            </button>
            <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
              onClick={handleCreate} disabled={!rightsConfirmed || (!!health && (!health.ffmpeg.available || !health.ffprobe.available))}>
              创建
            </button>
          </div>
        </div>
      )}

      {!loaded ? (
        <div className="text-center py-16 text-sm" style={{ color: "var(--color-text-muted)" }}>加载中…</div>
      ) : projects.length === 0 && !onboardingDone ? (
        <OnboardingWizard
          health={health}
          checkingHealth={checkingHealth}
          toolsReady={toolsReady}
          creatingSample={creatingSample}
          onRecheck={loadHealth}
          onOpenSettings={() => navigate("/settings")}
          onFinish={finishOnboarding}
        />
      ) : projects.length === 0 ? (
        <div className="max-w-2xl mx-auto py-10">
          <div className="p-6 rounded-xl" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <div className="flex items-center gap-2 mb-2">
              <Sparkles size={18} style={{ color: "var(--color-primary)" }} />
              <h2 className="text-lg font-semibold">首次启动</h2>
            </div>
            <p className="text-sm mb-5" style={{ color: "var(--color-text-muted)" }}>
              先确认本地媒体工具，再创建项目。AI Provider 可以稍后配置，手工剪辑不依赖云端模型。
            </p>

            <div className="space-y-2 mb-5">
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2">
                  {health?.ffmpeg.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-error)" }} />}
                  FFmpeg
                </span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  {checkingHealth ? "检测中…" : health?.ffmpeg.available ? (health.ffmpeg.version || "可用") : "未找到"}
                </span>
              </div>
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2">
                  {health?.ffprobe.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-error)" }} />}
                  FFprobe
                </span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  {checkingHealth ? "检测中…" : health?.ffprobe.available ? (health.ffprobe.version || "可用") : "未找到"}
                </span>
              </div>
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2">
                  {health?.whisper.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-text-muted)" }} />}
                  本地 ASR（Whisper）
                </span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  {checkingHealth ? "检测中…" : health?.whisper.available ? (health.whisper.version || "可用") : "未安装（可选）"}
                </span>
              </div>
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2"><FolderOpen size={15} /> 工作目录</span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>创建项目时选择</span>
              </div>
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2"><Sparkles size={15} /> AI Provider</span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>可选</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }}
                onClick={() => setShowCreate(true)} disabled={!!health && (!health.ffmpeg.available || !health.ffprobe.available)}>
                <Plus size={15} /> 创建第一个项目
              </button>
              <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm"
                style={{ border: "1px solid var(--color-primary)", color: "var(--color-primary)" }}
                onClick={handleCreateSample}
                disabled={creatingSample || (!!health && (!health.ffmpeg.available || !health.ffprobe.available))}>
                <Sparkles size={15} /> {creatingSample ? "生成样例中…" : "创建样例项目"}
              </button>
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                onClick={loadHealth} disabled={checkingHealth}>
                <RefreshCw size={14} /> 重新检测
              </button>
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                onClick={() => navigate("/settings")}>
                <Settings size={14} /> 配置 AI
              </button>
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                data-testid="reopen-onboarding"
                onClick={() => { setOnboardingDone(false); }}>
                <Sparkles size={14} /> 重新打开向导
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-3">
          {projects.map((p) => (
            <div
              key={p.id}
              data-testid="project-card"
              className="flex items-center justify-between px-4 py-3 rounded-lg cursor-pointer hover:opacity-90"
              style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}
              onClick={() => navigate(`/project/${p.id}/assets`)}
            >
              <div>
                <div className="font-medium">{p.name}</div>
                <div className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                  {p.root_path}
                </div>
                <div className="text-[11px] mt-1" style={{ color: p.rights_confirmed_at ? "var(--color-mint)" : "var(--color-warning)" }}>
                  {p.rights_confirmed_at ? `授权已确认 · ${p.rights_confirmed_at.slice(0, 16)}` : "未记录素材授权"}
                  {p.rights_scope ? ` · ${p.rights_scope}` : ""}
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
