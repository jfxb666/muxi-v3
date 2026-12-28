import { describe, expect, it } from "vitest";
import {
  getPlanShortfallWarnings,
  reconcileLockedClipNos,
} from "../../src/renderer/src/components/MashupStep2Review";

describe("混剪审片跨会话兼容性", () => {
  it("保留本次会话内的锁定，切换会话时仅认新会话已保存的锁定", () => {
    const clips = [{ no: 1 }, { no: 2, locked: true }];
    expect(reconcileLockedClipNos([1, 3], false, clips)).toEqual([1, 2]);
    expect(reconcileLockedClipNos([1, 3], true, clips)).toEqual([2]);
    expect(getPlanShortfallWarnings([" ", " 前贴不足 "])).toEqual({ warnings: ["前贴不足"], isFallback: false });
    expect(getPlanShortfallWarnings(null).isFallback).toBe(true);
  });
});
