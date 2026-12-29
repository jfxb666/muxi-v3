import { describe, expect, it } from "vitest";
import {
  fmtSec,
  getPlanShortfallWarnings,
  locksAfterPartialBatch,
  reconcileLockedClipNos,
} from "../../src/renderer/src/components/MashupStep2Review";

describe("混剪审片跨会话兼容性", () => {
  it("切换会话或删除重排后只认已保存的锁定", () => {
    const clips = [{ no: 1 }, { no: 2, locked: true }];
    expect(reconcileLockedClipNos([1, 3], false, clips)).toEqual([2]);
    expect(reconcileLockedClipNos([1, 3], true, clips)).toEqual([2]);
    expect(reconcileLockedClipNos([1, 2], true, clips, [1, 2])).toEqual([2]);
    expect(reconcileLockedClipNos([1, 2, 3], false, clips, [1, 2, 3])).toEqual([2]);
  });

  it("衍生插入、相同条数重排或服务端解锁时不会继承旧编号", () => {
    expect(reconcileLockedClipNos([2], false, [{ no: 1 }, { no: 2 }, { no: 3, locked: true }])).toEqual([3]);
    expect(reconcileLockedClipNos([2], false, [{ no: 1, locked: true }, { no: 2 }])).toEqual([1]);
    expect(reconcileLockedClipNos([1], false, [{ no: 1, locked: false }])).toEqual([]);
  });

  it("仅批量锁定或解锁的中间快照保留本地目标", () => {
    const clips = [{ no: 1 }, { no: 2, locked: true }];
    expect(reconcileLockedClipNos([], false, clips, [1, 2])).toEqual([]);
    expect(reconcileLockedClipNos([1, 2], false, clips, [1, 2])).toEqual([1, 2]);
    expect(reconcileLockedClipNos([], false, clips, [2, 1])).toEqual([2]);
    expect(reconcileLockedClipNos([], false, clips)).toEqual([2]);
  });

  it("部分失败时保留写入成功的行，其他行维持原锁态", () => {
    const all = [1, 2, 3, 4];
    expect(locksAfterPartialBatch(all, [3], new Set([1, 2]), true)).toEqual([1, 2, 3]);
    expect(locksAfterPartialBatch(all, all, new Set([1, 3]), false)).toEqual([2, 4]);
    expect(locksAfterPartialBatch(all, [4], new Set(), true)).toEqual([4]);
  });

  it("不显示非有限时间并正确处理负数和分钟进位", () => {
    expect(fmtSec(Number.NaN)).toBe("--");
    expect(fmtSec(Infinity)).toBe("--");
    expect(fmtSec(-Infinity)).toBe("--");
    expect(fmtSec(-2)).toBe("0:00");
    expect(fmtSec(59.9)).toBe("1:00");
  });

  it("缺片原因保留有效诊断，空诊断使用后备说明", () => {
    expect(getPlanShortfallWarnings([" ", " 前贴不足 "])).toEqual({ warnings: ["前贴不足"], isFallback: false });
    expect(getPlanShortfallWarnings(null).isFallback).toBe(true);
  });
});
