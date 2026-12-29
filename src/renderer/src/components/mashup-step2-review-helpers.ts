import type {
  MashupClipDto,
  MashupEndingHookDto,
  MashupHookToBodyBridgeDto,
  MashupMidSplicePointDto,
  MashupRelayHopDto,
  MashupSegmentDto,
} from "../../../shared/duanju-ipc";

export function fmtSec(sec: number): string {
  if (!Number.isFinite(sec)) return "--";
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 防御残缺历史数据：非有限数值回退 `--`，避免 `.toFixed(1)` 抛错。 */
export function formatRelayHopSec(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}s` : "--";
}

export function originLabel(
  origin?: string,
): { text: string; tone: "ai" | "green" | "orange" | "blue" | "neutral" } {
  if (origin === "ai_vision_director") return { text: "视觉+文本导演", tone: "ai" };
  if (origin === "ai_director") return { text: "AI 导演", tone: "ai" };
  if (origin === "critic_repaired") return { text: "Critic 终审优化", tone: "green" };
  if (origin === "user_edited") return { text: "人工精修", tone: "blue" };
  if (!origin) return { text: "旧会话 · 来源未知", tone: "neutral" };
  return { text: "离线规则降级", tone: "orange" };
}

export function formatSourceRange(seg: MashupSegmentDto): string {
  return `${seg.sourceId} (${seg.trimStartSec.toFixed(1)}–${seg.trimEndSec.toFixed(1)}s)`;
}

export function findMatchingSplicePoint(
  points: MashupMidSplicePointDto[],
  previous: MashupSegmentDto,
  next: MashupSegmentDto,
): MashupMidSplicePointDto | undefined {
  return points
    .flatMap((point) => {
      if (point.sourceIdA === previous.sourceId && point.sourceIdB === next.sourceId) {
        return [{
          point,
          distance: Math.abs(point.timeA - previous.trimEndSec) + Math.abs(point.timeB - next.trimStartSec),
        }];
      }
      if (point.sourceIdB === previous.sourceId && point.sourceIdA === next.sourceId) {
        return [{
          point,
          distance: Math.abs(point.timeB - previous.trimEndSec) + Math.abs(point.timeA - next.trimStartSec),
        }];
      }
      return [];
    })
    .sort((a, b) => a.distance - b.distance)
    .find((candidate) => candidate.distance <= 2)?.point;
}

export function reconcileLockedClipNos(
  current: number[],
  sessionChanged: boolean,
  clips: Array<{ no: number; locked?: boolean }>,
  pendingBatch?: readonly number[] | null,
): number[] {
  // 编号会随删除或衍生重排。只有同一批次逐条写入期间可以忽略中间快照。
  if (!sessionChanged && pendingBatch?.length === clips.length &&
      clips.every((clip, index) => clip.no === pendingBatch[index])) return current;
  const persisted = clips.filter((clip) => clip.locked).map((clip) => clip.no);
  return !sessionChanged && persisted.length === current.length && persisted.every((no, i) => no === current[i])
    ? current : persisted;
}

export function locksAfterPartialBatch(
  allNos: number[],
  previous: number[],
  succeeded: ReadonlySet<number>,
  nextLocked: boolean,
): number[] {
  return allNos.filter((no) => succeeded.has(no) ? nextLocked : previous.includes(no));
}

/** I5: 少出片诊断只认规划器落库的真实瓶颈，不把 validation.warnings 当成少出片原因。 */
export const COUNT_SHORTFALL_FALLBACK_DIAGNOSIS =
  "受可用独立前贴数、时长区间或唯一结尾约束影响，未能凑满目标条数";

export function getPlanShortfallWarnings(planWarnings?: string[] | null): {
  warnings: string[];
  isFallback: boolean;
} {
  const warnings = (Array.isArray(planWarnings) ? planWarnings : [])
    .map((w) => (typeof w === "string" ? w.trim() : ""))
    .filter((w) => w.length > 0);
  return warnings.length > 0
    ? { warnings, isFallback: false }
    : { warnings: [COUNT_SHORTFALL_FALLBACK_DIAGNOSIS], isFallback: true };
}

export interface RelayMaterialBadge {
  materialCount: number;
  hopCount: number;
  text: string;
  kind: "multi_hop" | "single_hop";
}

/** 真实不重复、非片尾（outro）素材数：同源前贴/正片只计 1 个素材。 */
export function countDistinctClipMaterials(
  clip: Pick<MashupClipDto, "segments"> & Pick<Partial<MashupClipDto>, "relayHops">,
): number {
  const ids = new Set<string>();
  for (const seg of clip.segments ?? []) {
    if (seg.role !== "outro" && seg.sourceId) ids.add(seg.sourceId);
  }
  for (const hop of clip.relayHops ?? []) {
    if (hop?.fromSourceId) ids.add(hop.fromSourceId);
    if (hop?.toSourceId) ids.add(hop.toSourceId);
  }
  return ids.size;
}

export function getRelayMaterialBadge(
  clip: Pick<MashupClipDto, "segments" | "midSpliceCount"> &
    Pick<Partial<MashupClipDto>, "relayHops">,
): RelayMaterialBadge | null {
  const relayHops = [...(clip.relayHops ?? [])]
    .filter((hop): hop is MashupRelayHopDto => Boolean(hop) && typeof hop === "object")
    .sort((a, b) => (a.hopIndex ?? 0) - (b.hopIndex ?? 0));
  const hopCount = Math.max(relayHops.length, clip.midSpliceCount ?? 0);
  if (hopCount < 1) return null;
  const materialCount = countDistinctClipMaterials(clip);
  if (materialCount < 2) return null;
  if (hopCount >= 2) {
    return {
      materialCount,
      hopCount,
      kind: "multi_hop",
      text: `${materialCount} 素材 · ${hopCount} 棒连续接力`,
    };
  }
  return {
    materialCount,
    hopCount: 1,
    kind: "single_hop",
    text: `${materialCount} 素材 · 1 棒接力`,
  };
}

export interface CoherenceBadgeInfo {
  level: "strong" | "acceptable" | "weak";
  tone: "green" | "blue" | "red";
  label: string;
}

export function resolveCoherenceBadge(
  bridge?: Pick<MashupHookToBodyBridgeDto, "coherenceLevel" | "coherenceScore"> | null,
): CoherenceBadgeInfo | null {
  if (!bridge) return null;
  const score =
    typeof bridge.coherenceScore === "number" && Number.isFinite(bridge.coherenceScore)
      ? bridge.coherenceScore
      : undefined;
  const level =
    bridge.coherenceLevel ??
    (score === undefined ? undefined : score >= 75 ? "strong" : score >= 50 ? "acceptable" : "weak");
  if (!level) return null;
  const scoreText = score !== undefined ? `${Math.round(score)}分` : "";
  if (level === "strong") {
    return { level, tone: "green", label: scoreText ? `强咬合 · ${scoreText}` : "强咬合" };
  }
  if (level === "acceptable") {
    return { level, tone: "blue", label: scoreText ? `可衔接 · ${scoreText}` : "可衔接" };
  }
  return { level, tone: "red", label: scoreText ? `弱衔接 · ${scoreText}` : "弱衔接" };
}

export function getRelayContinuityMeta(
  status?: MashupRelayHopDto["continuityStatus"],
): { label: string; background: string; color: string } {
  if (status === "verified") {
    return {
      label: "剧情连贯认证",
      background: "var(--ios-green-tint)",
      color: "var(--ios-green-text)",
    };
  }
  if (status === "failed") {
    return {
      label: "连贯异常",
      background: "var(--ios-red-tint)",
      color: "var(--ios-red-text)",
    };
  }
  return {
    label: "证据不足",
    background: "var(--ios-orange-tint)",
    color: "var(--ios-orange-text)",
  };
}

export function formatAudioCorrPercent(audioCorr: unknown): string | null {
  if (typeof audioCorr !== "number" || !Number.isFinite(audioCorr)) return null;
  const pct = audioCorr <= 1 ? Math.round(audioCorr * 100) : Math.round(audioCorr);
  return `音轨 ${Math.max(0, Math.min(100, pct))}%`;
}

/** 第 N 棒试听/试看统一走 mid_splice + hopIndex，保证多棒逐棒触发正确棒次。 */
export function triggerRelayHopPreview(
  preview: (
    clipNo: number,
    part: "hook_splice" | "mid_splice" | "end",
    hopIndex?: number,
  ) => Promise<void> | void,
  clipNo: number,
  hopIndex: number,
): Promise<void> | void {
  return preview(clipNo, "mid_splice", hopIndex);
}

export interface EndingHookBadgeInfo {
  tone: "strong" | "medium" | "weak";
  text: string;
}

export function formatEndingHookBadge(
  hook?: Pick<MashupEndingHookDto, "strength" | "category" | "score"> | null,
): EndingHookBadgeInfo | null {
  if (!hook) return null;
  const scoreText =
    typeof hook.score === "number" && Number.isFinite(hook.score)
      ? `${hook.score.toFixed(1)}分`
      : "";
  const category = typeof hook.category === "string" ? hook.category.trim() : "";
  if (hook.strength === "strong") {
    const parts = ["强钩子", category, scoreText].filter(Boolean);
    return { tone: "strong", text: parts.join(" · ") };
  }
  if (hook.strength === "weak") {
    return {
      tone: "weak",
      text: scoreText ? `偏平淡尾 · 建议换尾 (${scoreText})` : "偏平淡尾 · 建议换尾",
    };
  }
  const parts = [category || "中等钩子", scoreText].filter(Boolean);
  return { tone: "medium", text: parts.join(" · ") };
}
