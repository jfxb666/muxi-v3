import { toSafeUiError } from "../../../shared/ui-error";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CutRowDto, PreviewClipFrameResultDto, PreviewClipVideoResultDto } from "../../../shared/duanju-ipc";
import type { ToastTone } from "../components/ToastHost";

// 音频、视频和高清帧互斥。切回同一会话时也不能接收上一次打开时的结果。
export function createPreviewPlayback() {
  let sessionId: string | undefined;
  let requestSeq = 0;
  let audio: HTMLAudioElement | null = null;

  function cancel() {
    requestSeq += 1;
    if (!audio) return;
    audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio = null;
  }

  function setSession(id: string | undefined) {
    cancel();
    sessionId = id;
  }

  function begin(id: string) {
    if (sessionId !== id) return null;
    cancel();
    const seq = requestSeq;
    const isCurrent = () => sessionId === id && seq === requestSeq;

    async function play(url: string, onFinish: () => void) {
      if (!isCurrent()) return;
      const el = new Audio(url);
      audio = el;
      el.onended = el.onerror = () => {
        if (!isCurrent()) return;
        cancel();
        onFinish();
      };
      await el.play();
    }

    return { isCurrent, play };
  }

  return { begin, cancel, setSession };
}

export function usePreviewPlayback(sessionId: string | undefined) {
  const [playback] = useState(createPreviewPlayback);
  useLayoutEffect(() => {
    playback.setSession(sessionId);
    return () => playback.setSession(undefined);
  }, [playback, sessionId]);
  return playback;
}

export function useSeriesPreview(sessionId: string, onToast?: (message: string, tone?: ToastTone) => void) {
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [loadingVideoKey, setLoadingVideoKey] = useState<string | null>(null);
  const [videoPreview, setVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [lightboxFrame, setLightboxFrame] = useState<
    (PreviewClipFrameResultDto & { row: CutRowDto; part: "open" | "end" }) | null
  >(null);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const playback = usePreviewPlayback(sessionId);
  const audioCacheRef = useRef(new Map<string, string>());

  const resetLoading = useCallback(() => {
    setPlayingKey(null);
    setLoadingAudioKey(null);
    setLoadingVideoKey(null);
    setLoadingFrame(false);
  }, []);

  const stopAudioPlayback = () => {
    playback.cancel();
    resetLoading();
  };

  const closePreview = () => {
    stopAudioPlayback();
    setVideoPreview(null);
    setLightboxFrame(null);
  };

  useLayoutEffect(() => {
    const cache = audioCacheRef.current;
    resetLoading();
    setVideoPreview(null);
    setLightboxFrame(null);
    return () => cache.clear();
  }, [sessionId, resetLoading]);

  const handleOpenHdFrame = async (row: CutRowDto, part: "open" | "end") => {
    const request = playback.begin(sessionId);
    if (!request) return;
    resetLoading();
    setLoadingFrame(true);
    try {
      const res = await window.muxi.previewClipFrame({ sessionId, clipNo: row.no, part });
      if (request.isCurrent()) setLightboxFrame({ ...res, row, part });
    } catch {
      // ignore transient frame read error
    } finally {
      if (request.isCurrent()) setLoadingFrame(false);
    }
  };

  const handleToggleAudio = async (row: CutRowDto, part: "open" | "end") => {
    const playKey = `${row.no}-${part}`;
    if (playingKey === playKey) {
      stopAudioPlayback();
      return;
    }
    const request = playback.begin(sessionId);
    if (!request) return;
    resetLoading();
    const cacheKey = `${sessionId}-${row.no}-${part}-${row.startAbsSec.toFixed(2)}-${row.endAbsSec.toFixed(2)}`;
    const cache = audioCacheRef.current;
    try {
      let dataUrl = cache.get(cacheKey);
      if (!dataUrl) {
        setLoadingAudioKey(playKey);
        const res = await window.muxi.previewClipAudio({ sessionId, clipNo: row.no, part });
        if (!request.isCurrent()) return;
        dataUrl = res.audioDataUrl;
        const oldest = cache.keys().next();
        if (cache.size >= 16 && !oldest.done) cache.delete(oldest.value);
        cache.set(cacheKey, dataUrl);
        setLoadingAudioKey(null);
      }
      setPlayingKey(playKey);
      await request.play(dataUrl, () => setPlayingKey(null));
    } catch {
      if (request.isCurrent()) stopAudioPlayback();
    }
  };

  const handleOpenVideoPreview = async (row: CutRowDto, part: "open" | "end") => {
    const request = playback.begin(sessionId);
    if (!request) return;
    resetLoading();
    setLoadingVideoKey(`${row.no}-${part}`);
    try {
      const res = await window.muxi.previewClipVideo({ sessionId, clipNo: row.no, part });
      if (request.isCurrent()) setVideoPreview(res);
    } catch (err) {
      if (!request.isCurrent()) return;
      onToast?.(
        `生成 5 秒音画试看失败：${toSafeUiError(err).safeMessage}`,
        "warn",
      );
    } finally {
      if (request.isCurrent()) setLoadingVideoKey(null);
    }
  };

  return {
    playingKey, loadingAudioKey, loadingVideoKey, videoPreview, lightboxFrame, loadingFrame, closePreview,
    handleOpenHdFrame, handleToggleAudio, handleOpenVideoPreview, stopAudioPlayback,
  };
}
