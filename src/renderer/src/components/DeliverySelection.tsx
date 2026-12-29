import { useId, type ReactNode } from "react";
import type { CutRowDto, EnvironmentStatusDto, MashupClipDto } from "../../../shared/duanju-ipc";
import { fmtMinSec } from "./AppleUi";

interface DeliverySelectionProps {
  clips: (CutRowDto | MashupClipDto)[];
  selected: number[];
  onSelect: (nos: number[]) => void;
  onToggle: (no: number) => void;
  onTrial: (no: number) => Promise<void>;
  validationBlocked?: boolean;
  disabledReason?: string;
  trialReason?: (no: number) => string | undefined;
  children?: ReactNode;
}

export function DeliverySelection({
  clips, selected, onSelect, onToggle, onTrial, validationBlocked, disabledReason, trialReason, children,
}: DeliverySelectionProps) {
  const id = useId();
  const reason = disabledReason || (validationBlocked ? "请先返回审片解决冲突" : undefined);
  const hint = reason ? id : undefined;
  const selectedNos = new Set(selected);
  const checked = clips.filter((clip) => selectedNos.has(clip.no));
  const rowReason = (clip: CutRowDto | MashupClipDto) => trialReason?.(clip.no)
    || (clip.health?.status === "blocked" ? "体检未通过，请返回审片修复" : undefined);
  const blocked = checked.filter(rowReason);
  const duration = checked.reduce((sum, clip) => sum + clip.totalDurationSec, 0);
  return (
    <section className="delivery-selection" aria-label="选择要渲染的成片">
      {reason && <p id={id} className="text-[color:var(--ios-label-2)]">{reason}</p>}
      <fieldset disabled={Boolean(reason)} aria-describedby={hint} className="selection-tools min-w-0">
        <strong>已选 {checked.length} / {clips.length} 条</strong>
        <button type="button" aria-describedby={hint} onClick={() => onSelect(clips.filter((clip) => !rowReason(clip)).map((clip) => clip.no))}>全选可导出条目</button>
        {children}
        <button type="button" aria-describedby={hint} onClick={() => onSelect([])}>清空</button>
      </fieldset>
      <div className="selection-list ios-scroll">
        {clips.map((clip) => {
          const localReason = !reason && rowReason(clip);
          const message = reason || localReason || undefined;
          const reasonId = localReason ? `${id}-clip-${clip.no}` : hint;
          const checked = selectedNos.has(clip.no);
          // Keep an invalid checked row removable so the user can narrow a partial export.
          const checkboxDisabled = Boolean(reason || (!checked && localReason));
          return (
            <div key={clip.no} tabIndex={-1} data-blocked={Boolean(localReason)} className="selection-row flex-wrap">
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  data-clip-no={clip.no}
                  disabled={checkboxDisabled}
                  title={message}
                  aria-describedby={reasonId}
                  onChange={() => onToggle(clip.no)}
                />
                <span className="font-mono">#{String(clip.no).padStart(2, "0")}</span>
                <span className="truncate flex-1" title={clip.title}>{clip.title}</span>
                {localReason ? <strong className="tone-danger">拦截</strong>
                  : "directorQuality" in clip && clip.directorQuality &&
                    <span>导演 {clip.directorQuality.totalScore}</span>}
                <span className="font-mono">{fmtMinSec(clip.totalDurationSec)}</span>
              </label>
              <button
                type="button"
                disabled={Boolean(message)}
                aria-describedby={reasonId}
                aria-label={`试导此条 · 第 ${clip.no} 条 MP4`}
                onClick={() => void onTrial(clip.no)}
                title={message || `单独试导第 ${clip.no} 条 MP4`}
                className="ios-btn-glass"
              >
                试导此条
              </button>
              {localReason && <span id={reasonId} className="basis-full tone-danger">{localReason}</span>}
            </div>
          );
        })}
      </div>
      <div className="selection-tools" role="status">
        <span>{checked.length ? `预计成片总长 ${fmtMinSec(duration)}` : "请勾选要导出的成片"}</span>
        {!reason && blocked.length > 0 && (
          <button
            type="button"
            className="tone-danger"
            onClick={() => onSelect(checked.filter((c) => !rowReason(c)).map((c) => c.no))}
          >
            取消勾选 {blocked.length} 条被拦截成片
          </button>
        )}
      </div>
    </section>
  );
}

export function DeliveryRecipe({ labels, children }: { labels: string[]; children: ReactNode }) {
  return (
    <div className="ios-subcard grid gap-2 p-3 text-[12px]">
      <h3 className="font-semibold">当前 MP4 包装与去重清单</h3>
      <div className="flex flex-wrap gap-1.5">
        {labels.map((label) => <span key={label} className="muxi-badge muxi-badge-blue">{label}</span>)}
      </div>
      <p className="text-[color:var(--ios-label-2)]">{children}</p>
    </div>
  );
}

export function DeliveryEncoding({ env }: { env: EnvironmentStatusDto | null }) {
  return (
    <span className="delivery-encoder">
      {env?.ffmpegAvailable === false ? "FFmpeg 待安装"
        : !env?.hardwareEncoder ? "编码器待检测"
        : env.hardwareEncoder === "libx264" ? "CPU 编码 · libx264"
        : `优先使用 ${env.hardwareEncoderLabel || env.hardwareEncoder}，失败时回退 CPU`}
    </span>
  );
}
