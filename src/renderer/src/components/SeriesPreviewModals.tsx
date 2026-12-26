import { Loader2, Volume2, X } from "lucide-react";
import { createPortal } from "react-dom";
import type {
  CutRowDto,
  PreviewClipFrameResultDto,
  PreviewClipVideoResultDto,
} from "../../../shared/duanju-ipc";
import { fmtTimecode } from "./AppleUi";

interface SeriesPreviewModalsProps {
  lightboxFrame: (PreviewClipFrameResultDto & { row: CutRowDto; part: "open" | "end" }) | null;
  loadingFrame: boolean;
  onCloseLightbox: () => void;
  onToggleAudio: (row: CutRowDto, part: "open" | "end") => Promise<void>;
  videoPreview: PreviewClipVideoResultDto | null;
  onCloseVideoPreview: () => void;
}

export function SeriesPreviewModals({
  lightboxFrame,
  loadingFrame,
  onCloseLightbox,
  onToggleAudio,
  videoPreview,
  onCloseVideoPreview,
}: SeriesPreviewModalsProps) {
  return (
    <>
      {(lightboxFrame || loadingFrame) &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="高清原帧预览"
            onClick={() => !loadingFrame && onCloseLightbox()}
            className="fixed inset-0 z-[90] ios-sheet-backdrop flex items-center justify-center p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="ios-sheet w-full max-w-md p-4 space-y-3"
            >
              {loadingFrame || !lightboxFrame ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2.5">
                  <Loader2 size={24} className="animate-spin" style={{ color: "var(--ios-blue)" }} />
                  <span className="text-[12.5px]" style={{ color: "var(--ios-label-2)" }}>
                    正在抽取 540×960 高清原帧…
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[14px] font-bold truncate">{lightboxFrame.label}</div>
                      <div
                        className="text-[11.5px] font-mono tabular-nums"
                        style={{ color: "var(--ios-label-3)" }}
                      >
                        EP{lightboxFrame.episodeNum} @ {fmtTimecode(lightboxFrame.localSec)}（abs{" "}
                        {lightboxFrame.absSec.toFixed(1)}s）
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onCloseLightbox}
                      aria-label="关闭原帧预览"
                      className="ios-btn-glass ios-press w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="flex justify-center">
                    <img
                      src={lightboxFrame.imageDataUrl}
                      alt={lightboxFrame.label}
                      className="max-h-[60vh] rounded-2xl object-contain shadow-lg"
                      style={{ border: "1px solid var(--ios-separator-strong)" }}
                    />
                  </div>

                  <div
                    className="rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2"
                    style={{ background: "var(--ios-subcard)" }}
                  >
                    <p className="text-[12.5px] font-medium leading-snug select-text min-w-0">
                      「{lightboxFrame.quote}」
                    </p>
                    <button
                      type="button"
                      onClick={() => void onToggleAudio(lightboxFrame.row, lightboxFrame.part)}
                      className="ios-press shrink-0 px-2.5 py-1 rounded-full text-[11.5px] font-semibold flex items-center gap-1"
                      style={{
                        background:
                          lightboxFrame.part === "open"
                            ? "var(--ios-blue-tint)"
                            : "var(--ios-green-tint)",
                        color:
                          lightboxFrame.part === "open"
                            ? "var(--ios-blue-text)"
                            : "var(--ios-green-text)",
                      }}
                    >
                      <Volume2 size={11} />
                      <span>{lightboxFrame.part === "open" ? "试听开头" : "试听结尾"}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}

      {videoPreview &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="声画预览"
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/62 backdrop-blur-md p-4"
            onClick={onCloseVideoPreview}
          >
            <div
              className="ios-sheet-panel max-w-md w-full p-4 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[14px] font-bold truncate">{videoPreview.label}</div>
                  <div className="text-[11px] font-mono" style={{ color: "var(--ios-label-3)" }}>
                    {videoPreview.width}×{videoPreview.height} · 片段 {videoPreview.durationSec.toFixed(1)}s（循环试看）
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onCloseVideoPreview}
                  aria-label="关闭视频试看"
                  className="ios-btn-glass ios-press w-7 h-7 rounded-full flex items-center justify-center shrink-0"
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
                  className="max-h-[65vh] w-auto object-contain"
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
