import { AlertTriangle, ArrowRight, Info, ShieldAlert, Wrench } from "lucide-react";
import { useId } from "react";
import type { EnvironmentStatusDto } from "@shared/duanju-ipc";
import type { WorkflowType } from "@shared/workflow-state";

export interface DisabledReasonHintProps {
  /** Pass the same id to the disabled control's aria-describedby. */
  id: string;
  reason?: string | null;
}

export function DisabledReasonHint({ id, reason }: DisabledReasonHintProps) {
  if (!reason) return null;
  return (
    <span id={id} className="inline-flex min-w-0 items-center gap-1 text-[12px] text-[color:var(--ios-label-2)] [overflow-wrap:anywhere]">
      <Info size={13} aria-hidden="true" className="shrink-0" />{reason}
    </span>
  );
}

export interface GateIssue {
  code: string;
  severity: "info" | "warning" | "blocker";
  reason: string;
  affectedCount?: number;
  action?: {
    kind?: "fix" | "navigate";
    label: string;
    onClick: () => void;
    disabledReason?: string;
  };
}

export interface GateBlockerBannerProps {
  issues: GateIssue | readonly GateIssue[];
  /** 可用于将禁用按钮关联到始终可见的第一条原因。 */
  reasonId?: string;
}

interface Step1GateInput {
  workflow: WorkflowType;
  sourceDir: string;
  enableTemplate?: boolean;
  templatePngPath?: string;
  enableOutro?: boolean;
  outroPaths?: readonly string[];
  env: Pick<EnvironmentStatusDto, "ffmpegAvailable" | "ffprobeAvailable" | "ocrAvailable" | "whisperAvailable"> | null;
  skipSubtitles?: boolean;
  busyLabel?: string | null;
  onPickSource?: () => void;
  onShowTemplate?: () => void;
  onShowOutro?: () => void;
  onOpenEnvSetup?: () => void;
}

/** 只读取当前输入和已有环境快照，修复动作由调用方提供。 */
export function buildStep1Issues(input: Step1GateInput): GateIssue[] {
  const issues: GateIssue[] = [];
  const add = (code: string, reason: string, label: string, onClick?: () => void) => {
    issues.push({ code, reason, severity: "blocker", action: onClick ? { label, onClick, kind: "fix" } : undefined });
  };
  if (input.busyLabel) add("task_busy", input.busyLabel, "");
  if (!input.sourceDir.trim()) {
    add("source_missing", input.workflow === "series" ? "请先选择短剧分集原片目录" : "请先选择同剧素材目录",
      "选择素材目录", input.onPickSource);
  }
  if (input.enableTemplate && !input.templatePngPath?.trim()) {
    add("template_missing", "已开启模板叠加，请选择 PNG 模板或关闭叠加", "设置模板", input.onShowTemplate);
  }
  if (input.enableOutro && !input.outroPaths?.some((path) => path.trim())) {
    add("outro_missing", "已开启片尾，请选择片尾素材或关闭片尾", "设置片尾", input.onShowOutro);
  }
  return issues.concat(buildEnvironmentIssues(input));
}

export function buildEnvironmentIssues({
  env, onOpenEnvSetup, skipSubtitles,
}: Pick<Step1GateInput, "env" | "onOpenEnvSetup" | "skipSubtitles">): GateIssue[] {
  const issues: GateIssue[] = [];
  const add = (code: string, reason: string, severity: GateIssue["severity"] = "blocker") => {
    issues.push({
      code, reason, severity,
      action: onOpenEnvSetup ? { label: "环境体检", onClick: onOpenEnvSetup, kind: "fix" } : undefined,
    });
  };
  if (!env) {
    add("environment_pending", "尚未获取运行环境，请等待检测完成或打开环境体检");
    return issues;
  }
  if (!env.ffmpegAvailable || !env.ffprobeAvailable) {
    const missing = [!env.ffmpegAvailable && "FFmpeg", !env.ffprobeAvailable && "FFprobe"].filter(Boolean);
    add("environment_missing", `缺少 ${missing.join("、")}，请先修复媒体引擎`);
  }
  // 视觉直看跳过本地字幕，其他路径的 OCR 和 Whisper 可以相互兜底。
  if (!skipSubtitles && !env.ocrAvailable && !env.whisperAvailable) {
    add("environment_missing", "OCR 和 Whisper 均不可用，请先安装其中一项");
  } else if (!skipSubtitles && (!env.ocrAvailable || !env.whisperAvailable)) {
    add("subtitle_fallback", env.ocrAvailable ? "Whisper 未就绪，可使用 OCR 识别画面字幕" : "OCR 未就绪，可使用 Whisper 识别语音", "warning");
  }
  return issues;
}

const tones = {
  blocker: { rank: 0, label: "阻塞", color: "red", Icon: ShieldAlert },
  warning: { rank: 1, label: "警告", color: "orange", Icon: AlertTriangle },
  info: { rank: 2, label: "信息", color: "blue", Icon: Info },
};

function GateIssueRow({ issue, announce, reasonId }: { issue: GateIssue; announce?: boolean; reasonId?: string }) {
  const { severity, code, reason, affectedCount, action } = issue;
  const { Icon, label, color } = tones[severity];
  const ActionIcon = action?.kind === "fix" ? Wrench : ArrowRight;
  const hintId = useId();
  const role = severity === "blocker" ? "alert" : "status";

  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border px-4 py-3 text-[12px] [overflow-wrap:anywhere]"
      style={{
        background: `var(--ios-${color}-tint)`,
        borderColor: `var(--ios-${color}-border)`,
        color: `var(--ios-${color}-text)`,
      }}
    >
      <div role={announce ? role : undefined} className="flex min-w-0 flex-[1_1_300px] flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="inline-flex items-center gap-1">
          <Icon size={15} aria-hidden="true" />{label}
        </strong>
        <span id={reasonId} className="select-text font-semibold">{reason}</span>
        {affectedCount != null && <span className="tabular-nums">影响 {affectedCount} 条</span>}
        <code className="select-text text-[11.5px]">{code}</code>
      </div>
      {action && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            className="ios-press inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-current px-3 py-1.5 font-semibold hover:enabled:underline disabled:border-dashed disabled:text-[color:var(--ios-label-2)]"
            disabled={Boolean(action.disabledReason)}
            aria-describedby={action.disabledReason ? hintId : undefined}
            onClick={action.onClick}
          >
            <ActionIcon size={14} aria-hidden="true" className="shrink-0" />{action.label}
          </button>
          <DisabledReasonHint id={hintId} reason={action.disabledReason} />
        </div>
      )}
    </div>
  );
}

export function GateBlockerBanner({ issues, reasonId }: GateBlockerBannerProps) {
  const ordered = "code" in issues ? [issues] : [...issues];
  ordered.sort((a, b) => tones[a.severity].rank - tones[b.severity].rank);
  const [first, ...rest] = ordered;
  if (!first) return null;
  const remainingBlockers = rest.filter((item) => item.severity === "blocker").length;

  return (
    <section aria-label="检查提示" className="grid min-w-0 gap-1.5">
      <GateIssueRow issue={first} announce reasonId={reasonId} />
      {rest.length > 0 && (
        <details className="min-w-0">
          <summary className="w-fit rounded-[var(--radius-sm)] px-2 py-1.5 text-[12px] font-semibold text-[color:var(--ios-blue-text)]">
            其余 {rest.length} 项{remainingBlockers > 0 && `（含 ${remainingBlockers} 项阻塞）`}
          </summary>
          <ul className="grid gap-1.5">
            {rest.map((issue, index) => (
              <li key={`${issue.code}-${index}`}><GateIssueRow issue={issue} /></li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
