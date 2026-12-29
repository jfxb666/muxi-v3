import { ReviewFilters } from "./ReviewFilters";
import { mashupNeedsAttention, type ReviewTriageFilter } from "./ReviewTriageBar";
import { useId } from "react";
import { Loader2, Lock, Music, Unlock, Zap } from "lucide-react";
import type { MashupBatchPatch, MashupPlanSessionDto } from "../../../shared/duanju-ipc";
import { VolumeGainSlider } from "./VolumeGainSlider";

export type MashupReviewFilterMode = ReviewTriageFilter | "unlocked" | "attention";

interface MashupReviewToolbarProps {
  session: MashupPlanSessionDto;
  batchBusy: boolean;
  sessionMutationBusy?: boolean;
  busyReason?: string;
  batchProgress: { label: string; completed: number; total: number } | null;
  expandedClipNos: number[];
  lockedClipNos: number[];
  unlockedCount: number;
  attentionCount?: number;
  visibleCount: number;
  searchQuery: string;
  filterMode: MashupReviewFilterMode;
  hasBatchUpdate: boolean;
  onRunBatchPatch: (
    label: string,
    patch: MashupBatchPatch,
  ) => Promise<void>;
  onToggleExpandAll: () => void;
  onToggleLockAll: () => void;
  onSearchChange: (q: string) => void;
  onFilterModeChange: (mode: MashupReviewFilterMode) => void;
}

export function MashupReviewToolbar({
  session,
  batchBusy,
  sessionMutationBusy = false,
  busyReason,
  batchProgress,
  expandedClipNos,
  lockedClipNos,
  unlockedCount,
  attentionCount = session.clips.filter(mashupNeedsAttention).length,
  visibleCount,
  searchQuery,
  filterMode,
  hasBatchUpdate,
  onRunBatchPatch,
  onToggleExpandAll,
  onToggleLockAll,
  onSearchChange,
  onFilterModeChange,
}: MashupReviewToolbarProps) {
  const reasonId = useId();
  const controlsBusy = batchBusy || sessionMutationBusy || Boolean(busyReason);
  const reason = busyReason ?? (controlsBusy ? "正在更新混剪方案，请等待完成。"
    : !session.clips.length ? "请先生成混剪方案。"
    : !hasBatchUpdate ? "当前无法批量保存，请逐条锁定或解锁。" : undefined);
  const disabledProps = { disabled: Boolean(reason), "aria-describedby": reason ? reasonId : undefined };
  const expandLabel = expandedClipNos.length >= session.clips.length ? "全部收起" : "全部展开";
  const lockLabel = unlockedCount === 0 ? "全解锁" : `全锁 (${lockedClipNos.length}/${session.clips.length})`;
  return (
    <>
      <ReviewFilters
        options={[
          { id: "unlocked", label: `未锁 (${unlockedCount})` },
          { id: "attention", label: `需关注 (${attentionCount})` },
        ]}
        value={filterMode}
        query={searchQuery}
        placeholder="搜标题 / 前贴 / 结尾句…"
        visible={visibleCount}
        total={session.clips.length}
        onQuery={onSearchChange}
        onChange={onFilterModeChange}
        onReset={() => { onFilterModeChange("all"); onSearchChange(""); }}
      />
      <section aria-label="整批操作" aria-busy={controlsBusy} className="batch-tools ios-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <strong>整批操作 · {session.clips.length} 条</strong>
            {hasBatchUpdate && (
              <>
                <button
                  type="button"
                  {...disabledProps}
                  aria-label="全批开启抽帧、闪白与标题"
                  title={reason ?? "为全部混剪条开启每 17 帧智能抽帧、0.12s 闪白转场和前 3 秒钩子大字"}
                  onClick={() =>
                    void onRunBatchPatch("已全批开启深度过原创三板斧", {
                      enableSmartFrameDrop: true,
                      enableFlashTransition: true,
                      enableHookTitleBanner: true,
                    })
                  }
                  className="ios-btn-tinted ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                >
                  {batchBusy ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />}
                  <span>全批开启抽帧、闪白与标题</span>
                </button>
                <button
                  type="button"
                  {...disabledProps}
                  aria-label="统一配乐（全部混剪成片）"
                  title={reason ?? "为全部混剪成片选择统一配乐"}
                  onClick={async () => {
                    const p = await window.muxi.pickFile("为全部混剪条统一铺设自动闪避 BGM", [
                      "mp3",
                      "wav",
                      "m4a",
                      "aac",
                    ]);
                    if (p) await onRunBatchPatch("已为全部混剪条铺设自动闪避 BGM", { bgmFilePath: p });
                  }}
                  className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                >
                  <Music size={11} aria-hidden="true" />
                  <span>统一配乐</span>
                </button>
                {session.clips.some((c) => Boolean(c.bgmFilePath)) && (
                  <button
                    type="button"
                    {...disabledProps}
                    title={reason ?? "清除全部配乐"}
                    onClick={() => void onRunBatchPatch("已清除全部条 BGM", { bgmFilePath: null })}
                    className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] disabled:opacity-40"
                  >
                    清除全部配乐
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-label={`${expandLabel}混剪详情`}
              title={`${expandLabel}混剪详情`}
              onClick={onToggleExpandAll}
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium"
            >
              {expandLabel}
            </button>
            <button
              type="button"
              {...disabledProps}
              aria-label={`${lockLabel} · 全部混剪成片`}
              title={reason ?? (unlockedCount === 0 ? "解锁全部混剪成片" : "锁定全部混剪成片")}
              onClick={onToggleLockAll}
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium flex items-center gap-1"
            >
              {unlockedCount === 0 ? <Unlock size={11} aria-hidden="true" /> : <Lock size={11} aria-hidden="true" />}
              <span>{lockLabel}</span>
            </button>
          </div>
        </div>

        {batchBusy && (
          <div
            role="status"
            aria-live="polite"
            data-testid="mashup-batch-progress"
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-[11px] font-semibold"
            style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
          >
            <Loader2 size={12} className="animate-spin shrink-0" />
            <span>
              {batchProgress?.label ?? "批量处理"}：已完成 {batchProgress?.completed ?? 0}/
              {batchProgress?.total ?? session.clips.length} 条，成功条目会立即同步到当前方案。
            </span>
          </div>
        )}

        {reason && (
          <div
            id={reasonId}
            data-testid="mashup-session-mutation-busy"
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-[11px] font-semibold"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
          >
            {controlsBusy && <Loader2 size={12} aria-hidden="true" className="animate-spin shrink-0" />}
            <span>{reason}</span>
          </div>
        )}

        {hasBatchUpdate && (
          <div className="batch-volume">
            <fieldset {...disabledProps} title={reason} className="contents">
              <VolumeGainSlider
                valueDb={session.clips[0]?.userVolumeGainDb ?? 0}
                label="全批人声音量"
                ariaLabel="批量调节全部混剪条人声音量"
                onCommit={(nextDb) =>
                  void onRunBatchPatch(`全批人声音量已调至 ${nextDb > 0 ? `+${nextDb}` : nextDb} dB`, {
                    userVolumeGainDb: nextDb,
                  })
                }
              />
            </fieldset>
          </div>
        )}
      </section>
    </>
  );
}
