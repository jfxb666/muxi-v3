import type { ReactNode } from "react";
import type { CutRowDto, EnvironmentStatusDto, MashupClipDto } from "../../../shared/duanju-ipc";
import { fmtMinSec } from "./AppleUi";

interface DeliverySelectionProps {
  clips: (CutRowDto | MashupClipDto)[];
  selected: number[];
  onSelect: (nos: number[]) => void;
  onToggle: (no: number) => void;
  onTrial: (no: number) => Promise<void>;
  validationBlocked?: boolean;
  children?: ReactNode;
}

export function DeliverySelection({
  clips, selected, onSelect, onToggle, onTrial, validationBlocked, children,
}: DeliverySelectionProps) {
  const checked = clips.filter((clip) => selected.includes(clip.no));
  const blocked = checked.filter((clip) => clip.health?.status === "blocked");
  const duration = checked.reduce((sum, clip) => sum + clip.totalDurationSec, 0);
  return (
    <section className="delivery-selection" aria-label="选择要渲染的成片">
      <div className="selection-tools">
        <strong>已选 {checked.length} / {clips.length} 条</strong>
        <button type="button" onClick={() => onSelect(clips.map((clip) => clip.no))}>全选</button>
        {children}
        <button type="button" onClick={() => onSelect([])}>清空</button>
      </div>
      <div className="selection-list ios-scroll">
        {clips.map((clip) => {
          const isBlocked = clip.health?.status === "blocked";
          return (
            <div key={clip.no} data-blocked={isBlocked} className="selection-row">
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(clip.no)}
                  onChange={() => onToggle(clip.no)}
                />
                <span className="font-mono">#{String(clip.no).padStart(2, "0")}</span>
                <span className="truncate flex-1" title={clip.title}>{clip.title}</span>
                {isBlocked ? <strong className="tone-danger">拦截</strong>
                  : "directorQuality" in clip && clip.directorQuality &&
                    <span>导演 {clip.directorQuality.totalScore}</span>}
                <span className="font-mono">{fmtMinSec(clip.totalDurationSec)}</span>
              </label>
              <button
                type="button"
                disabled={validationBlocked || isBlocked}
                onClick={() => void onTrial(clip.no)}
                title={validationBlocked ? "请先返回审片解决冲突" : `单独试导第 ${clip.no} 条 MP4`}
                className="ios-btn-glass"
              >
                试导此条
              </button>
            </div>
          );
        })}
      </div>
      <div className="selection-tools" role="status">
        <span>{checked.length ? `预计成片总长 ${fmtMinSec(duration)}` : "请勾选要导出的成片"}</span>
        {blocked.length > 0 && (
          <button
            type="button"
            className="tone-danger"
            onClick={() => onSelect(checked.filter((c) => c.health?.status !== "blocked").map((c) => c.no))}
          >
            取消勾选 {blocked.length} 条被拦截成片
          </button>
        )}
      </div>
    </section>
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
