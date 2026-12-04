import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import { startDelivery, getDeliveryJob } from "../src/main/services/delivery-service";

let db: DatabaseSync;
let plan: EditPlanView;
let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "muxi-reuse-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(workDir, { recursive: true, force: true });
});

function markSucceeded(target: "mp4" | "jianying", artifactPath: string | null, facts = true) {
  const job = startDelivery({ editPlanId: plan.id, targets: [target] }).jobs[0]!;
  const payload = facts ? JSON.stringify({ checks: [], facts: artifactPath ? { outputPath: artifactPath, draftPath: artifactPath } : {} }) : "{broken";
  db.prepare("UPDATE delivery_jobs SET status = 'succeeded', attempt = 1, checks_json = ?, finished_at = ? WHERE id = ?").run(
    payload,
    "2026-12-05T00:00:00.000Z",
    job.id,
  );
  return job.id;
}

describe("复用成功任务前先确认产物还在（SPEC-10 §25.120）", () => {
  it("产物还在：直接复用，不重新排队", () => {
    const artifact = join(workDir, "done.mp4");
    fs.writeFileSync(artifact, "video");
    const id = markSucceeded("mp4", artifact);

    const result = startDelivery({ editPlanId: plan.id, targets: ["mp4"] });

    expect(result.reused).toEqual([id]);
    expect(result.revived).toEqual([]);
    const job = getDeliveryJob(id);
    expect(job.status).toBe("succeeded");
    expect(job.attempt).toBe(1);
  });

  it("产物被删掉：不复用，按 recreate 重新排队并说明原因", () => {
    const id = markSucceeded("mp4", join(workDir, "gone.mp4"));

    const result = startDelivery({ editPlanId: plan.id, targets: ["mp4"] });

    expect(result.reused).toEqual([]);
    expect(result.revived).toEqual([id]);
    const job = getDeliveryJob(id);
    expect(job.status).toBe("queued");
    expect(job.mode).toBe("recreate");
    expect(job.attempt).toBe(0);
    expect(job.checks).toEqual([]);

    const events = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'recreate_requested'")
      .all(id) as Array<{ payload_json: string }>;
    expect(JSON.parse(events.at(-1)!.payload_json).reason).toBe("artifact_missing");
  });

  it("checks_json 坏掉读不出产物：按「不知道」处理，宁可重做", () => {
    const id = markSucceeded("mp4", join(workDir, "x.mp4"), false);

    const result = startDelivery({ editPlanId: plan.id, targets: ["mp4"] });

    expect(result.revived).toEqual([id]);
  });

  it("facts 里没有产物路径：同样不复用", () => {
    const id = markSucceeded("jianying", null);

    const result = startDelivery({ editPlanId: plan.id, targets: ["jianying"] });

    expect(result.revived).toEqual([id]);
  });
});
