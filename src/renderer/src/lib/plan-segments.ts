import type { EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 交付成功后，卡片只说 succeeded。可用户真正要核对的是「成片第 2 段到底用了哪条
 * 素材的哪一段」——这个信息在 `plan.spec.segments` 与 `plan.spec.sources` 里齐备，
 * 只是没有任何入口展示。数据本来就在，缺的是一张只读表。
 *
 * 这里**不信任** spec 的形状：它在 DTO 里是 `Record<string, unknown>`，可能来自旧版
 * schema 或手工写入。解析失败的行不静默丢弃，而是计入 `unparsed`，让界面上能说
 * 「有 1 段无法解析」，而不是让人以为计划只有两段。
 */
export interface SegmentRow {
  index: number;
  role: string;
  assetLabel: string;
  srcInMs: number;
  srcOutMs: number;
  durationMs: number;
  continuity: string;
  audioMode: string;
  /** 该段引用的素材在 `sources` 里找不到对应项，取不到文件名。 */
  missingSource: boolean;
}

export interface SegmentTable {
  rows: SegmentRow[];
  unparsed: number;
}

export const ROLE_LABELS: Record<string, string> = {
  hook: "开场",
  body: "主体",
  ending: "结尾",
  outro: "片尾",
};

export function assetLabelFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function segmentRows(plan: Pick<EditPlanViewDto, "spec">): SegmentTable {
  const spec = (plan.spec ?? {}) as { sources?: unknown; segments?: unknown };

  const labels = new Map<string, string>();
  if (Array.isArray(spec.sources)) {
    for (const source of spec.sources) {
      if (!source || typeof source !== "object") continue;
      const item = source as Record<string, unknown>;
      const id = readString(item.assetId);
      const relPath = readString(item.relPath);
      if (id && relPath) labels.set(id, assetLabelFromPath(relPath));
    }
  }

  const rows: SegmentRow[] = [];
  let unparsed = 0;
  const segments = Array.isArray(spec.segments) ? spec.segments : [];
  for (const raw of segments) {
    if (!raw || typeof raw !== "object") {
      unparsed += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const index = readNumber(item.index);
    const assetId = readString(item.assetId);
    const srcInMs = readNumber(item.srcInMs);
    const srcOutMs = readNumber(item.srcOutMs);
    if (index === null || !assetId || srcInMs === null || srcOutMs === null || srcOutMs <= srcInMs) {
      unparsed += 1;
      continue;
    }
    rows.push({
      index,
      role: readString(item.role) ?? "body",
      assetLabel: labels.get(assetId) ?? (assetId.length > 12 ? `${assetId.slice(0, 12)}…` : assetId),
      srcInMs,
      srcOutMs,
      durationMs: srcOutMs - srcInMs,
      continuity: readString(item.continuity) ?? "hard_cut",
      audioMode: readString(item.audioMode) ?? "source",
      missingSource: !labels.has(assetId),
    });
  }

  rows.sort((left, right) => left.index - right.index);
  return { rows, unparsed };
}

/** 一句话概况；空计划返回 `null`，让调用点显示「还没有片段」而不是「0 段」。 */
export function segmentSummary(table: SegmentTable): string | null {
  if (table.rows.length === 0) return null;
  const totalMs = table.rows.reduce((sum, row) => sum + row.durationMs, 0);
  const cuts = table.rows.filter((row) => row.continuity === "hard_cut").length;
  const muted = table.rows.filter((row) => row.audioMode === "mute").length;
  const parts = [`${table.rows.length} 段`, `共 ${(totalMs / 1000).toFixed(1)} 秒`];
  if (cuts > 0) parts.push(`${cuts} 处硬切`);
  if (muted > 0) parts.push(`${muted} 段静音`);
  else parts.push("全部保留原声");
  if (table.unparsed > 0) parts.push(`${table.unparsed} 段无法解析`);
  return parts.join(" · ");
}

/**
 * 字幕概况（§25.123）：CEP 里有字幕时必须**说清楚它是哪种**。
 *
 * `oversight_only` 只做校对参考——剪映适配器不写字幕轨，成片里没有烧录字幕；
 * 把「有字幕」和「有烧录字幕」混为一谈，是最容易让人白跑一趟的误会。
 */
export function captionNote(plan: Pick<EditPlanViewDto, "spec">): string | null {
  const holding = (plan.spec ?? {}) as { captions?: unknown };
  const value = holding.captions;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const captions = value as { mode?: unknown; source?: unknown; segments?: unknown };
  const segments = Array.isArray(captions.segments) ? captions.segments : [];
  if (segments.length === 0) return null;
  const modeLabel = readString(captions.mode) === "burned_in" ? "烧录进画面" : "校对用，不烧录";
  const sourceLabel = readString(captions.source) === "ocr" ? "来自对白转写" : "手工填写";
  return `${segments.length} 条字幕（${modeLabel} · ${sourceLabel}）`;
}
