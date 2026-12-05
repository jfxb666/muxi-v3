import { describe, expect, it } from "vitest";
import type { DeliveryChainHistoryDto } from "../src/shared/schemas/delivery-ipc";
import { chainLines, chainSummary } from "../src/renderer/src/lib/delivery-chain-view";

function history(overrides: Partial<DeliveryChainHistoryDto> = {}): DeliveryChainHistoryDto {
  return { variantId: "v1", versions: [1, 2], entries: [], ...overrides };
}

const entry = (overrides = {}) => ({
  planId: "plan_a",
  planVersion: 1,
  target: "mp4" as const,
  status: "failed",
  attempt: 1,
  startedAt: "2026-12-05T07:00:00.000Z",
  finishedAt: "2026-12-05T07:01:00.000Z",
  errorCode: "ffmpeg_exit" as string | null,
  ...overrides,
});

describe("方案级交付史的口径", () => {
  it("没交过时明说，而不是留一句空的「交付史 0 条」", () => {
    expect(chainSummary(history())).toBe("这个方案还没交过");
    expect(chainLines(history())).toEqual([]);
  });

  it("跨版本时给出范围，并点名最近一条是哪一版", () => {
    const summary = chainSummary(
      history({
        entries: [
          entry({ planVersion: 2, status: "succeeded", attempt: 2, errorCode: null }),
          entry({ planVersion: 1 }),
        ],
      }),
    );
    expect(summary).toContain("（v1–v2）");
    expect(summary).toContain("最近 v2 mp4 成功（第 2 次）");
  });

  it("只有一版时不写范围（v3–v3 是噪音）", () => {
    const summary = chainSummary(history({ versions: [3], entries: [entry({ planVersion: 3 })] }));
    expect(summary).not.toContain("–");
    expect(summary).not.toContain("（v3");
    expect(summary).toContain("1 条");
  });

  it("逐条写清版本、目标、状态、第几次、时间；有错误码才带出来", () => {
    const lines = chainLines(
      history({ entries: [entry({ planVersion: 2, status: "succeeded", errorCode: null }), entry()] }),
      8,
    );
    expect(lines[0]).toMatch(/^v2 · mp4 · 成功 · 第 1 次 · \d\d-\d\d \d\d:\d\d$/);
    expect(lines[1]).toContain("ffmpeg_exit");
  });

  it("limit 只截显示，摘要仍按全量计数", () => {
    const entries = [entry({ planVersion: 3 }), entry({ planVersion: 2 }), entry({ planVersion: 1 })];
    const data = history({ entries, versions: [1, 2, 3] });
    expect(chainLines(data, 2)).toHaveLength(2);
    expect(chainSummary(data)).toContain("3 条");
  });

  it("未知状态原样显示，不猜成「成功」；坏时间写破折号", () => {
    const lines = chainLines(history({ entries: [entry({ status: "weird", finishedAt: null, startedAt: "bad" })] }));
    expect(lines[0]).toContain("weird");
    expect(lines[0]).toContain("—");
  });
});
