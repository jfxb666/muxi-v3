import { cloneElement, isValidElement } from "react";
import type { ButtonHTMLAttributes, CSSProperties, ReactElement, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { AlertTriangle, HelpCircle, Inbox, Loader2, X } from "lucide-react";
import { getArticleById } from "../lib/help-search";
import { formatBytes as sharedFormatBytes } from "../../../shared/bytes";

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

type ButtonVariant = "default" | "primary" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: LucideIcon;
  iconAfter?: LucideIcon;
}

export function Button({
  variant = "default",
  size = "md",
  loading = false,
  icon: Icon,
  iconAfter: IconAfter,
  children,
  className,
  disabled,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={cx(
        "mui-btn",
        variant !== "default" && `mui-btn-${variant}`,
        size !== "md" && `mui-btn-${size}`,
        loading && "is-loading",
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <Loader2 size={14} className="mui-spinner" aria-hidden="true" /> : Icon ? <Icon size={14} aria-hidden="true" /> : null}
      {children}
      {IconAfter && !loading ? <IconAfter size={14} aria-hidden="true" /> : null}
    </button>
  );
}

export function IconButton({
  label,
  size = "md",
  className,
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  size?: "sm" | "md";
}) {
  return (
    <button
      {...props}
      type={type}
      className={cx("mui-icon-btn", size === "sm" && "mui-icon-btn-sm", className)}
      aria-label={label}
      title={props.title ?? label}
    >
      {children}
    </button>
  );
}

export function timecode(ms: number | null | undefined, withMillis = false): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const total = Math.max(0, ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = Math.floor(total % 60);
  const base = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  if (!withMillis) return base;
  return `${base}.${String(Math.floor((total % 1) * 10))}`;
}

export function shortTimecode(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 界面上「多少字节」只有一种写法（§26.91）。
 *
 * 之前这里有第三份实现（GB 两位小数），而预算与自检用的是 shared/bytes（一位）——
 * 同一个 2.83 GB 的草稿目录，在两块地方会显示成 2.8 GB 与 2.83 GB。
 * `null` 仍单独处理：那不是 0 字节，是「不知道」。
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  return sharedFormatBytes(bytes);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  return value.slice(0, 19).replace("T", " ");
}

export function fileNameOf(filePath: string | null | undefined): string {
  if (!filePath) return "—";
  return filePath.split(/[\\/]/).pop() || filePath;
}

const naturalCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function compareFileNames(left: string, right: string): number {
  return naturalCollator.compare(left, right);
}

export function PageHeader({
  icon: Icon,
  eyebrow,
  title,
  subtitle,
  actions,
  helpArticleId,
}: {
  icon: LucideIcon;
  eyebrow?: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  helpArticleId?: string;
}) {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpArticle = helpArticleId ? getArticleById(helpArticleId) : null;
  return (
    <header className="mui-page-head">
      <div className="min-w-0">
        {eyebrow && <div className="mui-eyebrow mb-1.5">{eyebrow}</div>}
        <div className="mui-page-title">
          <Icon size={22} strokeWidth={1.8} />
          <h1>{title}</h1>
          {helpArticle && (
            <button
              className="mui-icon-btn !w-7 !h-7"
              data-testid="page-help-button"
              aria-label={`打开「${helpArticle.title}」帮助`}
              title="页面帮助"
              onClick={() => setHelpOpen(true)}
            >
              <HelpCircle size={17} />
            </button>
          )}
        </div>
        {subtitle && <div className="mui-page-subtitle">{subtitle}</div>}
      </div>
      {actions && <div className="mui-page-actions">{actions}</div>}
      {helpOpen && helpArticle && (
        <Dialog
          open
          onClose={() => setHelpOpen(false)}
          title={helpArticle.title}
          testId="page-help-modal"
        >
          <div className="p-4 space-y-4">
            <p className="text-[12px] leading-relaxed" style={{ color: "var(--color-text)" }}>{helpArticle.summary}</p>
            {helpArticle.sections.map((section) => (
              <section key={section.heading} className="space-y-1.5">
                <h2 className="mui-section-title">{section.heading}</h2>
                {section.paragraphs?.map((text, index) => (
                  <p key={index} className="text-[12px] leading-relaxed" style={{ color: "var(--color-text)" }}>{text}</p>
                ))}
                {section.steps && (
                  <ol className="space-y-1 pl-1 list-none">
                    {section.steps.map((step, index) => (
                      <li key={index} className="flex items-start gap-2 text-[12px] leading-relaxed">
                        <span className="flex-shrink-0 min-w-[18px] h-[18px] mt-0.5 rounded-full grid place-items-center text-[10px] font-semibold"
                          style={{ background: "var(--step-dot-bg)", color: "var(--color-primary-soft)", border: "1px solid var(--step-dot-border)" }}>
                          {index + 1}
                        </span>
                        <span style={{ color: "var(--color-text)" }}>{step}</span>
                      </li>
                    ))}
                  </ol>
                )}
                {section.notes?.map((note, index) => (
                  <div key={index} className="rounded-lg px-2.5 py-2 text-[11px] leading-relaxed"
                    style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#E8C97A" }}>
                    {note}
                  </div>
                ))}
              </section>
            ))}
            <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
              内容核对版本：v{helpArticle.verifiedAgainstVersion} · 完整搜索与相关文章请打开侧栏「帮助中心」。
            </div>
          </div>

        </Dialog>
      )}
    </header>
  );
}

export function Panel({
  children,
  className,
  style,
  padded = false,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  padded?: boolean;
}) {
  return (
    <section className={cx("mui-card", padded && "mui-card-body", className)} style={style}>
      {children}
    </section>
  );
}

export function PanelHead({
  title,
  icon: Icon,
  meta,
  actions,
}: {
  title: ReactNode;
  icon?: LucideIcon;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mui-card-head">
      <div className="flex items-center gap-2 min-w-0">
        {Icon && <Icon size={13} style={{ color: "var(--color-primary)" }} />}
        <span className="truncate">{title}</span>
        {meta && <span className="text-[10px] font-normal" style={{ color: "var(--color-text-dim)" }}>{meta}</span>}
      </div>
      {actions && <div className="flex items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  note,
  icon: Icon,
  tone = "primary",
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  icon?: LucideIcon;
  tone?: "primary" | "mint" | "warning" | "danger" | "neutral";
}) {
  const color =
    tone === "mint" ? "var(--color-mint)" :
    tone === "warning" ? "var(--color-warning)" :
    tone === "danger" ? "var(--color-error)" :
    tone === "neutral" ? "var(--color-text-muted)" :
    "var(--color-primary)";
  return (
    <div className="mui-stat">
      <div className="mui-stat-label">
        {Icon && <Icon size={12} style={{ color }} />}
        {label}
      </div>
      <div className="mui-stat-value" style={{ color: tone === "neutral" ? "var(--color-text)" : color }}>{value}</div>
      {note && <div className="mui-stat-note">{note}</div>}
    </div>
  );
}

export function Chip({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: ReactNode;
  tone?: "neutral" | "primary" | "mint" | "warning" | "danger";
  className?: string;
  title?: string;
}) {
  return (
    <span
      className={cx("mui-chip", tone !== "neutral" && `mui-chip-${tone}`, className)}
      title={title}
    >
      {children}
    </span>
  );
}

export function ProgressBar({
  value,
  tone = "primary",
  className,
  indeterminate = false,
  ariaLabel,
}: {
  value: number;
  tone?: "primary" | "mint" | "warning" | "danger";
  className?: string;
  indeterminate?: boolean;
  ariaLabel?: string;
}) {
  const background =
    tone === "mint" ? "linear-gradient(90deg,#6E8A3A,#A3C255)" :
    tone === "warning" ? "linear-gradient(90deg,#8A5E1A,#D9B25E)" :
    tone === "danger" ? "linear-gradient(90deg,#8A2F22,#E4604E)" :
    undefined;
  // C-03：progressbar 语义。确定态提供 clamp 后的 aria-valuenow；
  // indeterminate 不提供任何数值，避免屏幕阅读器播报假进度。
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className={cx("mui-progress", className)}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : clamped}
      data-indeterminate={indeterminate ? "true" : undefined}
      aria-busy={indeterminate || undefined}
    >
      <span
        style={indeterminate
          ? { background }
          : { width: `${Math.max(0, Math.min(100, value))}%`, background }}
      />
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  icon: Icon = Inbox,
  action,
}: {
  title: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
}) {
  return (
    <div className="mui-empty">
      <Icon size={26} strokeWidth={1.5} style={{ opacity: 0.55 }} />
      <div className="text-[12px] font-medium" style={{ color: "var(--color-text)" }}>{title}</div>
      {hint && <div className="text-[11px] max-w-[320px]">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  // C-03：children 为单个原生输入控件且未显式指定 id 时，自动生成 id 并用
  // htmlFor 关联 label；多控件/包装容器场景不绑定，避免 label 误指。
  const autoId = useId();
  let content = children;
  let labelFor: string | undefined;
  if (isValidElement(children)) {
    const elementType = (children as ReactElement).type;
    const tagName = typeof elementType === "string" ? elementType : "";
    const props = (children as ReactElement).props as { id?: string };
    if (["input", "select", "textarea"].includes(tagName) && !props.id) {
      content = cloneElement(children as ReactElement, { id: autoId });
      labelFor = autoId;
    }
  }
  return (
    <div className={className}>
      <label htmlFor={labelFor} className="mui-label-strong">{label}</label>
      {content}
      {hint && <div className="mui-hint mt-1">{hint}</div>}
    </div>
  );
}

export function InlineNote({
  children,
  tone = "neutral",
  icon: Icon,
}: {
  children: ReactNode;
  tone?: "neutral" | "primary" | "mint" | "warning" | "danger";
  icon?: LucideIcon;
}) {
  const color =
    tone === "mint" ? "var(--color-mint)" :
    tone === "warning" ? "var(--color-warning)" :
    tone === "danger" ? "var(--color-error)" :
    tone === "primary" ? "var(--color-primary-soft)" :
    "var(--color-text-muted)";
  const border =
    tone === "mint" ? "var(--notice-border-mint)" :
    tone === "warning" ? "var(--notice-border-warning)" :
    tone === "danger" ? "var(--notice-border-danger)" :
    tone === "primary" ? "var(--notice-border-primary)" :
    "var(--notice-border-neutral)";
  return (
    <div
      className="flex items-start gap-2 rounded-lg px-3 py-2.5 text-[11px] leading-relaxed"
      style={{ color, border: `1px solid ${border}`, background: "var(--glass-bg-soft)" }}
    >
      {Icon && <Icon size={13} className="mt-0.5 flex-shrink-0" />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function ErrorBanner({ children, onClose, helpArticleId }: { children: ReactNode; onClose?: () => void; helpArticleId?: string }) {
  const helpArticle = helpArticleId ? getArticleById(helpArticleId) : null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-[11.5px] mb-4"
      style={{ background: "var(--notice-bg-danger)", border: "1px solid var(--notice-border-danger-strong)", color: "var(--color-error)" }}
    >
      <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        {children}
        {helpArticle && (
          <div className="mt-1.5" data-testid="error-help-link">
            <button
              className="text-[11px] underline underline-offset-2"
              style={{ color: "inherit" }}
              onClick={() => { window.location.hash = `/help/${helpArticle.id}`; }}
            >
              可能的原因与处理：{helpArticle.title} →
            </button>
          </div>
        )}
      </div>
      {onClose && <button type="button" aria-label="关闭错误提示" onClick={onClose} className="mui-icon-btn !w-5 !h-5 text-[10px]">✕</button>}
    </div>
  );
}

export function NoticeBanner({ children, tone = "mint" }: { children: ReactNode; tone?: "mint" | "warning" }) {
  return (
    <div
      role={tone === "warning" ? "alert" : "status"}
      className="rounded-lg px-3.5 py-2.5 text-[11.5px] mb-4 break-words"
      style={{
        background: tone === "warning" ? "var(--notice-bg-warning)" : "var(--notice-bg-mint)",
        border: `1px solid ${tone === "warning" ? "var(--notice-border-warning-strong)" : "var(--notice-border-mint-strong)"}`,
        color: tone === "warning" ? "var(--color-warning)" : "var(--color-mint)",
      }}
    >
      {children}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel = "选项",
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string }>;
  onChange: (value: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="mui-seg-switch" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={option.value === value}
          className={option.value === value ? "is-active" : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const toggleId = useId();
  const labelId = useId();
  return (
    <div className={cx("flex items-start gap-2.5 cursor-pointer", disabled && "opacity-45 cursor-not-allowed")}>
      <button
        id={toggleId}
        type="button"
        role="switch"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : labelId}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="relative flex-shrink-0 rounded-full transition-colors"
        style={{
          width: 30,
          height: 17,
          marginTop: 1,
          background: checked ? "linear-gradient(90deg,#5E6E82,#A9B6C4)" : "rgba(72,78,92,0.85)",
          boxShadow: checked ? "0 0 12px rgba(169,182,196,0.4)" : undefined,
        }}
      >
        <span
          className="absolute rounded-full bg-white transition-all"
          style={{ width: 13, height: 13, top: 2, left: checked ? 15 : 2 }}
        />
      </button>
      <span className="min-w-0">
        <label id={labelId} htmlFor={toggleId} className="block text-[11.5px]" style={{ color: "var(--color-text)" }}>{label}</label>
        {hint && <span className="mui-hint block mt-0.5">{hint}</span>}
      </span>
    </div>
  );
}

export function Skeleton({
  className,
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return <div className={cx("mui-skeleton", className)} style={style} aria-hidden="true" />;
}

// C-02：Dialog 打开顺序栈。多弹窗同时 open（正常交互不应出现）时，
// 只有最后打开（最上层）的 Dialog 响应 Escape / Tab，避免双重关闭或焦点争抢。
const dialogOpenStack: symbol[] = [];

export function Dialog({
  open,
  onClose,
  title,
  meta,
  children,
  width = 660,
  className,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  width?: number | string;
  className?: string;
  testId?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const token = Symbol("mui-dialog");
    dialogOpenStack.push(token);
    const isTopmost = () => dialogOpenStack[dialogOpenStack.length - 1] === token;
    // 仅纳入可见、可用、可 Tab 的元素（禁用按钮、隐藏元素、tabIndex=-1 排除）。
    const getFocusable = () => {
      const panel = panelRef.current;
      if (!panel) return [];
      return Array.from(panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.getClientRects().length > 0);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (!isTopmost()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      // UX v0.2.2 (UX-04)：以 document.activeElement 判定归属，而不是 event.target。
      // 焦点可能被程序化移到弹窗外（此时 keydown 的 target 在 body/外部元素上），
      // 旧实现在这里提前 return，导致圈闭回收分支永远不触发。现在统一交给
      // 下方回收分支：焦点不在面板内时拉回面板。
      const focusable = getFocusable();
      const active = document.activeElement;
      const activeInPanel = active instanceof HTMLElement && panel.contains(active);
      if (focusable.length === 0 || !activeInPanel) {
        // 弹窗内没有可聚焦元素或焦点意外落在弹窗外：把焦点拉回弹窗面板。
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (active === panel) {
        // 焦点在面板本身（如打开后尚未进入任何控件）：Tab 进入第一个可聚焦元素，
        // Shift+Tab 进入最后一个；不交给浏览器默认行为，避免焦点逃出弹窗。
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKey);
    const frame = window.requestAnimationFrame(() => panelRef.current?.focus());
    return () => {
      const index = dialogOpenStack.indexOf(token);
      if (index >= 0) dialogOpenStack.splice(index, 1);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKey);
      previous?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="mui-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={cx("mui-modal", className)}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
      >
        <div className="mui-modal-head">
          <div id={titleId} className="mui-modal-title mui-truncate">{title}</div>
          {meta && <div className="mui-hint flex-shrink-0">{meta}</div>}
          <IconButton label="关闭对话框" size="sm" className="ml-auto" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="mui-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// B-05：危险操作确认对话框（与 Dialog 相同的焦点管理：ESC 取消、焦点返回）。
// - 默认焦点在「取消」，破坏性按钮使用明确动词，不用模糊的「确定」；
// - busy 期间禁用两个按钮，防止异步操作被重复触发；
// - 文案必须说明影响对象与是否可恢复，由调用方提供；
// - tone="danger"（默认）用于不可逆操作；tone="primary" 用于非破坏性的状态确认（按钮主色而非危险色）。
export function ConfirmDialog({
  open,
  onCancel,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = "取消",
  busy = false,
  busyLabel = "处理中…",
  tone = "danger",
  width = 480,
}: {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  busyLabel?: string;
  tone?: "danger" | "primary";
  width?: number | string;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // 晚于 Dialog 的面板聚焦执行，保证默认焦点落在「取消」上。
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  return (
    <Dialog open={open} onClose={onCancel} title={title} width={width}>
      <div className="space-y-4">
        <div className="text-[12px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>{description}</div>
        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            data-testid="confirm-cancel"
            className="mui-btn mui-btn-ghost"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            data-testid="confirm-accept"
            className={tone === "primary" ? "mui-btn mui-btn-primary" : "mui-btn mui-btn-danger"}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export interface ConfirmRequest {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  tone?: "danger" | "primary";
  run: () => void | Promise<void>;
}

/**
 * 把「先弹确认、确认后才执行」的流程收成一个 hook：调用方只描述请求与动作，
 * 不再各自调用 window.confirm（原生弹窗会冻结渲染进程且样式与主题脱节）。
 */
export function useConfirmRequest() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = (
    <ConfirmDialog
      open={Boolean(request)}
      busy={busy}
      tone={request?.tone ?? "danger"}
      title={request?.title ?? ""}
      confirmLabel={request?.confirmLabel ?? "继续"}
      description={request?.description ?? ""}
      onCancel={() => { if (!busy) setRequest(null); }}
      onConfirm={() => {
        const run = request?.run;
        if (!run) { setRequest(null); return; }
        setBusy(true);
        // 具体错误由调用方自己的状态提示；这里只保证弹窗一定会关闭。
        Promise.resolve().then(run).catch(() => undefined).finally(() => {
          setBusy(false);
          setRequest(null);
        });
      }}
    />
  );
  return { confirm: setRequest, dialog };
}
