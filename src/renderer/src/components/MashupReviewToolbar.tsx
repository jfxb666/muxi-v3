import { ReviewFilters } from "./ReviewFilters";
import { Loader2, Lock, Music, Unlock, Zap } from "lucide-react";
import type { MashupBatchPatch, MashupPlanSessionDto } from "../../../shared/duanju-ipc";
import { VolumeGainSlider } from "./VolumeGainSlider";

export type MashupReviewFilterMode =
  | "all"
  | "locked"
  | "unlocked"
  | "attention"
  | "blocked"
  | "repaired";

interface MashupReviewToolbarProps {
  session: MashupPlanSessionDto;
  batchBusy: boolean;
  sessionMutationBusy?: boolean;
  batchProgress: { label: string; completed: number; total: number } | null;
  expandedClipNos: number[];
  lockedClipNos: number[];
  unlockedCount: number;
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
  batchProgress,
  expandedClipNos,
  lockedClipNos,
  unlockedCount,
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
  const controlsBusy = batchBusy || sessionMutationBusy;
  return (
    <>
      <ReviewFilters
        options={[
          { id: "all", label: `全部 (${session.clips.length})` },
          { id: "locked", label: `已锁 (${lockedClipNos.length})` },
          { id: "unlocked", label: `未锁 (${unlockedCount})` },
          {
            id: "attention",
            label: `需关注 (${session.clips.filter((c) =>
              c.durationCompliant === false ||
              !c.audioCheckOk ||
              c.audioCheckStatus === "unverified" ||
              c.audioCheckStatus === "failed"
            ).length})`,
          },
          ...(session.healthSummary && session.healthSummary.blockedCount > 0
            ? [{ id: "blocked" as const, label: `拦截 (${session.healthSummary.blockedCount})` }]
            : []),
          ...(session.healthSummary && session.healthSummary.repairedWarnCount > 0
            ? [{ id: "repaired" as const, label: `已修复 (${session.healthSummary.repairedWarnCount})` }]
            : []),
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
                  disabled={controlsBusy}
                  onClick={() =>
                    void onRunBatchPatch("已全批开启深度过原创三板斧", {
                      enableSmartFrameDrop: true,
                      enableFlashTransition: true,
                      enableHookTitleBanner: true,
                    })
                  }
                  className="ios-btn-tinted ios-press px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                  title="一键为全部混剪条开启：每 17 帧智能抽帧 + 0.12s 闪白转场 + 前 3 秒钩子大字"
                >
                  {batchBusy ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />}
                  <span>全批开启抽帧、闪白与标题</span>
                </button>
                <button
                  type="button"
                  disabled={controlsBusy}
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
                  <Music size={11} />
                  <span>统一配乐</span>
                </button>
                {session.clips.some((c) => Boolean(c.bgmFilePath)) && (
                  <button
                    type="button"
                    disabled={controlsBusy}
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
              onClick={onToggleExpandAll}
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium"
            >
              {expandedClipNos.length >= session.clips.length ? "全部收起" : "全部展开"}
            </button>
            <button
              type="button"
              disabled={controlsBusy}
              onClick={onToggleLockAll}
              className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] font-medium flex items-center gap-1"
            >
              {lockedClipNos.length >= session.clips.length ? <Unlock size={11} /> : <Lock size={11} />}
              <span>
                {lockedClipNos.length >= session.clips.length
                  ? "全解锁"
                  : `全锁 (${lockedClipNos.length}/${session.clips.length})`}
              </span>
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

        {sessionMutationBusy && !batchBusy && (
          <div
            role="status"
            aria-live="polite"
            data-testid="mashup-session-mutation-busy"
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-[11px] font-semibold"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
          >
            <Loader2 size={12} className="animate-spin shrink-0" />
            <span>会话变更处理中，编辑、删除、重跑、批量操作与导出已暂时锁定，请等待完成。</span>
          </div>
        )}

        {hasBatchUpdate && (
          <div className="batch-volume">
            <fieldset disabled={controlsBusy} className="contents">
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
