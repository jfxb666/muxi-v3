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

import { inspectProjectRoot, listProjectOverviews } from "../src/main/services/project-service";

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
