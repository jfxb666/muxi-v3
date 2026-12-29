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
  const [inlineVideoPreview, setInlineVideoPreview] = useState<PreviewClipVideoResultDto | null>(null);
  const [loadingInlineVideo, setLoadingInlineVideo] = useState(false);
  const inlineActiveRef = useRef(false);
  const [lightboxFrame, setLightboxFrame] = useState<
    (PreviewClipFrameResultDto & { row: CutRowDto; part: "open" | "end" }) | null
  >(null);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const playback = usePreviewPlayback(sessionId);
  const audioCacheRef = useRef(new Map<string, string>());

  const resetPreview = useCallback(() => {
    inlineActiveRef.current = false;
    setPlayingKey(null);
    setLoadingAudioKey(null);
    setLoadingVideoKey(null);
    setLoadingFrame(false);
    setVideoPreview(null);
    setLightboxFrame(null);
    setInlineVideoPreview(null);
    setLoadingInlineVideo(false);
  }, []);

  const closePreview = () => {
    playback.cancel();
    resetPreview();
  };

  const clearInlineVideo = () => {
    // 选片引发的清理可能晚于新一条的试听或弹窗请求。
    if (inlineActiveRef.current) closePreview();
  };

  useLayoutEffect(() => {
    const cache = audioCacheRef.current;
    resetPreview();
    return () => cache.clear();
  }, [sessionId, resetPreview]);

  const handleOpenHdFrame = async (row: CutRowDto, part: "open" | "end") => {
    const request = playback.begin(sessionId);
    if (!request) return;
    resetPreview();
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
      closePreview();
      return;
    }
    const request = playback.begin(sessionId);
    if (!request) return;
    resetPreview();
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
      if (request.isCurrent()) closePreview();
    }
  };

  const playVideo = async (clipNo: number, part: "open" | "end", inline: boolean) => {
    const request = playback.begin(sessionId);
    if (!request) return;
    resetPreview();
    inlineActiveRef.current = inline;
    if (inline) setLoadingInlineVideo(true);
    else setLoadingVideoKey(`${clipNo}-${part}`);
    try {
      const res = await window.muxi.previewClipVideo({ sessionId, clipNo, part });
      if (!request.isCurrent()) return;
      if (inline) setInlineVideoPreview(res);
      else setVideoPreview(res);
    } catch (err) {
      if (!request.isCurrent()) return;
      inlineActiveRef.current = false;
      onToast?.(
        `生成 5 秒音画试看失败：${toSafeUiError(err).safeMessage}`,
        "warn",
      );
    } finally {
      if (request.isCurrent()) {
        if (inline) setLoadingInlineVideo(false);
        else setLoadingVideoKey(null);
      }
    }
  };
  const handleOpenVideoPreview = (row: CutRowDto, part: "open" | "end") => playVideo(row.no, part, false);
  const handlePlayInlineVideo = (clipNo: number, part: "open" | "end") => playVideo(clipNo, part, true);

  return {
    playingKey, loadingAudioKey, loadingVideoKey, videoPreview, lightboxFrame, loadingFrame, closePreview,
    handleOpenHdFrame, handleToggleAudio, handleOpenVideoPreview, stopAudioPlayback: closePreview,
    inlineVideoPreview, loadingInlineVideo, handlePlayInlineVideo, clearInlineVideo,
  };
}
