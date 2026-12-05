import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STALE_MINUTES,
  forgetEnvironmentHealth,
  healthFor,
  rememberProjectPreflight,
} from "../src/main/services/delivery-health";
import type { PreflightResult } from "../src/main/services/delivery-preflight";

function result(statuses: Array<"pass" | "warn" | "fail">, checkedAt = "2026-12-04T10:00:00.000Z"): PreflightResult {
  const checks = statuses.map((status, index) => ({
    id: "check_" + index,
    label: "检查 " + index,
    status,
    message: status === "pass" ? "ok" : status === "warn" ? "注意" : "不通过",
  }));
  return {
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    targets: ["mp4", "jianying"],
    specSha256: "a".repeat(64),
    ready: !statuses.includes("fail"),
    estimatedBytes: 1024,
    checks,
    checkedAt,
  } as unknown as PreflightResult;
}

beforeEach(() => {
  forgetEnvironmentHealth();
});

describe("环境健康快照", () => {
  it("没查过就是 unknown，不能当成正常", () => {
    const health = healthFor("p1");
    expect(health.state).toBe("unknown");
    expect(health.checkedAt).toBeNull();
    expect(health.ready).toBeNull();
  });

  it("查过且没有 fail 是 ready，并带出检查时间", () => {
    rememberProjectPreflight("p1", result(["pass", "warn"]));
    const health = healthFor("p1", { now: "2026-12-04T10:05:00.000Z" });
    expect(health.state).toBe("ready");
    expect(health.ageMinutes).toBe(5);
    expect(health.checkedAt).toBe("2026-12-04T10:00:00.000Z");
    expect(health.warns).toHaveLength(1);
  });

  it("有 fail 就是 blocked，且不因为过期而变成 stale——坏消息不会随时间变好", () => {
    rememberProjectPreflight("p1", result(["pass", "fail"]));
    const health = healthFor("p1", { now: "2026-12-04T18:00:00.000Z" });
    expect(health.state).toBe("blocked");
    expect(health.ageMinutes).toBe(480);
    expect(health.fails[0]?.message).toBe("不通过");
  });

  it("没有 fail 但超过阈值是 stale，不是 ready", () => {
    rememberProjectPreflight("p1", result(["pass"]));
    expect(healthFor("p1", { now: "2026-12-04T10:05:00.000Z" }).state).toBe("ready");
    expect(healthFor("p1", { now: "2026-12-04T10:11:00.000Z" }).state).toBe("stale");
    // 与界面「先做一次预检」用的是同一个数（§26.89）。
    expect(DEFAULT_STALE_MINUTES).toBe(10);
  });

  it("阈值可注入，便于测试与将来的设置项", () => {
    rememberProjectPreflight("p1", result(["pass"]));
    expect(healthFor("p1", { now: "2026-12-04T10:10:00.000Z", staleMinutes: 5 }).state).toBe("stale");
  });

  it("检查时间不可解析时 ageMinutes 为 null，但状态仍按 fail 判断", () => {
    rememberProjectPreflight("p1", result(["pass"], "not-a-date"));
    const health = healthFor("p1", { now: "2026-12-04T10:00:00.000Z" });
    expect(health.ageMinutes).toBeNull();
    expect(health.state).toBe("ready");
  });

  it("按项目分别缓存，互不覆盖", () => {
    rememberProjectPreflight("p1", result(["fail"]));
    rememberProjectPreflight("p2", result(["pass"]));
    // 必须显式给 now：不给就是真实时钟，固定的 checkedAt 会一路变成 stale。
    expect(healthFor("p1", { now: "2026-12-04T10:01:00.000Z" }).state).toBe("blocked");
    expect(healthFor("p2", { now: "2026-12-04T10:01:00.000Z" }).state).toBe("ready");
  });

  it("时钟回拨时 ageMinutes 不为负", () => {
    rememberProjectPreflight("p1", result(["pass"]));
    expect(healthFor("p1", { now: "2026-12-04T09:00:00.000Z" }).ageMinutes).toBe(0);
  });
});
