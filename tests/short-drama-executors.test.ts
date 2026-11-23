import { afterEach, describe, expect, it } from "vitest";
import { SHORT_DRAMA_BATCH_WORKFLOW } from "../src/main/workflows/short-drama-batch/workflow";
import { registerShortDramaWorkflowExecutors } from "../src/main/workflows/short-drama-batch/executors";
import { resolveWorkflowExecutor } from "../src/main/workflows/executor-registry-core";

describe("short-drama production executor manifest", () => {
  let cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.();
  });

  it("registers one permission- and risk-matched business executor for every declared stage", () => {
    registerShortDramaWorkflowExecutors();
    for (const stage of SHORT_DRAMA_BATCH_WORKFLOW.stages) {
      const executor = resolveWorkflowExecutor(SHORT_DRAMA_BATCH_WORKFLOW.id, stage);
      expect(executor.stageId).toBe(stage.id);
      expect(executor.permission).toBe(stage.permission);
      expect(executor.risk).toBe(stage.risk);
    }
  });
});
