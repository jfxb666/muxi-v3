import { AlertTriangle, Crosshair, LockKeyhole } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CutPlanSessionDto, MashupClipDto, MashupPlanSessionDto } from "../../../shared/duanju-ipc";
import type { ReviewItemState } from "../../../shared/workflow-state";
import { projectMashupSnapshot, projectSeriesSnapshot } from "../hooks/useUnifiedProjectState";

export interface ReviewTriageItem {
  no: number;
  label?: string;
  /** A repaired clip still needs confirmation before it becomes ready. */
  status: "blocked" | "pending" | "repaired" | "ready";
  locked?: boolean;
}

const priority = { blocked: 0, pending: 1, repaired: 2, ready: 3 };

export type ReviewTriageFilter = "all" | "pending" | "blocked" | "repaired" | "locked";
type ReviewMode = ReviewTriageFilter | "unlocked" | "ai" | "gate" | "attention";

// 校验明细没有结构化条号。只识别校验器的条号格式，不能用台词、时长或数字猜测目标。
function violationsByClip(violations: readonly string[]) {
  const byNo = new Map<number, string>();
  for (const message of violations) {
    const target = message.match(/^(?:开头 .+(?: 被复用 \d+ 次（| 在))?第\s*(\d+(?:\s*[、/]\s*\d+)*)\s*条/);
    if (!target) continue;
    const numbers = target[1].split(/[、/]/).map(Number);
    const earlier = message.match(/^第\s*\d+\s*条起点.*早于第\s*(\d+)\s*条起点/);
    if (earlier) numbers.push(Number(earlier[1]));
    for (const no of numbers) {
      if (!byNo.has(no)) byNo.set(no, message);
    }
  }
  return byNo;
}

export function mashupNeedsAttention(clip: MashupClipDto) {
  return !clip.audioCheckOk || clip.audioCheckStatus !== "pass" || clip.durationCompliant === false;
}

/** 审片栏按体检证据收敛待办。人工锁定和编辑记录不改变体检结论。 */
export function buildReviewTriage(session: CutPlanSessionDto | MashupPlanSessionDto, lockedNos?: readonly number[]) {
  const { reviewItems } = "rows" in session
    ? projectSeriesSnapshot({ session }) : projectMashupSnapshot({ session });
  const clips = "rows" in session ? session.rows : session.clips;
  const violations = violationsByClip(session.validation.violations);
  const locks = lockedNos && new Set(lockedNos);
  const repairableNos: number[] = [];
  const items = reviewItems.map((state: ReviewItemState, index) => {
    const row = clips[index];
    const locked = locks?.has(row.no) ?? state.locked;
    const attention = "clips" in session ? mashupNeedsAttention(session.clips[index]) : !row.audioCheckOk;
    if (!locked && row.health?.status !== "pass") repairableNos.push(row.no);
    const violation = violations.get(row.no);
    const warning = state.issues.find(issue => issue.severity === "warning");
    const status: ReviewTriageItem["status"] = violation || state.status === "blocked" ? "blocked"
      : row.health?.status === "repaired_warn" ? "repaired"
      : attention || warning ? "pending" : "ready";
    const text = "openText" in row ? [row.openText, row.storyArc] : [row.hookText];
    const searchText = [state.label, row.endText, ...text].join("\n").toLowerCase();
    return {
      no: row.no, label: state.label, status, locked, index, violation, warning: warning?.message,
      attention, origin: row.origin, searchText,
    };
  });
  const locked = items.filter(item => item.locked).map(item => item.no);
  // 旧会话可能没有汇总，或只复检过其中几条。只对实际体检记录求均值。
  const checked = clips.flatMap(clip => clip.health ? [clip.health] : []);
  const healthSummary = {
    total: clips.length,
    readyCount: checked.filter(health => health.status === "pass").length,
    blockedCount: checked.filter(health => health.status === "blocked").length,
    repairedWarnCount: checked.filter(health => health.status === "repaired_warn").length,
    uncheckedCount: clips.length - checked.length,
    avgHealthScore: checked.length ? Math.round(checked.reduce((sum, health) => sum + health.score, 0) / checked.length) : 0,
    gatePassRates: session.healthSummary?.gatePassRates ?? {},
  };
  return {
    items, lockedNos: locked, unlockedCount: items.length - locked.length, repairableNos, healthSummary,
    pendingCount: items.filter(item => item.status !== "ready").length,
  };
}

function primaryFilter(mode: ReviewMode): ReviewTriageFilter | null {
  return mode === "unlocked" || mode === "ai" || mode === "gate" || mode === "attention" ? null : mode;
}

export function selectReviewItems(items: ReturnType<typeof buildReviewTriage>["items"], mode: ReviewMode, query: string) {
  const q = query.trim().toLowerCase();
  return filterAndSortReviewItems(items, primaryFilter(mode) ?? "all").filter(item => {
    if (mode === "unlocked" && item.locked) return false;
    if (mode === "attention" && !item.attention) return false;
    if (mode === "ai" && item.origin !== "ai_selected") return false;
    if (mode === "gate" && item.origin !== "audio_gate_repaired") return false;
    return !q || String(item.no) === q || item.searchText.includes(q);
  });
}

function matches(item: ReviewTriageItem, filter: ReviewTriageFilter) {
  if (filter === "all") return true;
  if (filter === "locked") return Boolean(item.locked);
  if (filter === "pending") return item.status !== "ready";
  return item.status === filter;
}

/** Stable within a priority so the first blocker matches the original review sequence. */
export function filterAndSortReviewItems<T extends ReviewTriageItem>(
  items: readonly T[],
  filter: ReviewTriageFilter = "all",
): T[] {
  return items.filter((item) => matches(item, filter)).sort((a, b) => priority[a.status] - priority[b.status]);
}

const filters = [
  ["all", "全部"], ["pending", "待处理"], ["blocked", "阻塞导出"], ["repaired", "已修复"], ["locked", "已锁定"],
] as const;

export interface ReviewTriageBarProps {
  items: readonly ReviewTriageItem[];
  /** 专项筛选（例如 AI 严选）启用时，主筛选组不选中任何项。 */
  filter: ReviewTriageFilter | null;
  revision?: number;
  reviewedRevision?: number;
  onFilterChange: (next: ReviewTriageFilter) => void;
  /** Clear additional search constraints and focus the clip after the filtered list renders. */
  onLocateBlocker: (no: number) => void;
  onLocateClip?: (no: number) => void;
}

/** 页面只保存筛选与选择，条目和动作目标始终从当前会话派生。 */
export function useReviewTriage<T extends Exclude<ReviewMode, ReviewTriageFilter>>(
  session: CutPlanSessionDto | MashupPlanSessionDto,
  lockedNos: readonly number[],
) {
  const review = useMemo(() => buildReviewTriage(session, lockedNos), [session, lockedNos]);
  const [filterMode, setFilterMode] = useState<ReviewTriageFilter | T>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selection, setSelection] = useState<{ no: number; locate: boolean } | null>(null);
  const visible = selectReviewItems(review.items, filterMode, searchQuery);
  const resetFilters = () => {
    setFilterMode("all");
    setSearchQuery("");
  };
  const locate = (no: number) => setSelection({ no, locate: true });
  const locateFromBar = (no: number) => {
    setSearchQuery("");
    locate(no);
  };
  const cardPrefix = "rows" in session ? "muxi-clip-card" : "muxi-mashup-card";
  // 等筛选和搜索提交到 DOM 后才定位。仅更改筛选或点击卡内编辑控件不抢焦点。
  useEffect(() => {
    if (!selection?.locate) return;
    const card = document.getElementById(`${cardPrefix}-${selection.no}`);
    card?.focus({ preventScroll: true });
    // 展开的精修面板可能高于整个窗口，优先露出条号与标题。
    card?.scrollIntoView({ block: "start" });
  }, [selection, cardPrefix]);

  const barProps: ReviewTriageBarProps = {
    items: review.items, filter: primaryFilter(filterMode),
    revision: "clips" in session ? session.revision : undefined,
    onFilterChange: setFilterMode, onLocateBlocker: locateFromBar, onLocateClip: locateFromBar,
  };
  return {
    ...review, visible, filterMode, setFilterMode, searchQuery, setSearchQuery, resetFilters, barProps,
    selectedNo: selection?.no ?? null,
    highlight: (no: number) => setSelection({ no, locate: false }),
    selectClip: (no: number) => {
      if (!visible.some(item => item.no === no)) resetFilters();
      locate(no);
    },
  };
}

export function ReviewTriageBar({
  items, filter, revision, reviewedRevision, onFilterChange, onLocateBlocker, onLocateClip,
}: ReviewTriageBarProps) {
  const first = items.find((item) => item.status === "blocked");
  const stale = revision != null && reviewedRevision != null && revision !== reviewedRevision;
  const counts: Record<ReviewTriageFilter, number> = { all: 0, pending: 0, blocked: 0, repaired: 0, locked: 0 };
  for (const item of items) {
    for (const [id] of filters) if (matches(item, id)) counts[id]++;
  }

  return (
    <section aria-label="审片概览" className="ios-card grid min-w-0 gap-2 p-3 text-[12px] tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="review-choices" role="group" aria-label="审片筛选" style={{ marginTop: 0 }}>
          {filters.map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={filter === id}
              className="aria-pressed:underline underline-offset-4"
              onClick={() => onFilterChange(id)}
            >
              {label} {counts[id]}
            </button>
          ))}
        </div>
        {onLocateClip && filter && counts[filter] > 0 && (
          <select
            className="ios-input min-w-0 max-w-[15rem] px-2 py-1"
            aria-label="按条号定位成片"
            value=""
            onChange={event => onLocateClip(Number(event.target.value))}
          >
            <option value="" disabled>按条号定位成片</option>
            {filterAndSortReviewItems(items, filter).map(item => (
              <option key={item.no} value={item.no}>第 {item.no} 条 · {item.label}</option>
            ))}
          </select>
        )}
        {first && (
          <button
            type="button"
            className="ios-btn-tinted ios-press inline-flex items-center gap-1.5 px-3 font-semibold"
            onClick={() => {
              onFilterChange("blocked");
              onLocateBlocker(first.no);
            }}
          >
            <Crosshair size={14} aria-hidden="true" />定位首个阻塞项
          </button>
        )}
      </div>
      <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[color:var(--ios-label-2)]">
        <span>
          {!items.length ? "暂无成片，请先排片。" : !filter ? "已启用专项筛选"
            : counts[filter] === 0 ? "此筛选下没有成片，选择全部查看。" : `筛选范围 ${counts[filter]} / ${counts.all} 条`}
          {counts.pending > 0 && filter === "pending" && "，含阻塞、待复检和修复待确认"}
          {counts.repaired > 0 && filter === "repaired" && "，修复后仍需确认"}
        </span>
        {revision != null && !stale && <span>版本 {revision}</span>}
        {stale && (
          <strong className="tone-warn inline-flex items-center gap-1">
            <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
            审片结果已过期（版本 {reviewedRevision} → {revision}），请复检。
          </strong>
        )}
        {counts.locked > 0 && (
          <span className="inline-flex items-center gap-1 text-[color:var(--ios-ai-text)]">
            <LockKeyhole size={13} aria-hidden="true" className="shrink-0" />
            AI 重审会保留已锁定的 {counts.locked} 条，
            {counts.locked === counts.all ? "请先解锁要重审的成片。" : `仅重排其余 ${counts.all - counts.locked} 条。`}
          </span>
        )}
      </div>
    </section>
  );
}
