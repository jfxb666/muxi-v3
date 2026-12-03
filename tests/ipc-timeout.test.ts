import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_IPC_TIMEOUT_MS,
  IpcTimeoutError,
  invokeWithTimeout,
} from "../src/renderer/src/lib/ipc-timeout";

describe("IPC 超时埋点", () => {
  it("正常返回时原样透传，且不告警", async () => {
    const warn = vi.fn();
    const times = [0, 100];
    const value = await invokeWithTimeout("evidence.transcripts", async () => ({ ok: true }), {
      slowMs: 1500,
      warn,
      now: () => times.shift() ?? 100,
    });
    expect(value).toEqual({ ok: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it("慢但成功时只告警，不打断调用", async () => {
    const warn = vi.fn();
    const times = [1000, 2600];
    const value = await invokeWithTimeout("evidence.transcripts", async () => "rows", {
      slowMs: 1500,
      warn,
      now: () => times.shift() ?? 2600,
    });
    expect(value).toBe("rows");
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0][0] as string;
    expect(message).toContain("evidence.transcripts");
    expect(message).toContain("1600ms");
  });

  it("超过上限时抛可识别的超时错误，带上已等待时间", async () => {
    let clock = 0;
    const pending = invokeWithTimeout("evidence.transcripts", () => new Promise<never>(() => {}), {
      timeoutMs: 20,
      warn: vi.fn(),
      now: () => (clock += 5),
    });
    await expect(pending).rejects.toBeInstanceOf(IpcTimeoutError);
    await expect(pending).rejects.toThrow(/evidence\.transcripts 请求超时/);
    await expect(pending).rejects.toThrow(/上限 20ms/);
    const error = await pending.catch((cause: unknown) => cause as IpcTimeoutError);
    expect(error.elapsedMs).toBeGreaterThan(0);
    expect(error.timeoutMs).toBe(20);
  });

  it("超时后原请求才 reject 也不会冒未处理的拒绝", async () => {
    let rejectLate: ((cause: Error) => void) | undefined;
    const late = new Promise<never>((_resolve, reject) => { rejectLate = reject; });
    const pending = invokeWithTimeout("evidence.transcripts", () => late, {
      timeoutMs: 10,
      warn: vi.fn(),
    });
    await expect(pending).rejects.toBeInstanceOf(IpcTimeoutError);
    // 超时之后原请求才失败：这一下不能再抛到进程层。
    expect(() => rejectLate?.(new Error("迟到的失败"))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

  it("默认上限是 8 秒，够覆盖一次慢查询但不会让界面无限等", () => {
    expect(DEFAULT_IPC_TIMEOUT_MS).toBe(8000);
  });
});
