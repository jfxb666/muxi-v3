import path from "node:path";
import { getDatabase } from "../database/connection";

export type AgentActivityItem = {
  id: string;
  type: "production_agent" | "workflow" | "developer";
  projectName: string | null;
  contextName: string | null;
  label: string;
  status: string;
  detail: string;
  createdAt: string;
};

const DEVELOPER_ACTION_LABELS: Record<string, string> = {
  workspace_selected: "选择开发工作区",
  file_read: "读取工作区源码",
  patch_staged: "生成待审查补丁",
  patch_applied: "应用代码补丁",
  patch_apply_partial_failure: "补丁应用部分失败",
  check_run: "运行代码验证",
};

export function listAgentActivity(limit = 60): AgentActivityItem[] {
  const boundedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = getDatabase().prepare(`
    SELECT * FROM (
      SELECT 'production_agent' AS type, ar.id AS id, p.name AS projectName,
        NULL AS contextName,
        CASE ar.tool
          WHEN 'scan_project' THEN '生产助手：素材扫描'
          WHEN 'prepare_local_evidence' THEN '生产助手：本地证据准备'
          ELSE '生产助手：本地任务'
        END AS label,
        ar.status AS status, ar.current_step AS detail, ar.created_at AS createdAt
      FROM agent_runs ar JOIN projects p ON p.id=ar.project_id

      UNION ALL

      SELECT 'workflow' AS type, wr.id AS id, p.name AS projectName,
        NULL AS contextName, wr.title AS label, wr.status AS status,
        wr.workflow_id AS detail, wr.created_at AS createdAt
      FROM workflow_runs wr JOIN projects p ON p.id=wr.project_id

      UNION ALL

      SELECT 'developer' AS type, a.id AS id, NULL AS projectName,
        a.workspace_path AS contextName,
        a.action AS label, 'recorded' AS status, '' AS detail, a.created_at AS createdAt
      FROM agent_developer_audit a
    )
    ORDER BY datetime(createdAt) DESC, id DESC
    LIMIT ?
  `).all(boundedLimit) as AgentActivityItem[];
  return rows.map((row) => ({
    ...row,
    label: row.type === "developer" ? DEVELOPER_ACTION_LABELS[row.label] || "开发工程师操作" : row.label,
    contextName: row.type === "developer" && row.contextName ? path.basename(row.contextName) : row.contextName,
  }));
}
