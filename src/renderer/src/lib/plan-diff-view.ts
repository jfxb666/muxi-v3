import type { ChangedSegmentDto, DiffSegmentRefDto, EditPlanDiffDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 版本差异的展示层模型。
 *
 * 后端的 compareEditPlans 已经算准了加减改，但它只给下标与字段名；界面上真正
 * 需要的是「第几段、换成什么素材、改了什么」——这里负责这段翻译，并且对未知
 * 字段名一律原样透出，不猜、不吞。
 */

export type DiffRowKind = "added" | "removed" | "changed";

export interface DiffRow {
  kind: DiffRowKind;
  index: number;
  text: string;
}

const ROLE_LABEL: Record<string, string> = {
  hook: "钩子",
  body: "主体",
  ending: "结尾",
  outro: "片尾",
};

const AUDIO_LABEL: Record<string, string> = {
  source: "原声",
  mute: "静音",
};

const FIELD_LABEL: Record<string, string> = {
  srcInMs: "入点",
  srcOutMs: "出点",
  assetId: "素材",
  role: "角色",
  audioMode: "音轨",
  continuity: "衔接",
  speed: "速度",
};

function seconds(ms: number): string {
  return (ms / 1000).toFixed(1) + "s";
}

export function segmentText(ref: DiffSegmentRefDto): string {
  const role = ROLE_LABEL[ref.role] ?? ref.role;
  const audio = AUDIO_LABEL[ref.audioMode] ?? ref.audioMode;
  return ref.assetId + " · " + seconds(ref.srcInMs) + "–" + seconds(ref.srcOutMs) + " · " + role + " · " + audio;
}

export function fieldText(field: string): string {
  return FIELD_LABEL[field] ?? field;
}

function changedText(change: ChangedSegmentDto): string {
  const fields = change.fields.map(fieldText).join("、");
  return fields === "" ? "第 " + (change.rightIndex + 1) + " 段内容变化" : "改了 " + fields;
}

export function diffRows(diff: EditPlanDiffDto): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const ref of diff.segments.added) {
    rows.push({ kind: "added", index: ref.index, text: segmentText(ref) });
  }
  for (const ref of diff.segments.removed) {
    rows.push({ kind: "removed", index: ref.index, text: segmentText(ref) });
  }
  for (const change of diff.segments.changed) {
    rows.push({ kind: "changed", index: change.rightIndex, text: changedText(change) });
  }
  return rows.sort((left, right) => left.index - right.index);
}

export function diffRowLabel(kind: DiffRowKind): string {
  if (kind === "added") return "新增";
  if (kind === "removed") return "删除";
  return "修改";
}

/**
 * 段表一致但顺序变了，或有大段未改动，这类结论没有具体行可展开。
 */
export function diffStructuralNotes(diff: EditPlanDiffDto): string[] {
  const notes: string[] = [];
  if (diff.segments.reordered) notes.push("段顺序变了（重组而不是内容改动）");
  if (diff.segments.unchanged > 0) notes.push(diff.segments.unchanged + " 段未变");
  return notes;
}

export function diffDurationText(diff: EditPlanDiffDto): string {
  if (diff.duration.deltaMs === 0) return "时长不变（" + seconds(diff.duration.rightMs) + "）";
  const sign = diff.duration.deltaMs > 0 ? "+" : "−";
  return (
    "时长 " +
    sign +
    seconds(Math.abs(diff.duration.deltaMs)) +
    "（" +
    seconds(diff.duration.leftMs) +
    " → " +
    seconds(diff.duration.rightMs) +
    "）"
  );
}

/**
 * 一模一样的两个版本也要说清「一样」，否则用户会以为对比没跑。
 */
export function diffEmptyNotice(diff: EditPlanDiffDto): string | null {
  if (diffRows(diff).length > 0) return null;
  return diff.identicalContent
    ? "两版内容完全一致（段表、样式、交付参数都没变）"
    : "段表没有加减改，只有样式或交付参数不同";
}

/**
 * 结论行：只看用户关心的加减、改动、重排与时长。从面板里搬过来的（原来叫 describeDiff），
 * 因为它是这段文字的唯一来源，应该和 diffRows 放在一起、一起被测试。
 */
export function diffSummary(diff: EditPlanDiffDto): string {
  const parts: string[] = [];
  if (diff.segments.added.length > 0) parts.push("+" + diff.segments.added.length + " 段");
  if (diff.segments.removed.length > 0) parts.push("−" + diff.segments.removed.length + " 段");
  if (diff.segments.changed.length > 0) parts.push("改 " + diff.segments.changed.length + " 段");
  if (diff.segments.reordered) parts.push("顺序变了");
  if (parts.length === 0) parts.push(diff.identicalContent ? "与上一版完全一致" : "内容未变段表");
  return "v" + diff.left.planVersion + " → v" + diff.right.planVersion + "：" + parts.join(" / ");
}
