import { AlertTriangle, Check, Clapperboard, Home, Layers, SlidersHorizontal, X, Zap } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { WorkflowStepId, WorkflowType, WorkflowView } from "@shared/workflow-state";
import { GateBlockerBanner, type GateIssue } from "./GateBlockerBanner";

export interface WorkflowProjectHeaderProps {
  workflow: WorkflowType;
  projectName?: string;
  subtitle?: string;
  /** 审片和交付工作区已有自己的一级标题。 */
  compact?: boolean;
  /** Place the stage rail and mode switch here, in keyboard navigation order. */
  children?: ReactNode;
}

export function WorkflowProjectHeader({
  workflow, projectName, subtitle, compact, children,
}: WorkflowProjectHeaderProps) {
  const mashup = workflow === "mashup";
  const Icon = mashup ? Layers : Clapperboard;

  return (
    <header className="ios-card ios-no-drag muxi-page-header [overflow-wrap:anywhere]" data-flow={workflow}>
      <div className="flex-[1_1_200px]">
        <div className={`muxi-eyebrow${mashup ? " muxi-eyebrow-purple" : ""}`}>
          <Icon size={14} aria-hidden="true" />{mashup ? "多源混剪" : "短剧切片"}
        </div>
        {compact
          ? <p className="mt-1 text-[14px] font-semibold">{projectName?.trim() || "新建项目"}</p>
          : <h1 className="muxi-page-title mt-1">{projectName?.trim() || "新建项目"}</h1>}
        {subtitle && <p className="muxi-page-subtitle">{subtitle}</p>}
      </div>
      {children}
    </header>
  );
}

/** Moving focus should never navigate away from a partially edited stage. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const index = buttons.findIndex((button) => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const offset = event.key === "ArrowLeft" ? -1 : 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + offset + buttons.length) % buttons.length;
  buttons[next].focus();
}

export interface WorkflowStage {
  id: WorkflowStepId;
  label: string;
  done?: boolean;
  disabledReason?: string;
}

export interface WorkflowStageRailProps {
  current: WorkflowStage["id"];
  stages: readonly WorkflowStage[];
  onChange: (next: WorkflowStage["id"]) => void;
}

export function WorkflowStageRail({ current, stages, onChange }: WorkflowStageRailProps) {
  const railId = useId();
  return (
    <nav
      aria-label="工作流步骤"
      className="min-w-0 flex-[2_1_350px] text-[12px] [overflow-wrap:anywhere]"
      onKeyDown={moveFocus}
    >
      <ol className="flex flex-wrap gap-2">
        {stages.map(({ id, label, done, disabledReason }) => {
          const active = current === id;
          const hintId = disabledReason ? `${railId}-${id}` : undefined;
          return (
            <li key={id} className="min-w-0 flex-[1_1_96px] text-center">
              <button
                type="button"
                aria-current={active ? "step" : undefined}
                disabled={Boolean(disabledReason)}
                aria-describedby={hintId}
                className={`${active ? "ios-btn-tinted" : "ios-btn-glass"} ios-press inline-flex w-full items-center justify-center gap-1.5 px-2 py-1.5 font-semibold`}
                style={disabledReason ? { color: "var(--ios-label-2)", borderStyle: "dashed" } : undefined}
                onClick={() => onChange(id)}
              >
                <span className="sr-only">第 {id} 步{done && "，已完成"}，</span>
                <span
                  aria-hidden="true"
                  className="step-index shrink-0"
                  data-done={done && !active}
                  style={active ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" } : undefined}
                >
                  {done && !active ? <Check size={13} strokeWidth={3} /> : id}
                </span>
                <span className={active ? "underline underline-offset-4" : undefined}>{label}</span>
              </button>
              {disabledReason && (
                  <p id={hintId} className="mt-1 text-[color:var(--ios-label-2)]">{disabledReason}</p>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export interface WorkflowShellProps {
  activeView: WorkflowView;
  step: WorkflowStepId;
  projectName?: string;
  inspected: boolean;
  hasSession: boolean;
  onStepChange: (step: WorkflowStepId) => void;
  onHome: () => void;
  errorBanner?: string | null;
  onClearError: () => void;
  notices?: readonly GateIssue[];
  children?: ReactNode;
  tasks?: ReactNode;
}

/** 导航只控制用户正在看的步骤。已有方案始终可以打开交付页查看预检。 */
export function WorkflowShell({
  activeView, step, projectName, inspected, hasSession, onStepChange, onHome,
  errorBanner, onClearError, notices, children, tasks,
}: WorkflowShellProps) {
  const mainRef = useRef<HTMLElement>(null);
  const current = activeView === "home" ? 0 : step;
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    const heading = main.querySelector("h1");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [activeView, current]);

  const mashup = activeView === "mashup";
  const stages: WorkflowStage[] = [
    { id: 1, label: mashup ? "混剪素材" : "放入素材", done: inspected || hasSession },
    {
      id: 2, label: mashup ? "矩阵体检" : "预览微调", done: hasSession && step === 3,
      disabledReason: hasSession ? undefined : "生成方案后可审片",
    },
    { id: 3, label: "剪映/导出", disabledReason: hasSession ? undefined : "生成方案后可交付" },
  ];
  return (
    <>
      <main ref={mainRef} className="flex-1 min-h-0 overflow-y-auto ios-scroll">
        <div className="muxi-page-shell space-y-5">
          {activeView !== "home" && (
            <WorkflowProjectHeader
              workflow={activeView} projectName={projectName} compact={step !== 1}
              subtitle={step === 1 && hasSession ? "已有方案，可返回审片" : undefined}
            >
              <WorkflowStageRail
                current={step} stages={stages}
                onChange={(next) => { if (next === 1 || hasSession) onStepChange(next); }}
              />
              <button
                type="button" onClick={onHome} className="muxi-pill-action ios-press px-3 py-2 text-[12px]"
                title="返回首页，保留当前项目和步骤"
              >
                <Home size={14} aria-hidden="true" />首页
              </button>
            </WorkflowProjectHeader>
          )}
          {errorBanner && (
            <div
              className="flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-[12.5px] ios-page-enter"
              style={{ background: "var(--ios-red-tint)", borderColor: "var(--ios-red-border)", color: "var(--ios-red-text)" }}
            >
              <div role="alert" className="flex min-w-0 items-center gap-2 select-text [overflow-wrap:anywhere]">
                <AlertTriangle size={15} aria-hidden="true" className="shrink-0" />
                <span>{errorBanner}</span>
              </div>
              <button type="button" onClick={onClearError} className="rounded-full p-2 hover:bg-black/5" aria-label="关闭错误提示">
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {notices && <GateBlockerBanner issues={notices} />}
          {children}
        </div>
      </main>
      {tasks}
    </>
  );
}

export type ProductionMode = "quick" | "pro";
const modePreference = "muxi.ui.step1.mode";

export function readStep1Mode(): ProductionMode {
  try {
    return localStorage.getItem(modePreference) === "pro" ? "pro" : "quick";
  } catch {
    return "quick";
  }
}

export function saveStep1Mode(mode: ProductionMode) {
  try {
    localStorage.setItem(modePreference, mode);
  } catch {
    // 无权访问存储时仍允许在当前表单切换。
  }
}

export function useStep1Mode(): ProductionModeSwitchProps {
  const [value, setValue] = useState(readStep1Mode);
  return {
    value,
    onChange(next) {
      setValue(next);
      saveStep1Mode(next);
    },
  };
}

export function resolveStep1Visibility(mode: ProductionMode = "quick") {
  return { advancedOpen: mode === "pro" };
}

/** 保持同一棵表单子树，模式仅改变原生折叠区的展开状态。 */
export function Step1AdvancedSettings({
  mode, summary, children,
}: { mode: ProductionMode; summary?: string; children?: ReactNode }) {
  return (
    <details className="min-w-0" open={resolveStep1Visibility(mode).advancedOpen}>
      <summary className="ios-card ios-press cursor-pointer px-5 py-3 text-[13px] font-semibold">
        高级设置
        {summary && <span className="ml-3 text-[12px] font-normal text-[color:var(--ios-label-2)] [overflow-wrap:anywhere]">{summary}</span>}
      </summary>
      <div className="mt-3 space-y-4">{children}</div>
    </details>
  );
}

export interface ProductionModeSwitchProps {
  value: ProductionMode;
  onChange: (next: ProductionMode) => void;
}

const modes = [
  { value: "quick", label: "快速模式", Icon: Zap },
  { value: "pro", label: "专业模式", Icon: SlidersHorizontal },
] as const;

export function ProductionModeSwitch({ value, onChange }: ProductionModeSwitchProps) {
  const descriptionId = useId();
  return (
    <div className="min-w-0 text-[12px]">
      <div
        role="group" aria-label="生产模式" aria-describedby={descriptionId}
        onKeyDown={moveFocus}
        className="segment-control flex flex-wrap gap-1 bg-[var(--ios-segment-track)] p-1"
      >
        {modes.map(({ value: mode, label, Icon }) => (
          <button
            type="button"
            key={mode}
            aria-pressed={value === mode}
            className="ios-press inline-flex flex-auto items-center justify-center gap-1.5 py-1.5 font-semibold"
            style={value === mode ? {
              background: "var(--ios-segment-thumb)", boxShadow: "var(--ios-segment-shadow)",
            } : { color: "var(--ios-label-2)" }}
            onClick={() => onChange(mode)}
          >
            <Icon size={14} aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      <p id={descriptionId} role="status" className="mt-1 text-center text-[color:var(--ios-label-2)]">
        {value === "quick" ? "默认使用推荐参数，保留已调整的设置" : "展开高级设置，按需调整排片参数"}
      </p>
    </div>
  );
}
