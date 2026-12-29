import { Search, X } from "lucide-react";
import type { ReactNode } from "react";

interface FilterProps<T extends string> {
  options: readonly { id: T; label: string }[];
  value: T;
  query: string;
  placeholder: string;
  visible: number;
  total: number;
  onQuery: (query: string) => void;
  onChange: (mode: T) => void;
  onReset: () => void;
  children?: ReactNode;
}

export function ReviewFilters<T extends string>({
  options, value, query, placeholder, visible, total, onQuery, onChange, onReset, children,
}: FilterProps<T>) {
  return (
    <section className="review-filters ios-card" aria-label="成片搜索与专项筛选">
      <div className="review-search">
        <label>
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索成片"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={placeholder}
            className="ios-input select-text"
          />
        </label>
        <span role="status" className="tabular-nums">显示 {visible} / {total} 条</span>
        {(query || value !== "all") && (
          <button type="button" className="clear-review" onClick={onReset}>
            <X size={12} />清除筛选
          </button>
        )}
        <span className="review-shortcuts">↑↓ 切条 · Space 试听 · L 锁定 · R 修复</span>
        {children}
      </div>
      <div className="review-choices" role="group" aria-label="专项筛选">
        {options.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={value === id} className="aria-pressed:underline underline-offset-4" onClick={() => onChange(id)}>
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

export function NoReviewMatches({ onReset }: { onReset: () => void }) {
  return (
    <div className="muxi-empty">
      <Search size={20} />
      <strong>没有匹配的成片</strong>
      <span>试试更短的关键词，或清除当前筛选条件。</span>
      <button type="button" className="ios-btn-tinted ios-press px-3" onClick={onReset}>查看全部成片</button>
    </div>
  );
}
