import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, userData: "" }));

vi.mock("electron", () => ({
  // userData 必须是临时目录：默认落点会把快照写进仓库根的 reclaim-trash/（测试残留）
  app: { getPath: () => state.userData || process.cwd(), getAppPath: () => process.cwd() },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => state.db,
  getDatabasePath: () => ":memory:",
}));

import { runMigrations } from "../src/main/database/migrations";
import { findReclaimable } from "../src/main/services/delivery-reclaim";
import { MUXI_DRAFT_PREFIX } from "../src/main/services/delivery-disk-usage";

let root: string;
let draftsRoot: string;
let rendersRoot: string;

function writeFile(relative: string, bytes: number): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes, 3));
  return full;
}

beforeEach(() => {
  state.userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-userdata-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-reclaim-"));
  draftsRoot = path.join(root, "drafts");
  rendersRoot = path.join(root, "project", "renders", "delivery");
  fs.mkdirSync(draftsRoot, { recursive: true });
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  state.db = db;
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
    "p1",
    "项目一",
    path.join(root, "project"),
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z",
  );
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(state.userData, { recursive: true, force: true });
  state.db?.close();
  state.db = null;
});

function seedPlan(id: string): void {
  state.db
    ?.prepare(
      `INSERT INTO edit_plans (id, project_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json,
        expected_duration_ms, status, created_by, created_at, updated_at)
       VALUES (?, 'p1', 1, 1, ?, '{}', '{}', 30000, 'validated', 'test', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')`,
    )
    .run(id, "a".repeat(64));
}

describe("可清理清单", () => {
  it("无 draft_exports 指向的 MUXI 草稿进入清单，有引用的计入 referenced", () => {
    const orphan = path.join(draftsRoot, `${MUXI_DRAFT_PREFIX}ORPHAN-v1`);
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, "draft_content.json"), Buffer.alloc(1024, 1));
    const kept = path.join(draftsRoot, `${MUXI_DRAFT_PREFIX}KEPT-v1`);
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, "draft_content.json"), Buffer.alloc(2048, 1));

    seedPlan("plan_aaaaaaaaaaaaaaaaaaaaaaaaaa");
    state.db
      ?.prepare(
        `INSERT INTO draft_exports (id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id, timeline_count,
           capcut_cli_version, jianying_support, generated_at, created_at)
         VALUES ('de1', 'p1', 'plan_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'KEPT-v1', ?, 'tl-1', 1,
           '0.36.0', '5.9', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')`,
      )
      .run(kept);

    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(report.items.map((item) => item.path)).toEqual([orphan]);
    expect(report.items[0]?.bytes).toBe(1024);
    expect(report.referenced).toBe(1);
    expect(report.totalBytes).toBe(1024);
  });

  it("有 render_jobs 指向的成片不进清单，无引用才进", () => {
    const referenced = writeFile("project/renders/delivery/plan_a/a.mp4", 4096);
    const orphan = writeFile("project/renders/delivery/plan_b/b.mp4", 2048);

    // render_jobs 需要 clips 行（FK）——用最小列建一条。
    // clips.asset_id 是 NOT NULL：先建一个素材行（其余列走默认值）。
    state.db
      ?.prepare(
        "INSERT INTO assets (id, project_id, source_path, has_audio, availability_status, created_at, updated_at) VALUES ('a1', 'p1', ?, 1, 'available', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run(referenced);
    state.db
      ?.prepare(
        "INSERT INTO clips (id, project_id, asset_id, name, start_ms, end_ms, status, created_at, updated_at) VALUES ('c1', 'p1', 'a1', '片段', 0, 1000, 'derived', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run();
    state.db
      ?.prepare(
        "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, created_at, updated_at) VALUES ('r1', 'c1', 'p1', ?, 'succeeded', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run(referenced);

    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(report.items.map((item) => item.path)).toEqual([orphan]);
    expect(report.items[0]?.kind).toBe("render");
    expect(report.referenced).toBe(1);
  });

  it("按字节降序排列，最大项在前", () => {
    writeFile("project/renders/delivery/x/small.mp4", 100);
    writeFile("project/renders/delivery/x/big.mp4", 9000);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(report.items.map((item) => item.bytes)).toEqual([9000, 100]);
  });

  it("不把用户自己的剪映工程当候选", () => {
    const userDir = path.join(draftsRoot, "我的短剧");
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, "draft_content.json"), Buffer.alloc(10, 1));
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(report.items).toEqual([]);
  });

  it("目录都读不到时不抛，并给告警", () => {
    const report = findReclaimable({
      projectId: "p1",
      draftsRoot: path.join(root, "missing-drafts"),
      rendersRoot: path.join(root, "missing-renders"),
    });
    expect(report.items).toEqual([]);
    expect(report.warnings.some((line) => line.includes("草稿"))).toBe(true);
  });

  it("项目不存在报 project_missing", () => {
    expect(() => findReclaimable({ projectId: "nope", draftsRoot, rendersRoot })).toThrowError(/项目不存在/);
  });
});
