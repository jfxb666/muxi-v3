import type { DraftTrack } from "./draft-manifest";

/**
 * 从 `capcut tracks <draft>` 的 JSON 里读实际轨（§26.60）。
 *
 * 这是**真的从草稿里读出来的**，不是按 CEP 算的期望值：交付侧此前只有时间线数量，
 * 看不到「主轨几段、片尾轨在不在」。capcut-cli 自己会解密 11.x 草稿，不需要我们碰
 * `draft_content.json`。
 */
export interface ActualTrack {
  index: number;
  type: string;
  name: string;
  segments: number;
  durationUs: number;
}

export function parseTracksOutput(stdout: string): ActualTrack[] | null {
  const text = stdout.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.map((item, index) => {
      const row = item as { index?: unknown; type?: unknown; name?: unknown; segments?: unknown; duration_us?: unknown };
      return {
        index: typeof row.index === "number" ? row.index : index,
        type: typeof row.type === "string" ? row.type : "unknown",
        name: typeof row.name === "string" ? row.name : "",
        segments: typeof row.segments === "number" ? row.segments : 0,
        durationUs: typeof row.duration_us === "number" ? row.duration_us : 0,
      };
    });
  } catch {
    return null;
  }
}

export interface TrackComparison {
  ok: boolean;
  expectedCount: number;
  actualCount: number;
  /** 逐条不同的说明；空数组表示一致。 */
  differences: string[];
}

/**
 * 只比「轨数」与「每条轨的条目数」。
 *
 * 不比名字：名字由适配器按 displayName 生成，改名不算错；不比时长：侧车的 sumDurationUs
 * 已经单独校过一次，这里再校会把同一个漂移报两遍。
 */
export function compareTracks(expected: DraftTrack[], actual: ActualTrack[] | null): TrackComparison {
  if (!actual) {
    return { ok: false, expectedCount: expected.length, actualCount: 0, differences: ["读不到草稿的轨信息"] };
  }
  const differences: string[] = [];
  if (actual.length !== expected.length) {
    differences.push(`轨数 ${actual.length} ≠ 期望 ${expected.length}`);
  }
  const pairs = Math.min(actual.length, expected.length);
  for (let index = 0; index < pairs; index += 1) {
    if (actual[index].segments !== expected[index].itemCount) {
      differences.push(`第 ${index + 1} 条轨条目 ${actual[index].segments} ≠ 期望 ${expected[index].itemCount}`);
    }
  }
  return { ok: differences.length === 0, expectedCount: expected.length, actualCount: actual.length, differences };
}
