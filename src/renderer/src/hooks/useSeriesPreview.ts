import { useEffect, useRef, useState } from "react";
import type { CutRowDto, PreviewClipFrameResultDto, PreviewClipVideoResultDto } from "../../../shared/duanju-ipc";
import type { ToastTone } from "../components/ToastHost";

export function useSeriesPreview(sessionId: string, onToast?: (message: string, tone?: ToastTone) => void) {
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [loadingVideoKey, setLoadingVideoKey] = useState<string | null>(null);
  const [videoPreview, setVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [lightboxFrame, setLightboxFrame] = useState<
    (PreviewClipFrameResultDto & { row: CutRowDto; part: "open" | "end" }) | null
  >(null);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());

  const handleOpenHdFrame = async (row: CutRowDto, part: "open" | "end") => {
    setLoadingFrame(true);
    try {
      const res = await window.muxi.previewClipFrame({
        sessionId,
        clipNo: row.no,
        part,
      });
      setLightboxFrame({ ...res, row, part });
    } catch {
      // ignore transient frame read error
    } finally {
      setLoadingFrame(false);
    }
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const stopAudioPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setPlayingKey(null);
  };

  const handleToggleAudio = async (row: CutRowDto, part: "open" | "end") => {
    const playKey = `${row.no}-${part}`;
    if (playingKey === playKey) {
      stopAudioPlayback();
      return;
    }
    stopAudioPlayback();
    const cacheKey = `${sessionId}-${row.no}-${part}-${row.startAbsSec.toFixed(2)}-${row.endAbsSec.toFixed(2)}`;
    let dataUrl = audioCacheRef.current.get(cacheKey);
    if (!dataUrl) {
      setLoadingAudioKey(playKey);
      try {
        const res = await window.muxi.previewClipAudio({
          sessionId,
          clipNo: row.no,
          part,
        });
        dataUrl = res.audioDataUrl;
        audioCacheRef.current.set(cacheKey, dataUrl);
      } catch {
        setLoadingAudioKey(null);
        return;
      } finally {
        setLoadingAudioKey(null);
      }
    }
    const audio = new Audio(dataUrl);
    audioRef.current = audio;
    setPlayingKey(playKey);
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingKey(null);
      }
    };
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingKey(null);
      }
    };
    void audio.play().catch(() => {
      setPlayingKey(null);
    });
  };

  const handleOpenVideoPreview = async (row: CutRowDto, part: "open" | "end") => {
    stopAudioPlayback();
    const key = `${row.no}-${part}`;
    setLoadingVideoKey(key);
    try {
      const res = await window.muxi.previewClipVideo({
        sessionId,
        clipNo: row.no,
        part,
      });
      setVideoPreview(res);
    } catch (err) {
      onToast?.(
        `生成 5 秒音画试看失败：${err instanceof Error ? err.message : String(err)}`,
        "warn",
      );
    } finally {
      setLoadingVideoKey(null);
    }
  };

  return {
    playingKey, loadingAudioKey, loadingVideoKey, videoPreview, setVideoPreview,
    lightboxFrame, loadingFrame, setLightboxFrame,
    handleOpenHdFrame, handleToggleAudio, handleOpenVideoPreview, stopAudioPlayback,
  };
}
