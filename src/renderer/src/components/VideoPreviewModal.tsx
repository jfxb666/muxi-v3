import { useEffect, useRef } from "react";
import { Dialog } from "./ui";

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

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      width="min(920px, calc(100vw - 32px))"
      meta={startMs !== undefined && endMs !== undefined
        ? `${Math.floor(startMs / 60000)}:${String(Math.floor((startMs % 60000) / 1000)).padStart(2, "0")} → ${Math.floor(endMs / 60000)}:${String(Math.floor((endMs % 60000) / 1000)).padStart(2, "0")}`
        : undefined}
    >
      <div className="p-4">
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
    </Dialog>
  );
}
