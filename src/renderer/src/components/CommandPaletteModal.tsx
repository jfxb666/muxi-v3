import { ArrowRight, Clock, Command, CornerDownLeft, Search, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RecentSessionSummaryDto } from "../../../shared/duanju-ipc";

export interface CommandPaletteAction {
  id: string;
  label: string;
  subtitle?: string;
  group: "工作流" | "工具与设置" | "外观主题";
  keywords: string;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
  recentSessions: RecentSessionSummaryDto[];
  onOpenRecent: (item: RecentSessionSummaryDto) => void;
}

interface PaletteRow {
  key: string;
  kind: "action" | "recent";
  group: string;
  label: string;
  subtitle?: string;
  shortcut?: string;
  badge?: string;
  onSelect: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
  actions,
  recentSessions,
  onOpenRecent,
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  const rows = useMemo<PaletteRow[]>(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteRow[] = [];

    for (const act of actions) {
      if (act.disabled) continue;
      if (
        !q ||
        act.label.toLowerCase().includes(q) ||
        (act.subtitle ?? "").toLowerCase().includes(q) ||
        act.keywords.toLowerCase().includes(q)
      ) {
        out.push({
          key: `act:${act.id}`,
          kind: "action",
          group: act.group,
          label: act.label,
          subtitle: act.subtitle,
          shortcut: act.shortcut,
          onSelect: () => {
            onClose();
            act.onSelect();
          },
        });
      }
    }

    for (const item of recentSessions.slice(0, 12)) {
      const tag = item.workflowKind === "mashup" ? "多源混剪" : "短剧切片";
      if (
        !q ||
        item.dramaTitle.toLowerCase().includes(q) ||
        item.episodesDir.toLowerCase().includes(q) ||
        tag.includes(q)
      ) {
        out.push({
          key: `rec:${item.sessionId}`,
          kind: "recent",
          group: "最近项目（秒回审片）",
          label: `《${item.dramaTitle}》`,
          subtitle: item.episodesDir,
          badge: `${tag} · ${item.clipCount}条`,
          onSelect: () => {
            onClose();
            onOpenRecent(item);
          },
        });
      }
    }

    return out;
  }, [actions, recentSessions, query, onClose, onOpenRecent]);

  useEffect(() => {
    setActiveIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, rows.length - 1))));
  }, [rows.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (rows.length > 0 ? (i + 1) % rows.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (rows.length > 0 ? (i - 1 + rows.length) % rows.length : 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        rows[activeIdx]?.onSelect();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, rows, activeIdx, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4 ios-sheet-backdrop"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="MUXI 快速命令面板"
        className="w-full max-w-xl ios-sheet-panel overflow-hidden flex flex-col"
        style={{ maxHeight: "70vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2.5 px-4 py-3.5"
          style={{ borderBottom: "1px solid var(--ios-separator)" }}
        >
          <Search size={16} style={{ color: "var(--ios-label-3)" }} className="shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="输入命令、功能或剧名快速跳转（如：混剪、飞轮、更新、深色…）"
            className="flex-1 bg-transparent outline-none text-[14px] font-medium select-text"
            style={{ color: "var(--ios-label)" }}
          />
          <kbd
            className="text-[10.5px] font-mono px-1.5 py-0.5 rounded-md shrink-0"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
          >
            Esc
          </kbd>
        </div>

        <div className="flex-1 overflow-y-auto ios-scroll p-2 space-y-1">
          {rows.length === 0 ? (
            <div className="py-10 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
              没有匹配的命令或历史剧目，试试输入「混剪」「飞轮」「日志」或剧名
            </div>
          ) : (
            rows.map((row, idx) => {
              const prevGroup = idx > 0 ? rows[idx - 1].group : null;
              const isSelected = idx === activeIdx;
              return (
                <div key={row.key}>
                  {row.group !== prevGroup && (
                    <div
                      className="px-2.5 pt-2 pb-1 text-[10.5px] font-bold tracking-wide uppercase"
                      style={{ color: "var(--ios-label-3)" }}
                    >
                      {row.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={row.onSelect}
                    className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-3 text-left transition-colors"
                    style={
                      isSelected
                        ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                        : { color: "var(--ios-label)" }
                    }
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {row.kind === "recent" ? (
                        <Clock size={14} className="shrink-0 opacity-75" />
                      ) : (
                        <Sparkles size={14} className="shrink-0 opacity-80" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold truncate">{row.label}</div>
                        {row.subtitle && (
                          <div
                            className="text-[11px] truncate opacity-75"
                            style={{ color: isSelected ? "var(--ios-blue-text)" : "var(--ios-label-3)" }}
                          >
                            {row.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {row.badge && (
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                          style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                        >
                          {row.badge}
                        </span>
                      )}
                      {row.shortcut && (
                        <kbd
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                          style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                        >
                          {row.shortcut}
                        </kbd>
                      )}
                      {isSelected && <ArrowRight size={13} />}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div
          className="px-4 py-2 flex items-center justify-between text-[11px]"
          style={{
            borderTop: "1px solid var(--ios-separator)",
            background: "var(--ios-subcard)",
            color: "var(--ios-label-3)",
          }}
        >
          <span className="flex items-center gap-1.5">
            <Command size={11} />
            <span>MUXI Spotlight 快速指令台</span>
          </span>
          <span className="flex items-center gap-2.5">
            <span>↑↓ 选择</span>
            <span className="inline-flex items-center gap-0.5">
              <CornerDownLeft size={10} /> 执行
            </span>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
