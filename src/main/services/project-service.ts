import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface CreateProjectInput {
  name: string;
  rootPath: string;
  rightsConfirmed: true;
  rightsScope?: string;
}

export function createProject(input: CreateProjectInput) {
  const db = getDatabase();
  if (!input.name.trim()) throw new Error("项目名称不能为空");
  if (!fs.existsSync(input.rootPath)) throw new Error(`目录不存在: ${input.rootPath}`);
  if (!fs.statSync(input.rootPath).isDirectory()) throw new Error(`路径不是目录: ${input.rootPath}`);
  if (input.rightsConfirmed !== true) throw new Error("必须确认拥有素材版权或已获得剪辑、改编和发布授权");

  const id = randomUUID();
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, ?, ?, datetime('now'), ?)"
  ).run(id, input.name.trim(), input.rootPath, input.rightsScope?.trim() || "");
  return getProjectById(id);
}

export function getProjectById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    | {
        id: string; name: string; root_path: string; settings_version: number;
        rights_confirmed_at: string | null; rights_scope: string;
        created_at: string; updated_at: string;
      }
    | undefined;
}

export function listProjects() {
  const db = getDatabase();
  return db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Array<{
    id: string;
    name: string;
    root_path: string;
    settings_version: number;
    rights_confirmed_at: string | null;
    rights_scope: string;
    created_at: string;
    updated_at: string;
  }>;
}

export interface ProjectOverview {
  id: string;
  name: string;
  root_path: string;
  root_status: ProjectRootStatus;
  rights_confirmed_at: string | null;
  updated_at: string;
  asset_count: number;
  assets_ready: number;
  analyzed_count: number;
  pending_candidates: number;
  approved_candidates: number;
  completed_renders: number;
  export_count: number;
  last_export_at: string | null;
}

export type ProjectRootStatus = "available" | "empty" | "missing" | "not_directory" | "unreadable";

export function inspectProjectRoot(rootPath: string): ProjectRootStatus {
  try {
    if (!fs.statSync(rootPath).isDirectory()) return "not_directory";
    return fs.readdirSync(rootPath).length === 0 ? "empty" : "available";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }
}

export function listProjectOverviews(): ProjectOverview[] {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT p.id, p.name, p.root_path, p.rights_confirmed_at, p.updated_at,
      (SELECT COUNT(*) FROM assets a WHERE a.project_id = p.id) AS asset_count,
      (SELECT COUNT(*) FROM assets a WHERE a.project_id = p.id AND a.availability_status = 'available') AS assets_ready,
      (SELECT COUNT(*) FROM assets a WHERE a.project_id = p.id
        AND (SELECT ar.status FROM analysis_runs ar WHERE ar.asset_id = a.id ORDER BY ar.created_at DESC LIMIT 1) = 'completed') AS analyzed_count,
      (SELECT COUNT(*) FROM candidates c WHERE c.project_id = p.id AND c.review_status = 'pending') AS pending_candidates,
      (SELECT COUNT(*) FROM candidates c WHERE c.project_id = p.id AND c.review_status = 'approved') AS approved_candidates,
      (SELECT COUNT(*) FROM render_jobs r WHERE r.project_id = p.id AND r.status = 'completed') AS completed_renders,
      (SELECT COUNT(*) FROM export_records e WHERE e.project_id = p.id AND e.status = 'exported') AS export_count,
      (SELECT MAX(e.created_at) FROM export_records e WHERE e.project_id = p.id AND e.status = 'exported') AS last_export_at
    FROM projects p
    ORDER BY p.updated_at DESC
  `).all() as unknown as Array<Omit<ProjectOverview, "root_status">>;
  return rows.map((row) => ({ ...row, root_status: inspectProjectRoot(row.root_path) }));
}

export function renameProject(id: string, newName: string) {
  const db = getDatabase();
  if (!newName.trim()) throw new Error("项目名称不能为空");
  const result = db.prepare("UPDATE projects SET name = ?, updated_at = datetime('now') WHERE id = ?").run(newName.trim(), id);
  if (result.changes === 0) throw new Error(`项目不存在: ${id}`);
  return getProjectById(id);
}

function sameRootPath(left: string, right: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, "");
  const leftPath = normalize(left);
  const rightPath = normalize(right);
  return process.platform === "win32"
    ? leftPath.toLowerCase() === rightPath.toLowerCase()
    : leftPath === rightPath;
}

export function relinkProjectRoot(projectId: string, rootPath: string) {
  const db = getDatabase();
  const project = getProjectById(projectId);
  if (!project) throw new Error(`项目不存在: ${projectId}`);
  if (!rootPath.trim()) throw new Error("工作目录不能为空");
  if (!path.isAbsolute(rootPath)) throw new Error("工作目录必须是绝对路径");
  const normalizedRoot = path.resolve(rootPath.trim());
  const rootStatus = inspectProjectRoot(normalizedRoot);
  if (rootStatus === "missing") throw new Error("所选目录不存在，请重新选择");
  if (rootStatus === "not_directory") throw new Error("所选路径不是目录");
  if (rootStatus === "unreadable") throw new Error("所选目录不可读，请检查权限");

  const duplicate = listProjects().find(
    (row) => row.id !== projectId && sameRootPath(row.root_path, normalizedRoot)
  );
  if (duplicate) throw new Error(`该目录已被项目「${duplicate.name}」使用`);

  const result = db.prepare(
    "UPDATE projects SET root_path = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(normalizedRoot, projectId);
  if (result.changes === 0) throw new Error(`项目不存在: ${projectId}`);
  const updated = getProjectById(projectId);
  if (!updated) throw new Error("工作目录更新失败");
  return { project: updated, rootStatus };
}

export function deleteProject(id: string) {
  const db = getDatabase();
  const result = db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  if (result.changes === 0) throw new Error(`项目不存在: ${id}`);
}

export function touchProject(id: string) {
  const db = getDatabase();
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(id);
}

