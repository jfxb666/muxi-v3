import { describe, expect, it } from "vitest";
import { buildCepSpec } from "./helpers/cep-fixture";
import { snapSpecToSilence, type SilenceRange } from "../src/main/edit-plan/audio-snap";

/**
 * 音頻落点吸附（旧版 audio-snap 的等价物）。
 *
 * 这些用例都在守同一件事：吸附只改「切点」，不改别的，也不能因为想挪就挪过头。
 */

const SECOND = 1000;

function specWith(segments: Array<{ assetId: string; srcInMs: number; srcOutMs: number }>) {
  const base = buildCepSpec();
  return {
    ...base,
    segments: segments.map((segment, index) => ({
      ...base.segments[0]!,
      index,
      assetId: segment.assetId,
      srcInMs: segment.srcInMs,
      srcOutMs: segment.srcOutMs,
      role: index === 0 ? ("hook" as const) : ("body" as const),
    })),
    sources: [
      { ...base.sources[0]!, assetId: "a1" },
      { ...base.sources[0]!, assetId: "a2", relPath: "media/a2.mp4" },
    ],
  };
}

describe("音频落点吸附", () => {
  it("切点在静音区间之后 80ms：挪进静音内部", () => {
    const spec = specWith([{ assetId: "a1", srcInMs: 0, srcOutMs: 5 * SECOND }]);
    const silences: Record<string, SilenceRange[]> = { a1: [{ startMs: 4_900, endMs: 4_980 }] };

    const result = snapSpecToSilence(spec, silences, { toleranceMs: 300 });

    const out = result.spec.segments[0]!;
    expect(out.srcOutMs).toBeLessThan(5 * SECOND);
    expect(out.srcOutMs).toBeGreaterThanOrEqual(4_900);
    expect(result.changes).toEqual([
      expect.objectContaining({ segmentIndex: 0, edge: "out", fromMs: 5 * SECOND, toMs: out.srcOutMs }),
    ]);
  });

  it("切点本来就在静音里：不动（挪反而制造偏移）", () => {
    const spec = specWith([{ assetId: "a1", srcInMs: 0, srcOutMs: 4_100 }]);
    const silences: Record<string, SilenceRange[]> = { a1: [{ startMs: 4 * SECOND, endMs: 4_200 }] };

    const result = snapSpecToSilence(spec, silences);

    expect(result.spec.segments[0]!.srcOutMs).toBe(4_100);
    expect(result.changes).toEqual([]);
  });

  it("超出容差就不动，也不报「跳过」——那不是失败，是本来就不该动", () => {
    const spec = specWith([{ assetId: "a1", srcInMs: 0, srcOutMs: 5 * SECOND }]);
    const silences: Record<string, SilenceRange[]> = { a1: [{ startMs: 3 * SECOND, endMs: 3_100 }] };

    const result = snapSpecToSilence(spec, silences, { toleranceMs: 200 });

    expect(result.spec.segments[0]!.srcOutMs).toBe(5 * SECOND);
    expect(result.changes).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("吸附会把这一段压到短于下限：不吸，并说明原因", () => {
    // 段只有 600ms，入点若吸到 400ms 处就只剩 200ms。
    const spec = specWith([{ assetId: "a1", srcInMs: 0, srcOutMs: 600 }]);
    const silences: Record<string, SilenceRange[]> = { a1: [{ startMs: 380, endMs: 500 }] };

    const result = snapSpecToSilence(spec, silences, { toleranceMs: 400, minSegmentMs: 500 });

    expect(result.spec.segments[0]!.srcInMs).toBe(0);
    expect(result.skipped.some((entry) => entry.segmentIndex === 0 && entry.edge === "in")).toBe(true);
  });

  it("多段各自吸附：只动有静音数据的那一段，其余原样", () => {
    const spec = specWith([
      { assetId: "a1", srcInMs: 0, srcOutMs: 5 * SECOND },
      { assetId: "a2", srcInMs: 0, srcOutMs: 5 * SECOND },
    ]);
    const silences: Record<string, SilenceRange[]> = { a1: [{ startMs: 4_900, endMs: 4_980 }] };

    const result = snapSpecToSilence(spec, silences, { toleranceMs: 300 });

    expect(result.spec.segments[0]!.srcOutMs).not.toBe(5 * SECOND);
    expect(result.spec.segments[1]!.srcOutMs).toBe(5 * SECOND);
    expect(result.skipped).toEqual([expect.objectContaining({ segmentIndex: 1, edge: "in" })]);
  });

  it("返回值是新对象：不改调用方手里的原 spec", () => {
    const spec = specWith([{ assetId: "a1", srcInMs: 0, srcOutMs: 5 * SECOND }]);
    const before = JSON.stringify(spec);

    snapSpecToSilence(spec, { a1: [{ startMs: 4 * SECOND, endMs: 4_200 }] });

    expect(JSON.stringify(spec)).toBe(before);
  });
});
