import { Clock, CopyPlus, Film, Loader2, Lock, Trash2, Unlock, Video } from "lucide-react";
import { useState } from "react";
import type { CutRowDto, SeriesClipPatch } from "../../../shared/duanju-ipc";
import { fmtMinSec, fmtTimecode } from "./AppleUi";
import { ClipHealthBadge, ClipHealthChecklist } from "./ClipHealthBadge";
import type { Step2ReviewProps } from "./Step2Review";

interface SeriesClipHeaderProps extends Pick<Step2ReviewProps,
  "session" | "onTitleBlur" | "onSpawnVariant" | "onDeleteClip" | "onExportSingleMp4" | "onUpdateRows"
> {
  row: CutRowDto;
  safeTotal: number;
  locked: boolean;
  repairing: boolean;
  reuseCount: number;
  onRepair?: () => void;
  toggleLockRow: (clipNo: number, nextLocked?: boolean) => void;
  stopAudioPlayback: () => void;
}

export function SeriesClipHeader({
  session, row, safeTotal, locked, repairing, reuseCount, onRepair, toggleLockRow,
  onTitleBlur, onSpawnVariant, onDeleteClip, onExportSingleMp4, onUpdateRows, stopAudioPlayback,
}: SeriesClipHeaderProps) {
  const [mutating, setMutating] = useState(false);
  const [outroBusy, setOutroBusy] = useState(false);
  const mutationReason = mutating ? "正在更新成片，请稍候" : undefined;
  const variantReason = reuseCount >= 2 ? "该高光开头已复用达上限（最多 2 条）" : mutationReason;
  const deleteReason = session.rows.length <= 1 ? "至少保留 1 条成片，无法删除最后一条" : mutationReason;
  const startPct = Math.max(0, Math.min(98, (row.startAbsSec / safeTotal) * 100));
  const spanPct = Math.max(
    2,
    Math.min(100 - startPct, ((row.endAbsSec - row.startAbsSec) / safeTotal) * 100),
  );
  return (
    <>
      <div className="clip-heading min-w-0">
        <div className="clip-identity min-w-0">
          <span
            className="w-8 h-8 rounded-[11px] text-[12.5px] font-bold tabular-nums flex items-center justify-center shrink-0"
            style={{
              background: "var(--ios-blue-tint)",
              color: "var(--ios-blue-text)",
            }}
          >
            {String(row.no).padStart(2, "0")}
          </span>

          <input
            key={`${session.sessionId}-${row.no}-${row.title}`}
            type="text"
            defaultValue={row.title}
            title={row.title}
            aria-label={`第 ${row.no} 条标题`}
            onBlur={(e) => {
              if (e.target.value !== row.title) {
                void onTitleBlur(row.no, e.target.value);
              }
            }}
            className="font-semibold text-[14.5px] px-2 py-0.5 rounded-lg bg-transparent border border-transparent hover:border-[var(--ios-separator-strong)] focus:border-[var(--ios-blue)] focus:bg-[var(--ios-input-focus-bg)] focus:outline-none select-text flex-1 min-w-[165px] truncate"
          />

          <span
            className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full shrink-0"
            style={{
              background: "var(--ios-inset)",
              color: "var(--ios-label-2)",
            }}
          >
            EP{row.startEpisodeNum} {fmtTimecode(row.startLocalSec)} → EP
            {row.endEpisodeNum} {fmtTimecode(row.endLocalSec)}
          </span>

          {row.origin && (
            <span
              className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
              style={
                row.origin === "local_fallback"
                  ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                  : row.origin === "audio_gate_repaired"
                  ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                  : row.origin === "user_edited"
                  ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                  : { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
              }
            >
              {row.origin === "local_fallback"
                ? "本地兜底"
                : row.origin === "audio_gate_repaired"
                ? "04 精修"
                : row.origin === "user_edited"
                ? "已微调"
                : "AI 严选"}
            </span>
          )}

          <ClipHealthBadge
            health={row.health}
            repairing={repairing}
            onRepair={onRepair}
          />
        </div>

        <div className="clip-actions min-w-0 flex-wrap" role="group" aria-label={`第 ${row.no} 条操作`}>
          <span
            className="px-2.5 py-1 rounded-full flex items-center gap-1 tabular-nums font-medium"
            style={{
              background: "var(--ios-inset)",
              color: "var(--ios-label-2)",
            }}
          >
            <Clock size={11} />
            <span>{fmtMinSec(row.totalDurationSec)}</span>
          </span>
          {session.inspection.outros.length > 0 && (
            <label
              className="ios-btn-glass px-2 py-1 rounded-full flex items-center gap-1 font-medium"
              style={{ color: "var(--ios-label-2)" }}
              title="为本条单独选择片尾，或选择不使用片尾"
            >
              <Film size={11} />
              <span>片尾</span>
              <select
                aria-label={`第 ${row.no} 条片尾`}
                value={row.outroId ?? "__NONE__"}
                disabled={outroBusy}
                title={outroBusy ? "正在更新片尾，请稍候" : undefined}
                onChange={(e) => {
                  const outroId = e.target.value === "__NONE__" ? null : e.target.value;
                  if (outroId === row.outroId) return;
                  setOutroBusy(true);
                  void onUpdateRows({ clipNo: row.no, outroId } satisfies SeriesClipPatch)
                    .catch(() => undefined)
                    .finally(() => setOutroBusy(false));
                }}
                className="bg-transparent border-0 focus:outline-none text-[11px] max-w-[136px] cursor-pointer"
              >
                <option value="__NONE__">不使用</option>
                {session.inspection.outros.map((outro) => (
                  <option key={outro.id} value={outro.id}>
                    {outro.fileName} ({outro.durationSec.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            disabled={Boolean(variantReason)}
            title={variantReason ?? "保留此爆款开头，自动配一个全新悬念结尾生成变体"}
            onClick={async (e) => {
              e.stopPropagation();
              setMutating(true);
              try {
                await onSpawnVariant(row.no);
              } finally {
                setMutating(false);
              }
            }}
            className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1 disabled:opacity-40"
          >
            {mutating ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <CopyPlus size={11} />
            )}
            <span>衍生新结尾</span>
          </button>
          <button
            type="button"
            aria-pressed={locked}
            onClick={(e) => {
              e.stopPropagation();
              toggleLockRow(row.no);
            }}
            className="ios-press px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
            style={
              locked
                ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
            }
            title={
              locked
                ? "已锁定：点击「仅重排未锁定」时将原样保留此条"
                : "锁定满意条目，重排时只重算未锁定的其余条目"
            }
          >
            {locked ? <Lock size={11} /> : <Unlock size={11} />}
            <span>{locked ? "已锁定" : "锁定"}</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void onExportSingleMp4(row.no);
            }}
            className="ios-btn-glass ios-press px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1"
            title="单独渲染此条 MP4 视频"
          >
            <Video size={11} />
            <span>单条 MP4</span>
          </button>

          <button
            type="button"
            disabled={Boolean(deleteReason)}
            aria-label={`删除第 ${row.no} 条`}
            title={deleteReason ?? "删除此条方案"}
            onClick={async (e) => {
              e.stopPropagation();
              stopAudioPlayback();
              setMutating(true);
              try {
                await onDeleteClip(row.no);
              } finally {
                setMutating(false);
              }
            }}
            className="clip-delete ios-btn-glass ios-press w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-35"
            style={{ color: "var(--ios-label-3)" }}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {row.storyArc && (
        <p
          data-oracle-no-truncate="true"
          className="clip-story"
          style={{
            background: "var(--ios-ai-tint)",
            color: "var(--ios-ai-text)",
          }}
          title={row.storyArc}
        >
          {row.storyArc}
        </p>
      )}

      {/* 该条在整剧中的区间进度槽 */}
      <div
        className="relative h-1.5 rounded-full overflow-hidden"
        role="img"
        aria-label={`全剧位置，起点 ${Math.round(startPct)}%，终点 ${Math.min(100, Math.round(startPct + spanPct))}%`}
        style={{ background: "var(--ios-inset)" }}
      >
        <div
          className="absolute top-0 bottom-0 rounded-full"
          style={{
            left: `${startPct}%`,
            width: `${spanPct}%`,
            background: "var(--ios-blue)",
          }}
        />
      </div>

      <ClipHealthChecklist health={row.health} />
    </>
  );
}
