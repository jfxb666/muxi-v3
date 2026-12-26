import { Loader2, Lock, Music, Search, Unlock, Zap } from "lucide-react";
import type { HookTitleStyle, MashupPlanSessionDto } from "../../../shared/duanju-ipc";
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
  searchQuery: string;
  filterMode: MashupReviewFilterMode;
  hasBatchUpdate: boolean;
  onRunBatchPatch: (
    label: string,
    patch: {
      userVolumeGainDb?: number;
      enableSmartFrameDrop?: boolean;
      enableFlashTransition?: boolean;
      enableHookTitleBanner?: boolean;
      hookTitleStyle?: HookTitleStyle;
      bgmFilePath?: string | null;
      bgmVolumeDb?: number;
    },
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
    <section className="ios-card p-3.5 space-y-2.5 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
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
                <span>全批开过原创三板斧</span>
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
                <span>全批配统一 BGM</span>
              </button>
              {session.clips.some((c) => Boolean(c.bgmFilePath)) && (
                <button
                  type="button"
                  disabled={controlsBusy}
                  onClick={() => void onRunBatchPatch("已清除全部条 BGM", { bgmFilePath: null })}
                  className="ios-btn-glass ios-press px-2.5 py-1 text-[11px] disabled:opacity-40"
                >
                  清全部 BGM
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] hidden lg:inline" style={{ color: "var(--ios-label-3)" }}>
            快捷键：↑↓ 切条 · Space 试听 · L 锁定 · R 修复
          </span>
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

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: "var(--ios-separator)" }}>
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[220px]">
          <div className="relative flex-1 max-w-[240px]">
            <Search
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: "var(--ios-label-3)" }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜标题 / 前贴 / 结尾句…"
              className="ios-input w-full pl-7 pr-2.5 py-1 text-[11.5px] select-text"
            />
          </div>
          {(
            [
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
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onFilterModeChange(f.id)}
              className="ios-press px-2.5 py-1 rounded-full text-[10.5px] font-semibold"
              style={
                filterMode === f.id
                  ? { background: "var(--ios-blue)", color: "#fff" }
                  : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
              }
            >
              {f.label}
            </button>
          ))}
        </div>

        {hasBatchUpdate && (
          <div className="w-full sm:w-auto sm:min-w-[240px]">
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
      </div>
    </section>
  );
}
