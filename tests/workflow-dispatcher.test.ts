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
import { dispatchWorkflowRun } from "../src/main/workflows/executor-registry";
import { registerWorkflowExecutor } from "../src/main/workflows/executor-registry-core";
import { getWorkflowEvents } from "../src/main/workflows/workflow-service";
import { seedProject, seedRun } from "./helpers/workflow-fixture";
import type { WorkflowExecutorRegistration } from "../src/main/workflows/executor-registry-core";

let workdir = "";
const cleanups: Array<() => void> = [];

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-dispatcher-"));
  state.userData = workdir;
});

afterEach(async () => {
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
        validator: "dispatcher-test",
        version: "1",
        checkedAt: new Date(0).toISOString(),
        checks: [{ id: "complete", passed: true, message: "执行器返回" }],
        summary: "执行器返回",
      },
    }),
  };
}

describe("dependency-aware workflow dispatcher", () => {
  it("runs safe stages, then stops at an explicit approval gate", async () => {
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

    const waiting = await dispatchWorkflowRun({ runId });

    expect(waiting?.status).toBe("paused");
    expect(waiting?.stages.map((stage) => stage.status)).toEqual(["completed", "blocked"]);
    expect(waiting?.stages[1].error).toContain("需要用户明确批准");
    expect((getWorkflowEvents(runId) as Array<{ type: string }>).map((event) => event.type)).toEqual([
      "stage.started", "stage.completed", "stage.blocked",
    ]);

    const completed = await dispatchWorkflowRun({ runId, approvedStageId: "external-step" });
    expect(completed?.status).toBe("completed");
    expect(completed?.stages.map((stage) => stage.status)).toEqual(["completed", "completed"]);
  });

  it("blocks automatic recovery when a stage has exceeded its configured attempt budget", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [{ id: "inventory", attempt: 3 }],
    });
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "inventory")));

    const result = await dispatchWorkflowRun({ runId });

    expect(result?.status).toBe("paused");
    expect(result?.stages[0].status).toBe("blocked");
    expect(result?.stages[0].attempt).toBe(3);
    expect(result?.stages[0].error).toContain("最大执行尝试次数");
    expect((getWorkflowEvents(runId) as Array<{ type: string }>).map((event) => event.type)).toContain("stage.retry_limit_reached");
  });

  it("waits without claiming or failing a stage when its executor is not registered", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({ projectId, workflowId: "test.pipeline", stages: [{ id: "inventory" }] });

    const waiting = await dispatchWorkflowRun({ runId });

    expect(waiting?.status).toBe("paused");
    expect(waiting?.stages[0].status).toBe("pending");
    expect(waiting?.stages[0].attempt).toBe(0);
    expect(waiting?.stages[0].error).toContain("没有注册");
    expect((getWorkflowEvents(runId) as Array<{ type: string }>).map((event) => event.type)).toContain("stage.executor_missing");

    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "inventory")));
    const completed = await dispatchWorkflowRun({ runId });
    expect(completed?.status).toBe("completed");
    expect(completed?.stages[0].attempt).toBe(1);
    expect(completed?.stages[0].error).toBeNull();
  });

  it("continues an independent branch after an executor fails during the same dispatch", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [
        { id: "will-fail" },
        { id: "blocked-child", dependsOn: ["will-fail"] },
        { id: "independent" },
      ],
    });
    const failing = registration("test.pipeline", "will-fail");
    failing.execute = async () => { throw new Error("injected business failure"); };
    cleanups.push(registerWorkflowExecutor(failing));
    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "independent")));

    const result = await dispatchWorkflowRun({ runId });

    expect(result?.stages.find((stage) => stage.id === "will-fail")?.status).toBe("failed");
    expect(result?.stages.find((stage) => stage.id === "blocked-child")?.status).toBe("pending");
    expect(result?.stages.find((stage) => stage.id === "independent")?.status).toBe("completed");
    expect(result?.status).toBe("paused");
  });

  it("continues an independent dependency-ready branch when an earlier branch is failed", async () => {
    const projectId = seedProject();
    const { runId } = seedRun({
      projectId,
      workflowId: "test.pipeline",
      stages: [
        { id: "failed-parent", status: "failed" },
        { id: "blocked-child", dependsOn: ["failed-parent"] },
        { id: "independent" },
      ],
    });

    cleanups.push(registerWorkflowExecutor(registration("test.pipeline", "independent")));
    const completed = await dispatchWorkflowRun({ runId });
    expect(completed?.status).toBe("paused");
    expect(completed?.stages.find((stage) => stage.id === "independent")?.status).toBe("completed");
    expect(completed?.stages.find((stage) => stage.id === "blocked-child")?.status).toBe("pending");
  });
});
