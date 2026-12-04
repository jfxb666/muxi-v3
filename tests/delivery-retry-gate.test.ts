import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto, EnvironmentHealthDto } from "../src/shared/schemas/delivery-ipc";
import { retryGate } from "../src/renderer/src/lib/delivery-retry-gate";

function failed(code: string, id = "job_" + Math.random().toString(36).slice(2, 8)): DeliveryJobViewDto {
  return {
    id,
    projectId: "p1",
    mode: "ensure",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "failed",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    planVersion: 1,
    planIsHead: true,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: { code, message: "失败", retryable: true },
    startedAt: "2026-12-05T08:00:00.000Z",
    finishedAt: "2026-12-05T08:00:10.000Z",
    heartbeatAt: null,
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:00:10.000Z",
    progress: null,
    timings: null,
  } as DeliveryJobViewDto;
}

function health(overrides: Partial<EnvironmentHealthDto> = {}): EnvironmentHealthDto {
  return {
    state: "blocked",
    checkedAt: "2026-12-05T07:00:00.000Z",
    ageMinutes: 30,
    ready: false,
    fails: [],
    warns: [],
    ...overrides,
  };
}

describe("重试前先看环境", () => {
  it("环境没问题时就是普通重试，文案带条数", () => {
    const gate = retryGate({ jobs: [failed("io_transient"), failed("io_transient")], health: health({ state: "ready", fails: [] }) });
    expect(gate.kind).toBe("ready");
    expect(gate.label).toContain("（2）");
    expect(gate.note).toBeNull();
  });

  it("预检点名了某个环境项，且确有失败卡在它上面 → 按钮改成先处理它", () => {
    const gate = retryGate({
      jobs: [failed("disk_full"), failed("disk_full"), failed("ffmpeg_exit")],
      health: health({ fails: [{ id: "disk_space", message: "只剩 400MB" }] }),
    });
    expect(gate.kind).toBe("blocked_by_preflight");
    expect(gate.label).toContain("磁盘余量");
    expect(gate.label).toContain("（2 条卡在这里）");
    expect(gate.note).toContain("只剩 400MB");
  });

  it("预检说的那一项跟这些失败无关 → 照常重试（不拿别的结论当借口）", () => {
    const gate = retryGate({
      jobs: [failed("ffmpeg_exit")],
      health: health({ fails: [{ id: "draft_library", message: "没有 5.9 模板" }] }),
    });
    expect(gate.kind).toBe("ready");
  });

  it("预检过期（state 不是 blocked）时不拦，交给重复失败证据", () => {
    const gate = retryGate({
      jobs: [failed("disk_full")],
      health: health({ state: "stale", fails: [{ id: "disk_space", message: "只剩 400MB" }] }),
    });
    expect(gate.kind).toBe("ready");
  });

  it("没有预检但有重复失败证据 → 用那句动作拦下", () => {
    const gate = retryGate({
      jobs: [failed("disk_full"), failed("disk_full"), failed("disk_full")],
      health: null,
      escalation: { checkId: "disk_space", label: "磁盘余量", failures: 3, headline: "已经让 3 次交付失败", action: "至少腾出 2.0 GB" },
    });
    expect(gate.kind).toBe("blocked_by_environment");
    expect(gate.note).toContain("至少腾出 2.0 GB");
    expect(gate.blockedCount).toBe(3);
  });

  it("升级项的失败都不可重试（次数用尽）→ 不拦，按钮没什么可做的", () => {
    const exhausted = failed("disk_full");
    const gate = retryGate({
      jobs: [{ ...exhausted, attempt: 3 } as DeliveryJobViewDto],
      health: health({ fails: [{ id: "disk_space", message: "只剩 400MB" }] }),
    });
    expect(gate.label).toBe("没有可重试的失败件");
  });

  it("没有可重试失败时不产生拦截说明", () => {
    const gate = retryGate({ jobs: [], health: health({ fails: [{ id: "disk_space", message: "x" }] }) });
    expect(gate.kind).toBe("ready");
    expect(gate.note).toBeNull();
  });
});
