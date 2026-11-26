import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import {
  createApproval, getExportAuthorization, getLatestValidApproval,
  invalidateApprovals, listApprovals,
} from "../src/main/services/approval-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  testState.db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '审批项目', 'C:\\tmp')").run(PROJECT_ID);
  testState.db.prepare(
    "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES ('a1', ?, 'C:\\tmp\\a.mp4', 'available')"
  ).run(PROJECT_ID);
  testState.db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c1', 'a1', ?, 0, 4000)"
  ).run(PROJECT_ID);
  testState.db.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status) VALUES (?, 'c1', ?, 'C:\\tmp\\render.mp4', 'completed')"
  ).run(JOB_ID, PROJECT_ID);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

function addQa(id: string, status: string, createdAt: string): void {
  testState.db!.prepare(
    "INSERT INTO qa_reports (id, render_job_id, overall_status, checks, created_at) VALUES (?, ?, ?, '[]', ?)"
  ).run(id, JOB_ID, status, createdAt);
}

describe("approval service", () => {
  it("binds an approval to the latest QA report", () => {
    addQa("q1", "passed", "2026-01-01 00:00:00");
    const id = createApproval({
      renderJobId: JOB_ID,
      decision: "approved",
      reviewerLabel: "审核员",
    });
    const row = testState.db!.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as {
      qa_report_id: string; decision: string; reviewer_label: string;
    };
    expect(row.qa_report_id).toBe("q1");
    expect(row.decision).toBe("approved");
    expect(row.reviewer_label).toBe("审核员");
    expect(getExportAuthorization(JOB_ID).approval.id).toBe(id);
  });

  it("rejects approval while the render is not completed", () => {
    addQa("q1", "passed", "2026-01-01 00:00:00");
    testState.db!.prepare("UPDATE render_jobs SET status = 'running' WHERE id = ?").run(JOB_ID);
    expect(() => createApproval({ renderJobId: JOB_ID, decision: "approved" }))
      .toThrow(/只有已完成成片/);
  });

  it("requires QA before approval and blocks failed QA", () => {
    expect(() => createApproval({ renderJobId: JOB_ID, decision: "approved" }))
      .toThrow(/缺少 QA/);
    addQa("q1", "failed", "2026-01-01 00:00:00");
    expect(() => createApproval({ renderJobId: JOB_ID, decision: "approved" }))
      .toThrow(/阻断项/);
  });

  it("allows rejecting a failed QA so the user can return to editing", () => {
    addQa("q1", "failed", "2026-01-01 00:00:00");
    const id = createApproval({
      renderJobId: JOB_ID,
      decision: "rejected",
      reason: "黑场检测未通过，退回修改",
    });
    const row = testState.db!.prepare("SELECT decision, reason, qa_report_id FROM approvals WHERE id = ?").get(id) as {
      decision: string; reason: string; qa_report_id: string;
    };
    expect(row.decision).toBe("rejected");
    expect(row.reason).toContain("退回修改");
    expect(row.qa_report_id).toBe("q1");
    expect(() => getExportAuthorization(JOB_ID)).toThrow(/QA 未通过|人工审核未通过/);
  });

  it("requires a reason when approving a QA warning", () => {
    addQa("q1", "warning", "2026-01-01 00:00:00");
    expect(() => createApproval({ renderJobId: JOB_ID, decision: "approved" }))
      .toThrow(/必须填写人工确认理由/);
    expect(() => createApproval({
      renderJobId: JOB_ID, decision: "approved", reason: "字幕贴边已人工确认",
    })).not.toThrow();
  });

  it("requires a reason when approving a QA that could not be verified automatically", () => {
    addQa("q1", "needs_review", "2026-01-01 00:00:00");
    expect(() => createApproval({ renderJobId: JOB_ID, decision: "approved" }))
      .toThrow(/QA 为待人工确认状态，批准时必须填写人工确认理由/);
    expect(() => createApproval({
      renderJobId: JOB_ID, decision: "approved", reason: "已逐帧看过，黑场为剧本设计",
    })).not.toThrow();
    expect(getExportAuthorization(JOB_ID).qa.overall_status).toBe("needs_review");
  });

  it("refuses export for a legacy approval that left an unverified QA without a reason", () => {
    addQa("q1", "needs_review", "2026-01-01 00:00:00");
    testState.db!.prepare(
      "INSERT INTO approvals (id, render_job_id, decision, reason, qa_report_id) VALUES ('legacy-approval', ?, 'approved', NULL, 'q1')"
    ).run(JOB_ID);
    expect(() => getExportAuthorization(JOB_ID))
      .toThrow(/QA 为待人工确认状态，导出前必须记录人工确认理由/);
  });

  it("keeps invalidated approvals as audit history", () => {
    addQa("q1", "passed", "2026-01-01 00:00:00");
    const id = createApproval({ renderJobId: JOB_ID, decision: "approved" });
    expect(invalidateApprovals(JOB_ID, "渲染任务重试")).toBe(1);
    expect(getLatestValidApproval(JOB_ID)).toBeUndefined();
    const history = listApprovals(JOB_ID);
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(id);
    expect(history[0].invalidated_reason).toBe("渲染任务重试");
  });

  it("exports only when the approval matches the latest QA", () => {
    addQa("q1", "passed", "2026-01-01 00:00:00");
    createApproval({ renderJobId: JOB_ID, decision: "approved" });
    addQa("q2", "passed", "2026-01-02 00:00:00");
    expect(() => getExportAuthorization(JOB_ID)).toThrow(/未绑定当前 QA/);
  });
});
