import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface CreateProjectInput {
  name: string;
  rootPath: string;
}

export function createProject(input: CreateProjectInput) {
  const db = getDatabase();
  if (!input.name.trim()) throw new Error("项目名称不能为空");
  if (!fs.existsSync(input.rootPath)) throw new Error(`目录不存在: ${input.rootPath}`);
  if (!fs.statSync(input.rootPath).isDirectory()) throw new Error(`路径不是目录: ${input.rootPath}`);

  const id = randomUUID();
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(id, input.name.trim(), input.rootPath);
  return getProjectById(id);
}

export function getProjectById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    | { id: string; name: string; root_path: string; settings_version: number; created_at: string; updated_at: string }
    | undefined;
}

export function listProjects() {
  const db = getDatabase();
  return db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Array<{
    id: string;
    name: string;
    root_path: string;
    settings_version: number;
    created_at: string;
    updated_at: string;
  }>;
}

export function renameProject(id: string, newName: string) {
  const db = getDatabase();
  if (!newName.trim()) throw new Error("项目名称不能为空");
  const result = db.prepare("UPDATE projects SET name = ?, updated_at = datetime('now') WHERE id = ?").run(newName.trim(), id);
  if (result.changes === 0) throw new Error(`项目不存在: ${id}`);
  return getProjectById(id);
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

