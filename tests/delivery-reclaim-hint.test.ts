import { describe, expect, it } from "vitest";
import type { DeliveryDiagnosticsDto } from "../src/shared/schemas/delivery-ipc";
import { RECLAIM_HINT_WINDOW_MS, reclaimHint } from "../src/renderer/src/lib/delivery-reclaim-hint";

function withReclaim(records: DeliveryDiagnosticsDto["reclaim"]["records"]): DeliveryDiagnosticsDto {
  return { reclaim: { records, lastAt: records[0]?.createdAt ?? null } } as unknown as DeliveryDiagnosticsDto;
}

const NOW = Date.parse("2026-12-05T10:00:00.000Z");

describe("「产物不见了」的第一嫌疑人（§25.137）", () => {
  it("24 小时内的清理会说清时间、人和数量", () => {
    const hint = reclaimHint(
      withReclaim([
        {
          id: "r1",
          requestedBy: "alice@design-box",
          removedCount: 2,
          removedBytes: 2048,
          createdAt: "2026-12-05T09:00:00.000Z",
        },
      ]),
      NOW,
    );
    expect(hint).toBe("1 小时前alice@design-box 清理过 2 项（2.0 KB）：产物不见了先看这条");
  });

  it("超过时间窗就不提：三个月前的清理与今天的失败无关", () => {
    const hint = reclaimHint(
      withReclaim([
        {
          id: "r1",
          requestedBy: "alice@design-box",
          removedCount: 2,
          removedBytes: 2048,
          createdAt: new Date(NOW - RECLAIM_HINT_WINDOW_MS - 60_000).toISOString(),
        },
      ]),
      NOW,
    );
    expect(hint).toBeNull();
  });

  it("身份缺失时不写 unknown，只说时间与数量", () => {
    const hint = reclaimHint(
      withReclaim([
        { id: "r1", requestedBy: "unknown", removedCount: 1, removedBytes: 512, createdAt: "2026-12-05T09:59:40.000Z" },
      ]),
      NOW,
    );
    expect(hint).toContain("刚刚清理过 1 项");
    expect(hint).not.toContain("unknown");
  });

  it("没有记录或时间坏掉时保持沉默", () => {
    expect(reclaimHint(withReclaim([]), NOW)).toBeNull();
    expect(reclaimHint(null, NOW)).toBeNull();
    expect(
      reclaimHint(
        withReclaim([{ id: "r1", requestedBy: "a@b", removedCount: 1, removedBytes: 1, createdAt: "nonsense" }]),
        NOW,
      ),
    ).toBeNull();
  });

  it("时钟回拨当成刚发生：宁可多提一句也不沉默", () => {
    const hint = reclaimHint(
      withReclaim([
        {
          id: "r1",
          requestedBy: "a@b",
          removedCount: 3,
          removedBytes: 1024,
          createdAt: new Date(NOW + 3_600_000).toISOString(),
        },
      ]),
      NOW,
    );
    expect(hint).toContain("刚刚");
    expect(hint).toContain("3 项");
  });
});
