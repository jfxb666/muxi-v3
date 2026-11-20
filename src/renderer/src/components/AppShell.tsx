import { NavLink, useNavigate, useParams, Outlet } from "react-router-dom";
import { FolderOpen, Film, Scissors, MonitorPlay, Settings, HardDrive, Sparkles, Star, Layers, Boxes, BarChart3, ListChecks } from "lucide-react";
import { useEffect, useState } from "react";

const navItems = [
  { to: "/projects", label: "项目总览", icon: FolderOpen },
  { to: "/project/:projectId/assets", label: "素材管理", icon: Film },
  { to: "/project/:projectId/analysis", label: "AI 识别", icon: Sparkles },
  { to: "/project/:projectId/candidates", label: "高光审核", icon: Star },
  { to: "/project/:projectId/batches", label: "批量生产", icon: Boxes },
  { to: "/project/:projectId/composition", label: "组合编排", icon: Layers },
  { to: "/project/:projectId/clips", label: "剪辑片段", icon: Scissors },
  { to: "/project/:projectId/renders", label: "渲染任务", icon: MonitorPlay },
  { to: "/project/:projectId/tasks", label: "任务中心", icon: ListChecks },
  { to: "/project/:projectId/reports", label: "批次报告", icon: BarChart3 },
  { to: "/settings", label: "设置", icon: Settings },
];

export function AppShell() {
  const params = useParams();
  const navigate = useNavigate();
  const [projectName, setProjectName] = useState<string>("");
  const [rightsMissing, setRightsMissing] = useState(false);
  const projectId = params.projectId;

  useEffect(() => {
    if (!projectId) {
      setProjectName("");
      setRightsMissing(false);
      return;
    }
    window.muxi.projects.get({ projectId }).then((res) => {
      const r = res as { ok: boolean; data?: { name: string; rights_confirmed_at: string | null }; error?: string };
      if (r.ok && r.data) {
        setProjectName(r.data.name);
        setRightsMissing(!r.data.rights_confirmed_at);
      } else {
        setProjectName("项目加载失败");
        setRightsMissing(false);
      }
    });
  }, [projectId]);

  return (
    <div className="flex h-screen" style={{ background: "var(--color-bg)" }}>
      <aside
        className="w-56 flex-shrink-0 flex flex-col border-r"
        style={{ background: "var(--color-surface)", borderColor: "var(--color-border)" }}
      >
        <div className="px-4 py-4 text-lg font-bold" style={{ color: "var(--color-primary)" }}>
          MUXI
        </div>
        <nav className="flex-1 px-2 space-y-1">
          {navItems.map((item) => {
            const to = item.to.replace(":projectId", projectId || "_");
            const needsProject = item.to.includes(":projectId");
            const disabled = needsProject && !projectId;
            return (
              <NavLink
                key={item.to}
                to={disabled ? "/projects" : to}
                onClick={(e) => { if (disabled) e.preventDefault(); }}
                className={({ isActive }) =>
                  `flex items-center gap-2 px-3 py-2 rounded-md text-sm ${isActive ? "font-semibold" : ""} ${disabled ? "opacity-40 cursor-not-allowed" : "hover:bg-[var(--color-surface-raised)]"}`
                }
                style={({ isActive }) => ({
                  background: isActive ? "var(--color-surface-raised)" : undefined,
                  color: isActive ? "var(--color-primary)" : "var(--color-text-muted)",
                })}
              >
                <item.icon size={16} />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div className="px-4 py-3 text-xs" style={{ color: "var(--color-text-muted)" }}>
          <div className="flex items-center gap-1">
            <HardDrive size={12} />
            本机运行 · 素材不上传
          </div>
        </div>
      </aside>
      <div className="flex-1 flex flex-col overflow-hidden">
        <header
          className="h-12 flex items-center px-4 border-b flex-shrink-0"
          style={{ background: "var(--color-surface)", borderColor: "var(--color-border)" }}
        >
          <span className="text-sm font-medium" style={{ color: "var(--color-text)" }}>
            {projectName ? `项目：${projectName}` : "未选择项目"}
          </span>
          {rightsMissing && (
            <span className="ml-3 text-xs px-2 py-1 rounded" style={{ background: "var(--color-warning)", color: "#2a1b05" }}>
              历史项目未记录素材授权
            </span>
          )}
          {!projectId && (
            <button
              className="ml-4 text-xs px-3 py-1 rounded"
              style={{ background: "var(--color-primary-strong)", color: "white" }}
              onClick={() => navigate("/projects")}
            >
              选择项目
            </button>
          )}
        </header>
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
