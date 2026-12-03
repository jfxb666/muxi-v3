import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "userData") throw new Error("unexpected electron path request: " + name);
      return state.userData;
    },
  },
}));

import { closeDatabase } from "../src/main/database/connection";
import {
  DEFAULT_AUTO_DRIVER_CONFIG,
  normalizeAutoDriverConfig,
  planAutoDispatch,
  runAutoDriverRound,
  getAutoDriverConfig,
  getAutoDriverStatus,
  isAutoDriverTimerActive,
  resetAutoDriverState,
  saveAutoDriverConfig,
  stopAutoDriver,
} from "../src/main/workflows/auto-driver";
import { registerWorkflowExecutor } from "../src/main/workflows/executor-registry-core";
import { getWorkflowEvents, getWorkflowRun, STAGE_APPROVAL_REQUIRED_MESSAGE } from "../src/main/workflows/workflow-service";
import { writeJsonSetting, SETTING_KEYS } from "../src/main/services/settings-service";
import { seedProject, seedRun } from "./helpers/workflow-fixture";
import type { WorkflowRunSnapshot } from "../src/main/workflows/contracts";
import type { WorkflowExecutorRegistration } from "../src/main/workflows/executor-registry-core";

let workdir = "";
const cleanups: Array<() => void> = [];

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-auto-driver-"));
  state.userData = workdir;
  resetAutoDriverState();
});

afterEach(async () => {
  stopAutoDriver();
  while (cleanups.length) cleanups.pop()?.();
  closeDatabase();
  await fs.rm(workdir, { recursive: true, force: true });
});

function registration(workflowId: string, stageId: string, risk: "read_only" | "external" = "read_only"): WorkflowExecutorRegistration {
  return {
    workflowId,
    stageId,
    permission: "artifact.write",
    risk,
    execute: async () => ({
      artifacts: [],
      validation: {
        status: "PASS",
        validator: "auto-driver-test",
        version: "1",
        checkedAt: new Date(0).toISOString(),
        checks: [{ id: "complete", passed: true, message: "执行器返回" }],
        summary: "执行器返回",
      },
    }),
  };
}

function snapshotOf(runId: string): WorkflowRunSnapshot {
  const run = getWorkflowRun(runId);
  if (!run) throw new Error("工作流不存在");
  return run;
}

describe("自动调度配置", () => {
  it("默认关闭，且只认布尔 true", () => {
    expect(getAutoDriverConfig().enabled).toBe(false);
    expect(DEFAULT_AUTO_DRIVER_CONFIG.enabled).toBe(false);
    // 库里存了字符串 "true" 这类脏值不能被当成开启。
    expect(normalizeAutoDriverConfig({ enabled: "true" }).enabled).toBe(false);
    expect(normalizeAutoDriverConfig({ enabled: 1 }).enabled).toBe(false);
    expect(normalizeAutoDriverConfig({ enabled: true }).enabled).toBe(true);
  });

  it("数值参数被夹紧到安全区间", () => {
    const config = normalizeAutoDriverConfig({
      enabled: true,
      intervalMs: 1,
      maxRunsPerRound: 999,
      maxStagesPerRun: 0,
      failureCooldownMs: -5,
    });
    expect(config.intervalMs).toBe(10_000);
    expect(config.maxRunsPerRound).toBe(5);
    expect(config.maxStagesPerRun).toBe(1);
    expect(config.failureCooldownMs).toBe(0);
  });

  it("保存开启后才起定时器，关闭会停掉", () => {
    saveAutoDriverConfig({ enabled: true, intervalMs: 600_000 });
    expect(isAutoDriverTimerActive()).toBe(true);
    saveAutoDriverConfig({ enabled: false });
    expect(isAutoDriverTimerActive()).toBe(false);
    expect(getAutoDriverStatus().config.enabled).toBe(false);
  });
});

describe("自动调度选择规则（纯函数）", () => {
  const config = { ...DEFAULT_AUTO_DRIVER_CONFIG, enabled: true };
  const nowMs = Date.parse("2026-01-01T00:00:00.000Z");

  function run(id: string, status: WorkflowRunSnapshot["status"], stages: Array<Partial<WorkflowRunSnapshot["stages"][number]>>, updatedAt = "2026-01-01T00:00:00.000Z"): WorkflowRunSnapshot {
    return {
      id,
      projectId: "p1",
      workflowId: "test.pipeline",
      workflowVersion: "1.0.0",
      title: id,
      status,
      createdAt: updatedAt,
      updatedAt,
      currentStageId: null,
      stages: stages.map((stage, index) => ({
        id: stage.id ?? `stage-${index}`,
        title: stage.id ?? `stage-${index}`,
        dependsOn: stage.dependsOn ?? [],
        status: stage.status ?? "pending",
        attempt: stage.attempt ?? 0,
        startedAt: null,
        finishedAt: null,
        error: stage.error ?? null,
        validation: null,
        artifacts: [],
      })),
    };
  }

  it("排队且依赖就绪的工作流会被推进", () => {
    const planValue = planAutoDispatch({
      runs: [run("r1", "queued", [{ id: "a" }, { id: "b", dependsOn: ["a"] }])],
      config,
      nowMs,
    });
    expect(planValue.picks).toEqual([{ runId: "r1", projectId: "p1", mode: "queued" }]);
    expect(planValue.skipped).toEqual([]);
  });

  it("暂停但仍有可执行阶段的工作流按 resume 续跑", () => {
    const planValue = planAutoDispatch({
      runs: [run("r1", "paused", [{ id: "a", status: "completed" }, { id: "b", dependsOn: ["a"] }])],
      config,
      nowMs,
    });
    expect(planValue.picks[0]?.mode).toBe("resume");
  });

  it("停在审批门禁、有失败阶段、已结束、无可执行阶段的一律跳过", () => {
    const planValue = planAutoDispatch({
      runs: [
        run("approval", "paused", [{ id: "a", status: "blocked", error: STAGE_APPROVAL_REQUIRED_MESSAGE }]),
        run("failed", "paused", [{ id: "a", status: "failed" }, { id: "b", dependsOn: ["a"] }]),
        run("done", "completed", [{ id: "a", status: "completed" }]),
        run("stuck", "paused", [{ id: "a", status: "pending", dependsOn: ["missing"] }]),
      ],
      config,
      nowMs,
    });
    expect(planValue.picks).toEqual([]);
    expect(planValue.skipped.map((item) => item.reason)).toEqual([
      "awaiting_approval",
      "stage_failed",
      "finished",
      "no_ready_stage",
    ]);
  });

  it("每轮上限之外的候选被标记为 round_limit", () => {
    const planValue = planAutoDispatch({
      runs: [run("r1", "queued", [{ id: "a" }]), run("r2", "queued", [{ id: "a" }]), run("r3", "queued", [{ id: "a" }])],
      config: { ...config, maxRunsPerRound: 2 },
      nowMs,
    });
    expect(planValue.picks.map((item) => item.runId)).toEqual(["r1", "r2"]);
    expect(planValue.skipped).toEqual([{ runId: "r3", projectId: "p1", reason: "round_limit" }]);
  });

  it("冷却中的工作流不会被再次推进", () => {
    const planValue = planAutoDispatch({
      runs: [run("r1", "queued", [{ id: "a" }])],
      config,
      nowMs,
      cooldowns: new Map([["r1", nowMs + 60_000]]),
    });
    expect(planValue.picks).toEqual([]);
    expect(planValue.skipped[0].reason).toBe("cooldown");
  });

  it("正在被手动 dispatcher 推进的工作流不会被抢", () => {
    const planValue = planAutoDispatch({
      runs: [run("r1", "queued", [{ id: "a" }])],
      config,
      nowMs,
      activeRunIds: new Set(["r1"]),
    });
    expect(planValue.picks).toEqual([]);
    expect(planValue.skipped[0].reason).toBe("already_running");
  });
});

describe("自动调度执行", () => {
  it("开关关闭时不推进任何工作流，也不写事件", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, workflowId: "test.pipeline", stages: [{ id: "inventory" }] });
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "inventory")));

    const round = await runAutoDriverRound();

    expect(round).toBeNull();
    expect(snapshotOf(runId).stages[0].status).toBe("pending");
    expect(getWorkflowEvents(runId)).toEqual([]);
  });

  it("force 手动推进一轮：只在开关关闭时也执行一次，并记录审计事件", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, workflowId: "test.pipeline", stages: [{ id: "inventory" }] });
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "inventory")));

    const round = await runAutoDriverRound({ force: true });

    expect(round?.executed).toHaveLength(1);
    expect(round?.executed[0].outcome).toBe("advanced");
    expect(snapshotOf(runId).status).toBe("completed");
    const types = (getWorkflowEvents(runId) as Array<{ type: string }>).map((event) => event.type);
    expect(types).toContain("auto.dispatch_requested");
    expect(types).toContain("auto.dispatch_advanced");
  });

  it("遇到高风险阶段会停下，不会自动批准", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [
        { id: "inventory" },
        { id: "external-step", dependsOn: ["inventory"], risk: "external", requiresApproval: true },
      ],
    });
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "inventory")));
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "external-step", "external")));

    const round = await runAutoDriverRound({ force: true });

    expect(round?.executed[0].outcome).toBe("stopped_for_approval");
    const after = snapshotOf(runId);
    expect(after.status).toBe("paused");
    expect(after.stages[1].status).toBe("blocked");
    expect(after.stages[1].error).toBe(STAGE_APPROVAL_REQUIRED_MESSAGE);

    // 第二轮不该再去碰它。
    resetAutoDriverState();
    const second = await runAutoDriverRound({ force: true });
    expect(second?.picks).toEqual([]);
    expect(second?.skipped[0].reason).toBe("awaiting_approval");
  });

  it("出现失败阶段后进入冷却，下一轮被跳过而不是自动重试", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, workflowId: "test.pipeline", stages: [{ id: "inventory" }] });
    const failing = registration("test.pipeline", "inventory");
    failing.execute = async () => { throw new Error("注入的执行器失败"); };
    cleanups.push(registerWorkflowExecutor(failing));

    const first = await runAutoDriverRound({ force: true });
    expect(first?.executed[0].outcome).toBe("failed");
    expect(snapshotOf(runId).stages[0].status).toBe("failed");

    const second = await runAutoDriverRound({ force: true });
    expect(second?.picks).toEqual([]);
    expect(second?.skipped[0].reason).toBe("cooldown");
    // 失败阶段没有被自动重新排队。
    expect(snapshotOf(runId).stages[0].attempt).toBe(1);
  });

  it("单次阶段预算生效：maxStagesPerRun=1 时只推进一个阶段", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [{ id: "one" }, { id: "two", dependsOn: ["one"] }, { id: "three", dependsOn: ["two"] }],
    });
    for (const stageId of ["one", "two", "three"]) cleanups.push(registerWorkflowExecutor(registration("test.pipeline", stageId)));
    writeJsonSetting(SETTING_KEYS.workflowAutoDriver, { ...DEFAULT_AUTO_DRIVER_CONFIG, enabled: true, maxStagesPerRun: 1 });

    const round = await runAutoDriverRound();

    expect(round?.executed).toHaveLength(1);
    const after = snapshotOf(runId);
    expect(after.stages.map((stage) => stage.status)).toEqual(["completed", "pending", "pending"]);
    // 仍然是未结束状态，所以下一轮还能继续推进。
    expect(["queued", "paused", "running"]).toContain(after.status);
  });

  it("推进后一个阶段都没完成时按 no_progress 停手，不再每轮空转", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, workflowId: "test.pipeline", stages: [{ id: "inventory" }] });
    // 故意不注册执行器：dispatch 只会把工作流置回 paused 等待执行器，没有任何阶段完成。

    const first = await runAutoDriverRound({ force: true });
    expect(first?.executed[0]?.outcome).toBe("no_progress");
    const eventsAfterFirst = getWorkflowEvents(runId).length;

    const second = await runAutoDriverRound({ force: true });
    expect(second?.picks).toEqual([]);
    expect(second?.skipped[0].reason).toBe("cooldown");
    // 空转不再往审计表里追加事件。
    expect(getWorkflowEvents(runId).length).toBe(eventsAfterFirst);
  });

  it("已开启时只调间隔不会偷偷推进工作流", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [{ id: "one" }, { id: "two", dependsOn: ["one"] }],
    });
    for (const stageId of ["one", "two"]) cleanups.push(registerWorkflowExecutor(registration("test.pipeline", stageId)));

    // 首次"从关到开"允许立刻补跑一轮；预算 1 个阶段，所以只完成 one。
    saveAutoDriverConfig({ enabled: true, intervalMs: 60_000, maxStagesPerRun: 1 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(snapshotOf(runId).stages.map((stage) => stage.status)).toEqual(["completed", "pending"]);

    // 只调间隔：应重排定时器，但不能因为用户保存了配置就替他把生产任务推进掉。
    saveAutoDriverConfig({ intervalMs: 90_000 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(snapshotOf(runId).stages.map((stage) => stage.status)).toEqual(["completed", "pending"]);
    expect(isAutoDriverTimerActive()).toBe(true);
  });
});
