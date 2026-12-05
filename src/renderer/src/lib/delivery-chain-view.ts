import type { DeliveryChainHistoryDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 方案级交付史的口径（SPEC-10 §25.142）。
 *
 * 计划粒度的徽标只回答「这一版交过几次」；用户要的是「这个方案交过几次、哪一版成的」。
 * 版本链上的失败不会因为后一版成功而消失，这里也不做这种吞并。
 */

const STATUS_COPY: Record<string, string> = {
  succeeded: "成功",
  failed: "失败",
  cancelled: "取消",
  queued: "排队",
  running: "进行中",
  verifying: "校验中",
};

function statusText(status: string): string {
  return STATUS_COPY[status] ?? status;
}

function stamp(iso: string | null): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "—";
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 一句话概括；没有交付过时明说，而不是留空。
 *
 * `limit` 是读取时的条数上限：读回正好 N 条时可能还有更早的没读，标题必须说出来，
 * 否则「交付史 20 条」会被读成「一共 20 条」（§26.114）。
 */
export function chainSummary(history: DeliveryChainHistoryDto, limit?: number): string {
  const { entries, versions } = history;
  if (entries.length === 0) return "这个方案还没交过";
  const capped = typeof limit === "number" && limit > 0 && entries.length >= limit ? `（只读最近 ${limit} 条）` : "";
  const latest = entries[0];
  const versionRange = versions.length > 1 ? `（v${versions[0]}–v${versions[versions.length - 1]}）` : "";
  return `交付史 ${entries.length} 条${versionRange}${capped} · 最近 v${latest.planVersion} ${latest.target} ${statusText(latest.status)}（第 ${latest.attempt} 次）`;
}

/** 逐条列表；`limit` 只截显示，不改变 summary 的计数口径。截断时末行说明还有几条没显示。 */
export function chainLines(history: DeliveryChainHistoryDto, limit = 8): string[] {
  const shown = history.entries.slice(0, Math.max(limit, 1)).map((entry) => {
    const error = entry.errorCode ? ` · ${entry.errorCode}` : "";
    return `v${entry.planVersion} · ${entry.target} · ${statusText(entry.status)} · 第 ${entry.attempt} 次 · ${stamp(entry.finishedAt ?? entry.startedAt)}${error}`;
  });
  if (history.entries.length > shown.length) shown.push(`…还有 ${history.entries.length - shown.length} 条未显示`);
  return shown;
}
