import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

import {
  inspectProjectRoot, listProjectOverviews, relinkProjectRoot,
} from "../src/main/services/project-service";

let root = "";

beforeEach(() => {
  state.db = new DatabaseSync(":memory:");
  runMigrations(state.db);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-project-status-"));
});

afterEach(() => {
  state.db?.close();
  state.db = null;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("project root status", () => {
  it("distinguishes missing paths, non-directories, empty directories and usable directories", () => {
    const emptyDir = path.join(root, "empty");
    const usableDir = path.join(root, "usable");
    const filePath = path.join(root, "not-a-directory.mp4");
    fs.mkdirSync(emptyDir);
    fs.mkdirSync(usableDir);
    fs.writeFileSync(path.join(usableDir, "clip.mp4"), "video");
    fs.writeFileSync(filePath, "video");

    expect(inspectProjectRoot(path.join(root, "missing"))).toBe("missing");
    expect(inspectProjectRoot(filePath)).toBe("not_directory");
    expect(inspectProjectRoot(emptyDir)).toBe("empty");
    expect(inspectProjectRoot(usableDir)).toBe("available");
  });

  it("returns root status with project overviews", () => {
    const emptyDir = path.join(root, "empty-project");
    const usableDir = path.join(root, "usable-project");
    fs.mkdirSync(emptyDir);
    fs.mkdirSync(usableDir);
    fs.writeFileSync(path.join(usableDir, "clip.mp4"), "video");

    const insert = state.db!.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)"
    );
    insert.run("11111111-1111-4111-8111-111111111111", "空目录项目", emptyDir);
    insert.run("22222222-2222-4222-8222-222222222222", "可用目录项目", usableDir);
    insert.run("33333333-3333-4333-8333-333333333333", "目录丢失项目", path.join(root, "gone"));

    const overviews = listProjectOverviews();
    const byName = new Map(overviews.map((row) => [row.name, row.root_status]));
    expect(byName.get("空目录项目")).toBe("empty");
    expect(byName.get("可用目录项目")).toBe("available");
    expect(byName.get("目录丢失项目")).toBe("missing");
  });
});

describe("project root relinking", () => {
  const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const OTHER_PROJECT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const ASSET_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  function insertProject(id: string, name: string, projectRoot: string) {
    state.db!.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)"
    ).run(id, name, projectRoot);
  }

  function insertMissingAsset() {
    state.db!.prepare(
      "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES (?, ?, ?, 'missing')"
    ).run(ASSET_ID, PROJECT_ID, path.join(root, "old-missing", "lost.mp4"));
  }

  it("updates the project root while preserving historical asset records", () => {
    const oldRoot = path.join(root, "old-missing");
    const newRoot = path.join(root, "new-root");
    fs.mkdirSync(newRoot);
    fs.writeFileSync(path.join(newRoot, "clip.mp4"), "video");
    insertProject(PROJECT_ID, "目录修复项目", oldRoot);
    insertMissingAsset();

    const result = relinkProjectRoot(PROJECT_ID, newRoot);

    expect(result.rootStatus).toBe("available");
    expect(result.project.root_path).toBe(path.resolve(newRoot));
    const assets = state.db!.prepare(
      "SELECT source_path, availability_status FROM assets WHERE project_id = ?"
    ).all(PROJECT_ID) as Array<{ source_path: string; availability_status: string }>;
    expect(assets).toHaveLength(1);
    expect(assets[0].source_path).toBe(path.join(oldRoot, "lost.mp4"));
    expect(assets[0].availability_status).toBe("missing");
  });

  it("allows an empty directory and reports the empty state", () => {
    const emptyRoot = path.join(root, "empty-root");
    fs.mkdirSync(emptyRoot);
    insertProject(PROJECT_ID, "空目录修复项目", path.join(root, "old-missing"));

    const result = relinkProjectRoot(PROJECT_ID, emptyRoot);

    expect(result.rootStatus).toBe("empty");
    expect(result.project.root_path).toBe(path.resolve(emptyRoot));
  });

  it("rejects missing and non-directory targets without changing the root", () => {
    const oldRoot = path.join(root, "old-missing");
    const filePath = path.join(root, "not-a-directory.mp4");
    fs.writeFileSync(filePath, "video");
    insertProject(PROJECT_ID, "目录校验项目", oldRoot);

    expect(() => relinkProjectRoot(PROJECT_ID, path.join(root, "gone"))).toThrow(/不存在/);
    expect(() => relinkProjectRoot(PROJECT_ID, filePath)).toThrow(/不是目录/);
    const project = state.db!.prepare(
      "SELECT root_path FROM projects WHERE id = ?"
    ).get(PROJECT_ID) as { root_path: string };
    expect(project.root_path).toBe(oldRoot);
  });

  it("rejects a directory already used by another project", () => {
    const sharedRoot = path.join(root, "shared-root");
    fs.mkdirSync(sharedRoot);
    insertProject(OTHER_PROJECT_ID, "已有项目", sharedRoot);
    insertProject(PROJECT_ID, "待修复项目", path.join(root, "old-missing"));

    expect(() => relinkProjectRoot(PROJECT_ID, sharedRoot)).toThrow(/已被项目/);
    const project = state.db!.prepare(
      "SELECT root_path FROM projects WHERE id = ?"
    ).get(PROJECT_ID) as { root_path: string };
    expect(project.root_path).toBe(path.join(root, "old-missing"));
  });
});
