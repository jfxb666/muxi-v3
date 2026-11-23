import { describe, expect, it } from "vitest";
import { withWorkflowArtifactLock } from "../src/main/workflows/artifact-lock";

describe("workflow artifact mutex", () => {
  it("serializes commits, cache-reference writes and garbage collection", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const first = withWorkflowArtifactLock(async () => {
      order.push("commit:start");
      await gate;
      order.push("commit:end");
    });
    const second = withWorkflowArtifactLock(async () => {
      order.push("gc:start");
      order.push("gc:end");
    });
    await Promise.resolve();
    expect(order).toEqual(["commit:start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["commit:start", "commit:end", "gc:start", "gc:end"]);
  });

  it("releases the lock after an operation throws", async () => {
    await expect(withWorkflowArtifactLock(async () => { throw new Error("expected"); })).rejects.toThrow("expected");
    await expect(withWorkflowArtifactLock(async () => "next operation")).resolves.toBe("next operation");
  });
});
