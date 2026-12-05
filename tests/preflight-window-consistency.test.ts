import { describe, expect, it } from "vitest";
import { PREFLIGHT_STALE_MINUTES as SHARED } from "../src/shared/preflight-window";
import { PREFLIGHT_STALE_MINUTES as RENDERER } from "../src/renderer/src/lib/preflight-view";
import { DEFAULT_STALE_MINUTES } from "../src/main/services/delivery-health";

/**
 * 「上次预检还能不能用」只能有一个答案（§26.89）。
 *
 * 之前渲染层按 10 分钟判定「过期」，主进程健康快照按 30 分钟判定 `stale`——
 * 于是 20 分钟前查过的机器会同时显示「环境可用」和「先做一次预检再交付」。
 */
describe("预检时效只有一个阈值", () => {
  it("三处引用同一个数", () => {
    expect(SHARED).toBe(10);
    expect(RENDERER).toBe(SHARED);
    expect(DEFAULT_STALE_MINUTES).toBe(SHARED);
  });
});
