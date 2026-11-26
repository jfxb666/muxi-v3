import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import { listAgentActivity } from "../src/main/ai/agent-activity-store";

describe("unified Agent activity history", () => {
  beforeEach(() => {
    const db = new DatabaseSync(":memory:");
    state.db = db;
    runMigrations(db);
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '短剧项目', 'C:/project')").run();
    db.prepare(`INSERT INTO agent_runs (id, project_id, tool, status, progress, current_step, created_at, updated_at)
      VALUES ('agent-1', 'p1', 'scan_project', 'completed', 100, '扫描完成', '2026-11-26T09:00:00.000Z', '2026-11-26T09:01:00.000Z')`).run();
    db.prepare(`INSERT INTO workflow_runs (id, project_id, workflow_id, workflow_version, title, status, definition_json, created_at, updated_at)
      VALUES ('workflow-1', 'p1', 'short-drama.batch-edit', '1', '短剧批量生产', 'running', '{}', '2026-11-26T09:02:00.000Z', '2026-11-26T09:03:00.000Z')`).run();
    db.prepare(`INSERT INTO agent_developer_audit (id, action, workspace_path, details_json, created_at)
      VALUES ('dev-1', 'patch_applied', 'C:/work/muxi-app', '{"secret":"must-not-leak"}', '2026-11-26T09:04:00.000Z')`).run();
  });

  it("combines production runs, workflows and developer actions in reverse chronology", () => {
    const items = listAgentActivity(10);
    expect(items.map((item) => item.type)).toEqual(["developer", "workflow", "production_agent"]);
    expect(items[0]).toMatchObject({ label: "应用代码补丁", contextName: "muxi-app", status: "recorded" });
    expect(items[1]).toMatchObject({ projectName: "短剧项目", label: "短剧批量生产", status: "running" });
    expect(items[2]).toMatchObject({ projectName: "短剧项目", label: "生产助手：素材扫描", status: "completed", detail: "扫描完成" });
    expect(JSON.stringify(items)).not.toContain("must-not-leak");
    expect(JSON.stringify(items)).not.toContain("C:/work");
  });

  it("clamps the returned activity count", () => {
    expect(listAgentActivity(1)).toHaveLength(1);
    expect(listAgentActivity(1000)).toHaveLength(3);
  });
});
