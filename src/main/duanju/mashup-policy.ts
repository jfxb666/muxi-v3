import type {
  MashupDedupRecipeDto,
  MashupDepthMode,
  MashupOutroSelectionMode,
  MashupSegmentDto,
  OutroItemDto,
} from "../../shared/duanju-ipc";

/**
 * 多源混剪单一真相源规范模块（MashupPolicy — Single Source of Truth）：
 * 收敛缩放上限（1%–3%）、声音衰减下限（1–2 dB）、目标响度、安全去重配方与横竖片尾匹配逻辑，
 * 供 mashup-planner / mashup-renderer / jianying-direct-writer / mashup-series 统一引用，
 * 彻底杜绝多处硬编码魔数漂移。
 */

export const MASHUP_POLICY = {
  TARGET_LUFS: -13.0,
  MAX_AUDIO_ATTENUATION_DB: -2.0,
  MAX_AUDIO_BOOST_DB: 4.0,
  MIN_LINEAR_VOLUME: 0.79, // 10^(-2.0/20) ≈ 0.794
  MAX_LINEAR_VOLUME: 1.58, // 10^(+4.0/20) ≈ 1.585
  MIN_DEDUP_ZOOM: 1.01,
  MAX_DEDUP_ZOOM: 1.03,
  HARD_MIN_DURATION_SEC: 120,
  DEFAULT_SOFT_OVERRUN_SEC: 20,
  DEEP_SPEEDS: [0.985, 0.992, 1.008, 1.015, 1.022, 0.988, 1.012, 1.018] as readonly number[],
  // 严控缩放上限在 1%–3%（1.01–1.03）之间，避免过度放大裁切画面与字幕
  DEEP_ZOOMS: [1.01, 1.015, 1.02, 1.025, 1.03, 1.012, 1.018, 1.028] as readonly number[],
} as const;

export function clampMashupZoomRatio(zoom: number, isOutro = false): number {
  if (isOutro || !Number.isFinite(zoom)) return 1.0;
  return Math.round(Math.max(1.0, Math.min(MASHUP_POLICY.MAX_DEDUP_ZOOM, zoom)) * 1000) / 1000;
}

export function clampMashupGainDb(gainDb: number): number {
  if (!Number.isFinite(gainDb)) return 0;
  return (
    Math.round(
      Math.max(MASHUP_POLICY.MAX_AUDIO_ATTENUATION_DB, Math.min(MASHUP_POLICY.MAX_AUDIO_BOOST_DB, gainDb)) * 10,
    ) / 10
  );
}

/**
 * 用户手动人声音量微调（-6.0 dB ~ +6.0 dB），独立于自动响度均衡的 -2..+4 dB 护栏。
 */
export function clampUserVolumeOffsetDb(offsetDb: number): number {
  if (!Number.isFinite(offsetDb)) return 0;
  return Math.round(Math.max(-6.0, Math.min(6.0, offsetDb)) * 10) / 10;
}

/**
 * 合并自动响度均衡（-2..+4 dB）与用户手动音量微调（-6..+6 dB），最终安全钳位在 -8..+8 dB（配 -1dBTP 真峰值限幅器）。
 */
export function computeEffectiveGainDb(autoGainDb: number, userOffsetDb = 0): number {
  const base = clampMashupGainDb(autoGainDb);
  const offset = clampUserVolumeOffsetDb(userOffsetDb);
  return Math.round(Math.max(-8.0, Math.min(8.0, base + offset)) * 10) / 10;
}

export function gainDbToLinearVolume(gainDb: number): number {
  const safeGain = clampMashupGainDb(gainDb);
  const raw = Math.pow(10, safeGain / 20);
  return (
    Math.round(Math.max(MASHUP_POLICY.MIN_LINEAR_VOLUME, Math.min(MASHUP_POLICY.MAX_LINEAR_VOLUME, raw)) * 100) / 100
  );
}

export function gainDbToLinearVolumeWithOffset(autoGainDb: number, userOffsetDb = 0): number {
  const effective = computeEffectiveGainDb(autoGainDb, userOffsetDb);
  const raw = Math.pow(10, effective / 20);
  return Math.round(Math.max(0.4, Math.min(2.5, raw)) * 100) / 100;
}

export function computeGainDbForSource(loudnessLufs: number | null): number {
  if (loudnessLufs === null || !Number.isFinite(loudnessLufs)) return 0;
  const raw = MASHUP_POLICY.TARGET_LUFS - loudnessLufs;
  return clampMashupGainDb(raw);
}

/**
 * 跨源响度拉齐（Cross-Source Loudness Match）：
 * 以单条混剪主正片（body）的实测 EBU R128 响度为锚点（安全钳位在目标响度附近），
 * 自动拉齐前贴（hook）、主正片与顺延接力源（body_splice）之间的音量落差，消除“前贴震耳、正片声小”，
 * 同时严格遵守 -2.0 dB ~ +4.0 dB 衰减/增益安全护栏（不动片尾）。
 */
export function rebalanceClipSegmentGains(
  segments: MashupSegmentDto[],
  lufsBySourceId: Map<string, number | null>,
): MashupSegmentDto[] {
  const primaryBody = segments.find((s) => s.role === "body");
  const primaryLufs = primaryBody ? lufsBySourceId.get(primaryBody.sourceId) ?? null : null;
  const refLufs =
    primaryLufs !== null && Number.isFinite(primaryLufs)
      ? Math.max(MASHUP_POLICY.TARGET_LUFS - 2.5, Math.min(MASHUP_POLICY.TARGET_LUFS + 1.5, primaryLufs))
      : MASHUP_POLICY.TARGET_LUFS;

  return segments.map((seg) => {
    if (seg.role === "outro") return seg;
    const srcLufs = lufsBySourceId.get(seg.sourceId) ?? null;
    if (srcLufs === null || !Number.isFinite(srcLufs)) return seg;
    const matchedGain = clampMashupGainDb(refLufs - srcLufs);
    return { ...seg, gainDb: matchedGain };
  });
}

/**
 * 单一真相函数：精确计算混剪成片在微变速 (atempo) 与片尾拼接后的真实输出播放秒数。
 */
export function computeWallClockDurationSec(
  segments: MashupSegmentDto[],
  speedRatio: number,
): number {
  const safeSpd = Math.max(0.5, Math.min(2.0, Number.isFinite(speedRatio) ? speedRatio : 1.0));
  const total = segments.reduce(
    (acc, s) => acc + (s.role === "outro" ? s.durationSec : s.durationSec / safeSpd),
    0,
  );
  return Math.round(total * 100) / 100;
}

export function buildDedupRecipe(
  clipNo: number,
  depthMode: MashupDepthMode,
  enableTransitionWhoosh: boolean,
): MashupDedupRecipeDto {
  const seed =
    clipNo * 997 + (depthMode === "deep_remix" ? 131 : depthMode === "long_mine" ? 277 : 17);
  if (depthMode === "hook_swap") {
    return {
      speedRatio: 1.0,
      zoomRatio: 1.0,
      eqBrightness: 0,
      eqContrast: 1.0,
      eqSaturation: 1.0,
      filmGrainStrength: 0,
      addTransitionWhoosh: enableTransitionWhoosh,
      horizontalFlip: false,
      seed,
    };
  }
  const idx = (clipNo - 1) % MASHUP_POLICY.DEEP_SPEEDS.length;
  const brightPool = [-0.012, -0.006, 0.006, 0.012, 0.008, -0.008];
  const contrastPool = [1.01, 1.015, 1.02, 1.025, 1.03, 1.018];
  const satPool = [1.02, 1.03, 1.04, 1.05, 1.025, 1.035];
  const grainPool = [2, 3, 2, 4, 3, 2];

  return {
    speedRatio: MASHUP_POLICY.DEEP_SPEEDS[idx],
    zoomRatio: MASHUP_POLICY.DEEP_ZOOMS[idx],
    eqBrightness: brightPool[idx % brightPool.length],
    eqContrast: contrastPool[idx % contrastPool.length],
    eqSaturation: satPool[idx % satPool.length],
    filmGrainStrength: grainPool[idx % grainPool.length],
    addTransitionWhoosh: enableTransitionWhoosh,
    horizontalFlip: false,
    seed,
  };
}

export function pickBestOutroForOrientation(
  outros: OutroItemDto[],
  orientation: "portrait" | "landscape",
  slotIndex: number,
  mode: MashupOutroSelectionMode = "auto",
): OutroItemDto | null {
  if (outros.length === 0) return null;
  const targetOrient =
    mode === "force_portrait"
      ? "portrait"
      : mode === "force_landscape"
      ? "landscape"
      : orientation;
  const matched = outros.filter((o) =>
    targetOrient === "landscape" ? o.width >= o.height : o.height >= o.width,
  );
  const pool = matched.length > 0 ? matched : outros;
  return pool[slotIndex % pool.length];
}
