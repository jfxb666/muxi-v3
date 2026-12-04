import { describe, expect, it } from "vitest";
import { QUIET_HEARTBEAT_MS, heartbeatNote } from "../src/renderer/src/lib/delivery-queue";

/**
 * 「running 不代表还活着」——心跳是唯一能区分「在跑」与「子进程已死」的证据。
 *
 * 这组用例守的不是措辞，而是三条规矩：
 * 1. 只对进行中说话（终态任务没有心跳可言）；
 * 2. 没有心跳时间戳就沉默，不写「0 秒前」冒充正常；
 * 3. 阈值内沉默，否则真正的问题行会被「刚刚有动静」淹掉。
 */

const NOW = Date.parse("2026-12-05T02:00:00.000Z");

function job(overrides: Partial<{ status: string; heartbeatAt: string | null }> = {}) {
  return { status: "running", heartbeatAt: "2026-12-05T01:58:00.000Z", ...overrides } as {
    status: "running" | "verifying" | "succeeded" | "failed" | "queued" | "cancelled";
    heartbeatAt: string | null;
  };
}

describe("心跳停顿提示（SPEC-10 §25.105）", () => {
  it("超过阈值就说出停了多久", () => {
    expect(heartbeatNote(job({ heartbeatAt: "2026-12-05T01:48:00.000Z" }), NOW)).toBe(
      "已 12 分钟没有心跳（执行进程可能已卡住）",
    );
  });

  it("阈值内保持沉默", () => {
    expect(QUIET_HEARTBEAT_MS).toBe(120_000);
    expect(heartbeatNote(job({ heartbeatAt: "2026-12-05T01:59:00.000Z" }), NOW)).toBeNull();
    // 刚好卡在阈值上不报：报点应当晚于「还没到两分钟」。
    expect(heartbeatNote(job({ heartbeatAt: "2026-12-05T01:58:00.000Z" }), NOW)).toBeNull();
  });

  it("verifying 也算进行中", () => {
    expect(heartbeatNote(job({ status: "verifying", heartbeatAt: "2026-12-05T01:30:00.000Z" }), NOW)).toContain("30 分钟");
  });

  it("终态任务不说话——心跳对它们没有意义", () => {
    for (const status of ["succeeded", "failed", "cancelled", "queued"] as const) {
      expect(heartbeatNote(job({ status, heartbeatAt: "2026-12-05T01:00:00.000Z" }), NOW)).toBeNull();
    }
  });

  it("心跳缺失或时间戳不可解析时不写「0 秒前」", () => {
    expect(heartbeatNote(job({ heartbeatAt: null }), NOW)).toBeNull();
    expect(heartbeatNote(job({ heartbeatAt: "not-a-timestamp" }), NOW)).toBeNull();
    expect(heartbeatNote(job(), Number.NaN)).toBeNull();
  });

  it("时钟回拨时不假装刚有动静", () => {
    // 心跳"在将来"：差额为负，当作阈值内。
    expect(heartbeatNote(job({ heartbeatAt: "2026-12-05T03:00:00.000Z" }), NOW)).toBeNull();
  });

  it("阈值可注入，便于把窗口压到秒级", () => {
    expect(heartbeatNote(job({ heartbeatAt: "2026-12-05T01:59:30.000Z" }), NOW, 10_000)).toContain("30 秒");
  });
});
