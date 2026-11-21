// 首次制作引导（A-06）：可关闭的步骤清单 + 页面内行动入口。
// 每一步的完成状态都从项目真实统计（overviews）推导；教学可关闭/跳过，
// 但不能绕过任何业务门禁（组合编排、QA、批准、导出的门禁仍由业务逻辑执行）。
// 关闭状态按项目存放在 localStorage，与业务进度完全分开存储。
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronDown, ChevronUp, Circle, X } from "lucide-react";
import type { StageOverview } from "../lib/next-step";

type StepState = "done" | "active" | "pending" | "optional";

interface GuideStep {
  key: string;
  title: string;
  description: string;
  state: StepState;
  route?: string;
  routeLabel?: string;
  optional?: boolean;
}

export function buildGuideSteps(overview: StageOverview): GuideStep[] {
  const done = {
    assets: overview.asset_count > 0,
    localAnalysis: overview.analyzed_count > 0,
    candidates: overview.pending_candidates + overview.approved_candidates > 0,
    review: overview.approved_candidates > 0,
    render: overview.completed_renders > 0,
    export: overview.export_count > 0,
  };
  const steps: Array<{ key: string; title: string; description: string; optional?: boolean; doneFlag?: boolean; route?: string; routeLabel?: string }> = [
    {
      key: "create",
      title: "创建项目",
      description: "选择工作目录并确认素材授权；创建后会自动扫描。",
      doneFlag: true,
    },
    {
      key: "assets",
      title: "扫描 / 导入素材",
      description: "素材管理页扫描项目目录，或导入单个视频。",
      doneFlag: done.assets,
      route: "assets",
      routeLabel: "去素材管理",
    },
    {
      key: "local-analysis",
      title: "本地识别（场景切分 + 转写）",
      description: "AI 识别页执行本地场景切分与对白转写；未安装 ASR 时该阶段自动跳过。",
      doneFlag: done.localAnalysis,
      route: "analysis",
      routeLabel: "去 AI 识别",
    },
    {
      key: "cloud-analysis",
      title: "云端分析生成候选（可选）",
      description: "需要已配置并测试过的 Provider；也可以改用剪辑片段页的手工片段路径。",
      optional: true,
      doneFlag: done.candidates,
      route: "analysis",
      routeLabel: "去 AI 识别",
    },
    {
      key: "review",
      title: "审核高光候选",
      description: "逐条核对证据后保留候选；保留的候选才能进入组合。",
      doneFlag: done.review,
      route: "candidates",
      routeLabel: "去高光审核",
    },
    {
      key: "render",
      title: "组合编排并渲染",
      description: "片段加入时间线、校验通过后启动渲染；QA 在任务中心查看。",
      doneFlag: done.render,
      route: "composition",
      routeLabel: "去组合编排",
    },
    {
      key: "export",
      title: "批准并导出",
      description: "QA 与人工批准满足后，在导出成片页完成交付并核对 SHA-256 记录。",
      doneFlag: done.export,
      route: "export",
      routeLabel: "去导出成片",
    },
  ];

  // 当前活跃步骤 = 第一个未完成的必需步骤；可选步骤未完成时标注「可选」，不算阻塞。
  let activeAssigned = false;
  return steps.map((step) => {
    if (step.doneFlag) return { ...step, state: "done" as const };
    if (!activeAssigned && !step.optional) {
      activeAssigned = true;
      return { ...step, state: "active" as const };
    }
    if (!activeAssigned && step.optional) {
      return { ...step, state: "optional" as const };
    }
    return { ...step, state: "pending" as const };
  });
}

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
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(storageKey) === "1");
  const [collapsed, setCollapsed] = useState(false);
  if (dismissed) return null;

  const steps = buildGuideSteps(overview);
  const doneCount = steps.filter((step) => step.state === "done").length;
  const allDone = doneCount === steps.length;

  const dismiss = () => {
    localStorage.setItem(storageKey, "1");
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
                  : "rgba(85,77,132,0.8)";
          return (
            <li key={step.key}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2"
              style={{
                background: step.state === "active" ? "rgba(163,91,255,0.08)" : "rgba(8,8,25,0.3)",
                border: `1px solid ${step.state === "active" ? "rgba(163,91,255,0.35)" : "rgba(55,49,95,0.45)"}`,
              }}
              data-testid={`guide-step-${step.key}`}
              data-state={step.state}
            >
              <span className="flex-shrink-0 w-[18px] h-[18px] rounded-full grid place-items-center"
                style={{
                  background: step.state === "done" ? "rgba(39,215,170,0.14)" : "rgba(8,8,24,0.5)",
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
