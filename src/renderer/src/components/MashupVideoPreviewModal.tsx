import { Film, X } from "lucide-react";
import { createPortal } from "react-dom";
import type { PreviewClipVideoResultDto } from "../../../shared/duanju-ipc";

interface MashupVideoPreviewModalProps {
  videoPreview: PreviewClipVideoResultDto | null;
  onClose: () => void;
}

export function MashupVideoPreviewModal({
  videoPreview,
  onClose,
}: MashupVideoPreviewModalProps) {
  if (!videoPreview) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="声画预览"
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 22, 0.62)", backdropFilter: "blur(10px)" }}
      onClick={onClose}
    >
      <div
        className="ios-sheet-panel p-4 space-y-3 max-w-2xl w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Film size={15} style={{ color: "var(--ios-blue-text)" }} className="shrink-0" />
            <span className="text-[13px] font-bold truncate">{videoPreview.label}</span>
            <span
              className="text-[10.5px] font-mono px-2 py-0.5 rounded-full shrink-0"
              style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
            >
              {videoPreview.durationSec.toFixed(1)}s · 实景滤镜
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center ios-press"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
            aria-label="关闭视频试看"
          >
            <X size={14} />
          </button>
        </div>
        <div className="flex justify-center rounded-2xl overflow-hidden bg-black/90">
          <video
            key={videoPreview.videoDataUrl}
            src={videoPreview.videoDataUrl}
            controls
            autoPlay
            loop
            playsInline
            className="max-h-[68vh] w-auto object-contain"
          />
        </div>
        <div className="text-[11px] text-center" style={{ color: "var(--ios-label-3)" }}>
          已真实应用去黑边裁切、1–3% 字幕安全微缩放与当前音量增益，循环播放方便核验切点流畅度。
        </div>
      </div>
    </div>,
    document.body,
  );
}
