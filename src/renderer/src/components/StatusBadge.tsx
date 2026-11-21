// 状态语义词典（docs/ui-ux-implementation-plan §1.2）：
// 未开始/已取消 → 中性灰 · 排队/进行中 → 紫 · 完成/通过/批准 → 绿 · 警告/待确认 → 琥珀 · 失败/阻断 → 红。
// 只做视觉映射，不改变业务枚举本身。
const statusConfig: Record<string, { label: string; color: string }> = {
  draft: { label: "草稿", color: "var(--color-text-muted)" },
  queued: { label: "排队中", color: "var(--color-primary)" },
  rendering: { label: "渲染中", color: "var(--color-primary)" },
  running: { label: "运行中", color: "var(--color-primary)" },
  qa_checking: { label: "QA 检查中", color: "var(--color-primary)" },
  pause_requested: { label: "即将暂停", color: "var(--color-warning)" },
  paused: { label: "已暂停", color: "var(--color-warning)" },
  completed: { label: "已完成", color: "var(--color-mint)" },
  rendered: { label: "已渲染", color: "var(--color-mint)" },
  failed: { label: "失败", color: "var(--color-error)" },
  qa_failed: { label: "QA 未通过", color: "var(--color-error)" },
  render_failed: { label: "渲染失败", color: "var(--color-error)" },
  cancelled: { label: "已取消", color: "var(--color-text-muted)" },
  available: { label: "可用", color: "var(--color-mint)" },
  missing: { label: "文件缺失", color: "var(--color-error)" },
  probe_failed: { label: "探测失败", color: "var(--color-error)" },
  passed: { label: "通过", color: "var(--color-mint)" },
  warning: { label: "警告", color: "var(--color-warning)" },
};

export function StatusBadge({ status }: { status: string }) {
  const config = statusConfig[status] || { label: status, color: "var(--color-text-muted)" };
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs"
      style={{ color: config.color, border: `1px solid ${config.color}` }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: config.color }} />
      {config.label}
    </span>
  );
}
