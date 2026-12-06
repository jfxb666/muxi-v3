// 状态语义词典：未开始/已取消 → 中性 · 排队/进行中 → 主题强调 · 完成/通过/可用 → 翠绿 · 警告/暂停 → 琥珀 · 失败/阻断 → 警示红。
// 只做视觉映射，不改变业务枚举本身。
type BadgeTone = "neutral" | "primary" | "mint" | "warning" | "danger";

const statusConfig: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: "草稿", tone: "neutral" },
  queued: { label: "排队中", tone: "primary" },
  rendering: { label: "渲染中", tone: "primary" },
  running: { label: "运行中", tone: "primary" },
  qa_checking: { label: "QA 检查中", tone: "primary" },
  pause_requested: { label: "即将暂停", tone: "warning" },
  paused: { label: "已暂停", tone: "warning" },
  completed: { label: "已完成", tone: "mint" },
  rendered: { label: "已渲染", tone: "mint" },
  failed: { label: "失败", tone: "danger" },
  qa_failed: { label: "QA 未通过", tone: "danger" },
  render_failed: { label: "渲染失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
  available: { label: "可用", tone: "mint" },
  missing: { label: "文件缺失", tone: "danger" },
  probe_failed: { label: "探测失败", tone: "danger" },
  passed: { label: "通过", tone: "mint" },
  warning: { label: "警告", tone: "warning" },
};

export function StatusBadge({ status }: { status: string }) {
  const config = statusConfig[status] || { label: status, tone: "neutral" as BadgeTone };
  return (
    <span className={`mui-status-badge ${config.tone !== "neutral" ? `mui-status-badge--${config.tone}` : ""}`}>
      <span className="mui-status-badge__dot" aria-hidden="true" />
      {config.label}
    </span>
  );
}
