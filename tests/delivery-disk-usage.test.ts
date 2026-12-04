import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, dbPath: ":memory:" }));

vi.mock("electron", () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd() },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => state.db,
  getDatabasePath: () => state.dbPath,
}));

import { runMigrations } from "../src/main/database/migrations";
import {
  MAX_SCAN_ENTRIES,
  MUXI_DRAFT_PREFIX,
  measureDiskUsage,
} from "../src/main/services/delivery-disk-usage";

let root: string;

function writeFile(relative: string, bytes: number): void {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes, 7));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-disk-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  state.db = db;
  db.prepare(
    "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run("p1", "项目一", path.join(root, "project"), "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  state.db?.close();
  state.db = null;
});

describe("交付产物磁盘占用", () => {
  it("分别统计成品与 MUXI 草稿，并忽略其它草稿", () => {
    writeFile("project/renders/b1/a.mp4", 2048);
    writeFile("project/renders/b1/parts/part_000.mp4", 512);
    writeFile(`drafts/${MUXI_DRAFT_PREFIX}ACC-v1/draft_content.json`, 1024);
    writeFile("drafts/用户的工程/draft_content.json", 9999);

    const report = measureDiskUsage({
      projectId: "p1",
      draftsRoot: path.join(root, "drafts"),
      databasePath: path.join(root, "none.db"),
    });

    expect(report.renders.bytes).toBe(2560);
    expect(report.renders.files).toBe(2);
    expect(report.drafts.drafts).toBe(1);
    expect(report.drafts.bytes).toBe(1024);
    expect(report.databaseBytes).toBe(0);
    expect(report.totalBytes).toBe(2560 + 1024);
  });

  it("目录不存在时记 0 并标记 missing，不抛", () => {
    const report = measureDiskUsage({
      projectId: "p1",
      draftsRoot: path.join(root, "no-drafts"),
      databasePath: path.join(root, "none.db"),
    });
    expect(report.renders.bytes).toBe(0);
    expect(report.renders.missing).toBe(true);
    expect(report.drafts.missing).toBe(true);
    expect(report.warnings.some((line) => line.includes("草稿"))).toBe(true);
  });

  it("项目不存在报 project_missing", () => {
    expect(() => measureDiskUsage({ projectId: "plan_missing", draftsRoot: root })).toThrowError(/项目不存在/);
  });

  it("符号链接不被跟随，避免统计到项目外", () => {
    const outside = path.join(root, "outside.mp4");
    fs.writeFileSync(outside, Buffer.alloc(4096, 1));
    fs.mkdirSync(path.join(root, "project", "renders"), { recursive: true });
    try {
      fs.symlinkSync(outside, path.join(root, "project", "renders", "link.mp4"));
    } catch {
      return; // 平台不允许创建符号链接时跳过（Windows 非管理员常见）。
    }
    const report = measureDiskUsage({ projectId: "p1", draftsRoot: path.join(root, "d"), databasePath: path.join(root, "n.db") });
    expect(report.renders.bytes).toBe(0);
  });

  it("条目超上限时给下限值并告警", () => {
    // 真造 5000 个文件要 7 秒以上，且和被测逻辑无关：用上限的入口参数化来验同一条判定。
    const count = 12;
    for (let index = 0; index < count; index += 1) {
      writeFile(`project/renders/many/f${index}.txt`, 1);
    }
    const report = measureDiskUsage({
      projectId: "p1",
      draftsRoot: path.join(root, "d"),
      databasePath: path.join(root, "n.db"),
      maxEntries: 5,
    });
    expect(report.warnings.some((line) => line.includes("占用为下限值"))).toBe(true);
    expect(report.renders.files).toBeLessThan(count);
  });
});
