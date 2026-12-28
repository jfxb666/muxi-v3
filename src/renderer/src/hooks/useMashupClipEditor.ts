import { useState } from "react";

/** Keep draft text and waveform selection even while a clip is collapsed or filtered out. */
export function useMashupClipEditor() {
  const [waveformTarget, setWaveformTarget] = useState<{ clipNo: number; target: "hook_end" | "end" } | null>(null);
  const [voDraftByClip, setVoDraftByClip] = useState<Record<number, string>>({});
  const [voRateByClip, setVoRateByClip] = useState<Record<number, number>>({});
  const [voBusyClip, setVoBusyClip] = useState<number | null>(null);
  const [voAudioPreviewByClip, setVoAudioPreviewByClip] = useState<Record<number, string>>({});
  return {
    waveformTarget, setWaveformTarget,
    voDraftByClip, setVoDraftByClip,
    voRateByClip, setVoRateByClip,
    voBusyClip, setVoBusyClip,
    voAudioPreviewByClip, setVoAudioPreviewByClip,
  };
}
