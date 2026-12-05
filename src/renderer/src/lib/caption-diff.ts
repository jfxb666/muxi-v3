/**
 * 改版保存后，字幕坐标变了多少（SPEC-10 §26.48）。
 *
 * 字幕由服务端在改版时重算（§26.47），但用户看不到「重算动了几条」——他改的是片段，
 * 字幕是被动跟着变的。不告诉他，就得靠下次烧录才发现字幕整块挪了位置。
 *
 * 只比较「坐标与文本」，不猜用户意图：文本相同但时间不同算「挪位」，文本变了算
 * 「改字」。条数增减单独计数，因为「少了一条」和「挪了一条」是两种问题。
 */

export interface CaptionLike {
  startMs: number;
  endMs: number;
  text: string;
}

export interface CaptionDiff {
  before: number;
  after: number;
  moved: number;
  edited: number;
  added: number;
  removed: number;
}

function keyOf(caption: CaptionLike): string {
  return `${caption.startMs}-${caption.endMs}-${caption.text}`;
}

/**
 * 按「同一段文本的第 n 次出现」配对，避免把两条相同文本的字幕混成一条。
 * 配对只看文本：文本相同 → 比坐标，坐标相同算没动、不同算挪位；文本变了算改字。
 */
export function captionDiff(before: CaptionLike[], after: CaptionLike[]): CaptionDiff {
  const byText = new Map<string, CaptionLike[]>();
  for (const caption of after) {
    const list = byText.get(caption.text) ?? [];
    list.push(caption);
    byText.set(caption.text, list);
  }

  let moved = 0;
  let unchanged = 0;
  const matched = new Set<CaptionLike>();
  for (const old of before) {
    const candidates = byText.get(old.text) ?? [];
    const hit = candidates.find((item) => !matched.has(item));
    if (hit === undefined) continue;
    matched.add(hit);
    if (hit.startMs === old.startMs && hit.endMs === old.endMs) unchanged += 1;
    else moved += 1;
  }

  const unmatchedAfter = after.filter((caption) => !matched.has(caption));
  // 文本变了的按「改字」算：同一条字幕改了错别字，比「删一条加一条」更接近事实。
  const edited = Math.min(before.length - moved - unchanged, unmatchedAfter.length);
  return {
    before: before.length,
    after: after.length,
    moved,
    edited,
    added: unmatchedAfter.length - edited,
    removed: before.length - moved - unchanged - edited,
  };
}

export function captionDiffChanged(diff: CaptionDiff): boolean {
  return diff.moved + diff.edited + diff.added + diff.removed > 0;
}

/** 中文一句话；没有变化返回 null（不占提示位）。 */
export function captionDiffNote(diff: CaptionDiff): string | null {
  if (diff.before === 0 && diff.after === 0) return null;
  if (!captionDiffChanged(diff)) return null;
  const parts: string[] = [];
  if (diff.moved > 0) parts.push(`${diff.moved} 条坐标跟着变了`);
  if (diff.edited > 0) parts.push(`${diff.edited} 条文本不同`);
  if (diff.added > 0) parts.push(`多出 ${diff.added} 条`);
  if (diff.removed > 0) parts.push(`少了 ${diff.removed} 条`);
  return `字幕 ${diff.before} → ${diff.after} 条：${parts.join("、")}（烧录前确认一次）`;
}

/** 供逐字比对的稳定键，测试里也用得到。 */
export function captionKey(caption: CaptionLike): string {
  return keyOf(caption);
}
