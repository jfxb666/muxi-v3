// 首次制作引导（A-06）：可关闭的步骤清单 + 页面内行动入口。
// 每一步的完成状态都从项目真实统计（overviews）推导；教学可关闭/跳过，
// 但不能绕过任何业务门禁（组合编排、QA、批准、导出的门禁仍由业务逻辑执行）。
// 关闭状态按项目存放在 localStorage，与业务进度完全分开存储。
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronDown, ChevronUp, Circle, X } from "lucide-react";
import { buildGuideSteps, type StageOverview } from "../lib/next-step";

export function FirstRunGuide({
  projectId,
  overview,
}: {
  projectId: string;
  overview: StageOverview;
}) {
  const navigate = useNavigate();
  const storageKey = `muxi.first-run-guide.dismissed.${projectId}`;
  // 关闭状态按项目持久化在 localStorage，与业务进度分开存储；关闭后本卡立即消失，刷新后仍关闭。
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey) === "1"; }
    catch { return false; }
  });
  const [collapsed, setCollapsed] = useState(false);
  if (dismissed) return null;

  const steps = buildGuideSteps(overview);
  const doneCount = steps.filter((step) => step.state === "done").length;
  const allDone = doneCount === steps.length;

  const dismiss = () => {
    try { localStorage.setItem(storageKey, "1"); }
    catch { /* dismissal still applies to this session */ }
    setDismissed(true);
  };

  return (
    <div className="mui-card-flat mb-4 px-4 py-3" data-testid="first-run-guide">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="mui-eyebrow mb-1">首次制作引导 · {doneCount}/{steps.length} 完成</div>
          <div className="text-[12.5px]" style={{ color: "var(--color-text)" }}>
            当前项目的制作路线：完成标志全部来自真实项目数据。
          </div>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            className="mui-icon-btn !w-7 !h-7"
            data-testid="first-run-guide-toggle"
            aria-label="折叠或展开引导清单"
            aria-expanded={!collapsed}
            title={collapsed ? "展开" : "折叠"}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <button
            className="mui-icon-btn !w-7 !h-7"
            data-testid="first-run-guide-dismiss"
            aria-label="不再显示首次制作引导"
            title="不再显示"
            onClick={dismiss}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!collapsed && (
      <ol className="mt-3 space-y-1.5" data-guide-steps>
        {steps.map((step) => {
          const stateColor =
            step.state === "done" ? "var(--color-mint)"
              : step.state === "active" ? "var(--color-primary)"
                : step.state === "optional" ? "var(--color-text-dim)"
                  : "rgba(94,100,114,0.8)";
          return (
            <li key={step.key}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2"
              style={{
                background: step.state === "active" ? "var(--workspace-tint)" : "var(--glass-bg-soft)",
                border: `1px solid ${step.state === "active" ? "var(--workspace-border)" : "var(--color-border)"}`,
              }}
              data-testid={`guide-step-${step.key}`}
              data-state={step.state}
            >
              <span className="flex-shrink-0 w-[18px] h-[18px] rounded-full grid place-items-center"
                style={{
                  background: step.state === "done" ? "rgba(163,194,85,0.14)" : "rgba(20,17,12,0.5)",
                  border: `1px solid ${stateColor}`,
                  color: stateColor,
                }}
                aria-hidden="true"
              >
                {step.state === "done" ? <Check size={11} /> : <Circle size={8} fill={step.state === "active" ? stateColor : "transparent"} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] font-medium flex items-center gap-1.5 flex-wrap" style={{ color: step.state === "done" ? "var(--color-mint)" : "var(--color-text)" }}>
                  {step.title}
                  {step.optional && step.state !== "done" && <span className="mui-chip !text-[9px]">可选</span>}
                  {step.state === "active" && <span className="mui-chip mui-chip-primary !text-[9px]">当前步骤</span>}
                </div>
                <div className="text-[10px] mt-0.5 leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
                  {step.description}
                </div>
              </div>
              {!step.optional && step.route && step.state !== "done" && (
                <button
                  className="mui-btn !px-2.5 !py-1 !text-[10.5px] flex-shrink-0"
                  data-testid={`guide-step-action-${step.key}`}
                  onClick={() => navigate(`/project/${projectId}/${step.route}`)}
                >
                  {step.routeLabel}
                </button>
              )}
              {!step.optional && step.route && step.state === "done" && (
                <button
                  className="mui-btn mui-btn-ghost !px-2.5 !py-1 !text-[10.5px] flex-shrink-0"
                  title="回看该步骤说明"
                  onClick={() => navigate(`/project/${projectId}/${step.route}`)}
                >
                  回看
                </button>
              )}
              {step.optional && step.state !== "done" && (
                <span className="text-[10px] flex-shrink-0" style={{ color: "var(--color-text-dim)" }}>
                  可跳过
                </span>
              )}
            </li>
          );
        })}
      </ol>
      )}
      {allDone && (
        <div className="text-[11px] mt-2" style={{ color: "var(--color-mint)" }}>
          这条生产链已经全部走通。
        </div>
      )}
    </div>
  );
}
