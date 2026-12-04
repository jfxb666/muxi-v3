/**
 * 段级草稿的本地暂存。
 *
 * 现状的失败方式：面板切到别的计划、或页面刷新一下，正在改的段就回滚成基线，用户得重来。
 * 但这不能简单「存下来就恢复」——版本链在动：用户在别处「重生成」出一版，基线内容就变了，
 * 此时恢复旧草稿等于把用户的改动盖在**另一份**内容上，比丢改动更糟。
 *
 * 所以规则只有一条：**基线版本号必须完全一致才恢复**，不一致就直接丢弃并说清原因。
 */
import type { DraftSegment } from "../components/EditPlanSegmentEditor";

export type DraftRestoreReason = "restored" | "missing" | "stale" | "corrupt";

export interface DraftRecord {
  planId: string;
  planVersion: number;
  savedAt: string;
  segments: DraftSegment[];
}

export interface DraftStoreLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function draftKey(planId: string): string {
  return `muxi.segmentDraft.${planId}`;
}

const ROLES = new Set(["hook", "body", "ending", "outro"]);

function isValidSegment(value: unknown): value is DraftSegment {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.assetId === "string" &&
    item.assetId.length > 0 &&
    typeof item.srcInMs === "number" &&
    Number.isFinite(item.srcInMs) &&
    typeof item.srcOutMs === "number" &&
    Number.isFinite(item.srcOutMs) &&
    item.srcOutMs > item.srcInMs &&
    typeof item.role === "string" &&
    ROLES.has(item.role) &&
    (item.audioMode === "source" || item.audioMode === "mute")
  );
}

export function saveDraft(store: DraftStoreLike, record: DraftRecord): void {
  // 空草稿没有恢复价值，直接删键：否则会留下「恢复出 0 段」的怪状态。
  if (record.segments.length === 0) {
    store.removeItem(draftKey(record.planId));
    return;
  }
  store.setItem(draftKey(record.planId), JSON.stringify(record));
}

export function clearDraft(store: DraftStoreLike, planId: string): void {
  store.removeItem(draftKey(planId));
}

export function loadDraft(
  store: DraftStoreLike,
  input: { planId: string; planVersion: number },
): { draft: DraftRecord | null; reason: DraftRestoreReason } {
  const raw = store.getItem(draftKey(input.planId));
  if (!raw) return { draft: null, reason: "missing" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    store.removeItem(draftKey(input.planId));
    return { draft: null, reason: "corrupt" };
  }

  const record = parsed as Partial<DraftRecord>;
  const segments = Array.isArray(record.segments) ? record.segments : null;
  if (
    record.planId !== input.planId ||
    typeof record.planVersion !== "number" ||
    typeof record.savedAt !== "string" ||
    !segments ||
    segments.length === 0 ||
    !segments.every(isValidSegment)
  ) {
    store.removeItem(draftKey(input.planId));
    return { draft: null, reason: "corrupt" };
  }

  if (record.planVersion !== input.planVersion) {
    // 基线变了：旧草稿指向的内容已经不存在，留着只会误导下次恢复。
    store.removeItem(draftKey(input.planId));
    return { draft: null, reason: "stale" };
  }

  return { draft: { planId: record.planId, planVersion: record.planVersion, savedAt: record.savedAt, segments }, reason: "restored" };
}

export function restoreNote(reason: DraftRestoreReason): string {
  switch (reason) {
    case "restored":
      return "已恢复上次未保存的段改动（基线版本未变）";
    case "stale":
      return "上次的段改动已丢弃：这条计划的基线已经换成新版本";
    case "corrupt":
      return "上次的段改动已丢弃：暂存内容无法解析";
    case "missing":
    default:
      return "";
  }
}
