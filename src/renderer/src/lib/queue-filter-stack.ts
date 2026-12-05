/**
 * 筛选栈（§26.139 / §26.144）。
 *
 * 队列有两层筛选：计划维度（`planView`，含「只看某个计划」）与失败归组（`filter`）。
 * 两层各自带清除按钮时，同时开着很难知道「到底筛了几层、都在筛什么」——
 * 更糟的是只清一层时看不出还剩几层。这里把两层收成一句话 + 一次清除。
 */
export interface FilterStackLayers {
  /** 计划维度的文案（如「已取代 3」或「只看 …a4xb6t」）；不筛时为 null。 */
  plan: string | null;
  /** 失败归组的文案（如「环境类 2」）；不筛时为 null。 */
  group: string | null;
}

export interface FilterStackTotals {
  /** 筛完之后还显示几条。 */
  shown: number;
  /** 队列总条数（筛之前）。 */
  total: number;
}

export interface FilterStack {
  /** 开着的层数；0 表示没有筛选。 */
  count: number;
  /** 一行文案；无筛选时为空串。 */
  text: string;
  /** 各层原文，供 UI 逐层展示（顺序固定：计划维度 → 失败归组）。 */
  layers: string[];
}

function clean(value: string | null): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

export function filterStack(layers: FilterStackLayers, totals?: FilterStackTotals): FilterStack {
  // 筛选之后最常被问的是「我是不是漏看了」，所以带上「显示几条 / 共几条」（§26.140）。
  const shown = totals && Number.isFinite(totals.shown) && totals.shown >= 0 ? Math.floor(totals.shown) : null;
  const total = totals && Number.isFinite(totals.total) && totals.total >= 0 ? Math.floor(totals.total) : null;
  const coverage = shown !== null && total !== null && shown < total ? "（队列 " + total + " 条中 " + shown + " 条在显示）" : "";

  const ordered = [clean(layers.plan), clean(layers.group)].filter((item) => item !== "");
  if (ordered.length === 0) return { count: 0, text: "", layers: [] };
  return {
    count: ordered.length,
    // 一层时不写「筛选 1 项」——那只是把原文又说了一遍。
    text: (ordered.length === 1 ? "筛选：" + ordered[0] : "筛选 " + ordered.length + " 项：" + ordered.join(" · ")) + coverage,
    layers: ordered,
  };
}
