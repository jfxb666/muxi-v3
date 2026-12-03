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
  applyProjectRelocation, planProjectRelocation, relativeToRoot,
} from "../src/main/services/portability-service";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("portability service", () => {
  let tempRoot: string;
  let oldRoot: string;
  let newRoot: string;

  function insertAsset(id: string, sourcePath: string) {
    state.db!.prepare(
      "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES (?, ?, ?, 'available')"
    ).run(id, PROJECT_ID, sourcePath);
  }

  beforeEach(() => {
    state.db = new DatabaseSync(":memory:");
    runMigrations(state.db);
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-portability-"));
    oldRoot = path.join(tempRoot, "old");
    newRoot = path.join(tempRoot, "new");
    fs.mkdirSync(oldRoot);
    fs.mkdirSync(newRoot);
    state.db.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)"
    ).run(PROJECT_ID, "换机项目", oldRoot);
  });

  afterEach(() => {
    state.db?.close();
    state.db = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("rejects relative paths that escape the project root", () => {
    expect(relativeToRoot(path.join(tempRoot, "outside.mp4"), oldRoot)).toBeNull();
    expect(relativeToRoot(path.join(oldRoot, "ep01", "1.mp4"), oldRoot)).toBe(path.join("ep01", "1.mp4"));
  });

  it("does not mistake a dot-prefixed file name for a path escape", () => {
    expect(relativeToRoot(path.join(oldRoot, "..hidden.mp4"), oldRoot)).toBe("..hidden.mp4");
    expect(relativeToRoot(path.join(oldRoot, "..", "outside.mp4"), oldRoot)).toBeNull();
  });

  it("previews relocation without writing any asset path", () => {
    const assetPath = path.join(oldRoot, "1.mp4");
    insertAsset("asset-1", assetPath);

    const plan = planProjectRelocation(PROJECT_ID, newRoot);

    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0].relativePath).toBe("1.mp4");
    const stored = state.db!.prepare("SELECT source_path FROM assets WHERE id = ?").get("asset-1") as { source_path: string };
    expect(stored.source_path).toBe(assetPath);
  });

  it("relocates assets under the new root and marks present files available", () => {
    insertAsset("asset-1", path.join(oldRoot, "1.mp4"));
    fs.writeFileSync(path.join(newRoot, "1.mp4"), "video");

    const plan = planProjectRelocation(PROJECT_ID, newRoot);
    const result = applyProjectRelocation(PROJECT_ID, plan);

    expect(result.updated).toBe(1);
    expect(result.missingAfterMove).toBe(0);
    const stored = state.db!.prepare("SELECT source_path, availability_status FROM assets WHERE id = ?").get("asset-1") as { source_path: string; availability_status: string };
    expect(stored.source_path).toBe(path.join(newRoot, "1.mp4"));
    expect(stored.availability_status).toBe("available");
  });

  it("marks relocated files missing when the target does not exist", () => {
    insertAsset("asset-1", path.join(oldRoot, "1.mp4"));
    const plan = planProjectRelocation(PROJECT_ID, newRoot);
    const result = applyProjectRelocation(PROJECT_ID, plan);
    expect(result.missingAfterMove).toBe(1);

    const stored = state.db!.prepare("SELECT availability_status FROM assets WHERE id = ?").get("asset-1") as { availability_status: string };
    expect(stored.availability_status).toBe("missing");
  });

  it("keeps assets outside the old root untouched", () => {
    insertAsset("asset-outside", path.join(tempRoot, "external", "2.mp4"));
    const plan = planProjectRelocation(PROJECT_ID, newRoot);
    expect(plan.entries[0].status).toBe("outside_root");

    const result = applyProjectRelocation(PROJECT_ID, plan);
    expect(result.outsideRoot).toBe(1);
    expect(result.updated).toBe(0);
    const stored = state.db!.prepare("SELECT source_path FROM assets WHERE id = ?").get("asset-outside") as { source_path: string };
    expect(stored.source_path).toBe(path.join(tempRoot, "external", "2.mp4"));
  });

  it("rejects a stale plan without changing any asset", () => {
    insertAsset("asset-1", path.join(oldRoot, "1.mp4"));
    const plan = planProjectRelocation(PROJECT_ID, newRoot);
    insertAsset("asset-2", path.join(oldRoot, "2.mp4"));

    expect(() => applyProjectRelocation(PROJECT_ID, plan)).toThrow(/过期/);
    const count = state.db!.prepare("SELECT COUNT(*) AS c FROM assets WHERE source_path LIKE ?").get(`${oldRoot}%`) as { c: number };
    expect(count.c).toBe(2);
  });
});
