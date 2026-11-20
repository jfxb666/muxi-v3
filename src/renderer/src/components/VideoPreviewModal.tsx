import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface VideoPreviewModalProps {
  assetId: string;
  title: string;
  startMs?: number;
  endMs?: number;
  onClose: () => void;
}

export function VideoPreviewModal({ assetId, title, startMs, endMs, onClose }: VideoPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const seek = () => {
      if (startMs !== undefined && Number.isFinite(startMs)) {
        video.currentTime = startMs / 1000;
      }
    };
    video.addEventListener("loadedmetadata", seek, { once: true });
    video.play().catch(() => { /* autoplay blocked is fine */ });
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [assetId, startMs]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.7)", zIndex: 100 }}
      onClick={onClose}
    >
      <div
        className="p-4 rounded-lg max-w-3xl w-full mx-4"
        style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-medium truncate" style={{ maxWidth: "80%" }}>
            {title}
            {startMs !== undefined && endMs !== undefined && (
              <span className="ml-2 text-xs" style={{ color: "var(--color-text-muted)" }}>
                {Math.floor(startMs / 60000)}:{String(Math.floor((startMs % 60000) / 1000)).padStart(2, "0")} → {Math.floor(endMs / 60000)}:{String(Math.floor((endMs % 60000) / 1000)).padStart(2, "0")}
              </span>
            )}
          </div>
          <button className="p-1.5 rounded" style={{ color: "var(--color-text-muted)" }} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <video
          ref={videoRef}
          className="w-full rounded"
          style={{ maxHeight: "65vh", background: "black" }}
          src={`muxi-media://${assetId}`}
          controls
          loop={startMs !== undefined && endMs !== undefined}
          onTimeUpdate={
            startMs !== undefined && endMs !== undefined
              ? (e) => {
                  const video = e.currentTarget;
                  if (video.currentTime * 1000 > endMs) {
                    video.currentTime = startMs / 1000;
                  }
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
