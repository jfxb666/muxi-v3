/**
 * 失败时那份草稿的轨结构（§26.62）。
 *
 * 为什么值得单独一个函数：这些信息只有在草稿已经写出来、但后续检查没过的失败里才有，
 * 位置在 `job.facts.errorDetails.tracks`。卡片上要么给出「几轨、各多少条」，要么整段不出现
 * ——「轨结构未知」这种半截话会把「没读取」和「读到了但为空」混在一起。
 */

export interface FailureTrackFact {
  id: string;
  /** 该轨上的条目数；读不出来是 null（与 0 不同：0 是「确实空轨」）。 */
  entries: number | null;
}

export interface FailureDraftFacts {
  draftPath: string | null;
  stage: string | null;
  tracks: FailureTrackFact[];
  /** 计划要求的轨（主轨/片尾/模板）；旧数据没有这个字段时为空数组。 */
  expected: FailureTrackFact[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trackFacts(value: unknown): FailureTrackFact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) return [];
    const entries = typeof entry.entries === "number" && Number.isFinite(entry.entries) && entry.entries >= 0 ? entry.entries : null;
    return [{ id, entries }];
  });
}

/** 从任务的失败详情里取出草稿现场；没有草稿信息时返回 null（调用方据此整段不渲染）。 */
export function failureDraft(job: { facts?: unknown } | null | undefined): FailureDraftFacts | null {
  if (!isRecord(job?.facts)) return null;
  const details = job.facts.errorDetails;
  if (!isRecord(details)) return null;
  const tracks = trackFacts(details.tracks);
  const draftPath = typeof details.draftPath === "string" && details.draftPath.trim() ? details.draftPath : null;
  const stage = typeof details.stage === "string" && details.stage.trim() ? details.stage : null;
  const expected = trackFacts(details.expected);
 
  if (!draftPath && tracks.length === 0 && expected.length === 0) return null;
  return { draftPath, stage, tracks, expected };
}

/** 一行话：先说几轨，再说条目分布；读不出条目数的轨单独计数，不混进 0。 */
export function failureDraftText(facts: FailureDraftFacts | null): string | null {
  if (!facts) return null;
  if (facts.tracks.length === 0) return facts.draftPath ? "失败时草稿保留在磁盘上（轨结构没读出来）" : null;
  const known = facts.tracks.filter((track) => track.entries !== null);
  const unknown = facts.tracks.length - known.length;
  const parts = known.map((track) => `${track.id} ${String(track.entries)} 条`);
  if (unknown > 0) parts.push(`${String(unknown)} 轨条目数未知`);
  const stage = facts.stage ? `（停在 ${facts.stage} 检查）` : "";
  const gap = failureDraftGap(facts);
  return `失败时草稿 ${String(facts.tracks.length)} 轨${stage}：${parts.join(" · ")}` + (gap ? `（${gap}）` : "");
}

/**
 * 失败时草稿与计划要求的差集（§26.64）。
 *
 * 结构自查失败最常见的原因是「少了一条轨」——计划要 main + outro + template，草稿里只有两条。
 * 差集能把「结构不合法」那句抽象结论翻译成「少了 template 轨」，用户据此知道该改哪一项。
 * 没有 expected（旧任务、非草稿失败）时不猜，返回 null。
 */
export function failureDraftGap(facts: FailureDraftFacts | null): string | null {
  if (!facts || facts.expected.length === 0) return null;
  const actual = new Set(facts.tracks.map((track) => track.id));
  const wanted = new Set(facts.expected.map((track) => track.id));
  const missing = [...wanted].filter((id) => !actual.has(id));
  const extra = [...actual].filter((id) => !wanted.has(id));
  if (missing.length === 0 && extra.length === 0) return null;
  const parts: string[] = [];
  if (missing.length > 0) parts.push("少了 " + missing.join("/") + " 轨");
  if (extra.length > 0) parts.push("多出 " + extra.join("/") + " 轨");
  return parts.join("，");
}
