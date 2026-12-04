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
import { findReclaimable, listReclaimRecords, reclaimItems } from "../src/main/services/delivery-reclaim";
import { MUXI_DRAFT_PREFIX } from "../src/main/services/delivery-disk-usage";

let root: string;
let draftsRoot: string;
let rendersRoot: string;

function makeDraft(name: string, bytes: number): string {
  const dir = path.join(draftsRoot, `${MUXI_DRAFT_PREFIX}${name}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "draft_content.json"), Buffer.alloc(bytes, 1));
  return dir;
}

function makeRender(relative: string, bytes: number): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes, 3));
  return full;
}

beforeEach(() => {
  state.userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-userdata-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-reclaim-run-"));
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

describe("执行清理", () => {
  it("指纹一致时删掉勾选项，返回字节数", () => {
    const orphan = makeDraft("ORPHAN-v1", 1024);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    const result = reclaimItems({
      projectId: "p1",
      token: report.token,
      paths: [orphan],
      draftsRoot,
      rendersRoot,
    });

    expect(fs.existsSync(orphan)).toBe(false);
    expect(result.removed).toEqual([{ path: orphan, bytes: 1024 }]);
    expect(result.removedBytes).toBe(1024);
    expect(result.refused).toEqual([]);
  });

  it("清单变了（指纹不符）一项都不删", () => {
    const orphan = makeDraft("ORPHAN-v1", 512);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    // 扫描之后又多了一个可清理项：用户确认的是旧清单。
    makeDraft("LATE-v1", 256);

    expect(() =>
      reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot }),
    ).toThrowError(/清单已变化/);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("只删清单内的路径，其它路径被拒绝", () => {
    const orphan = makeDraft("ORPHAN-v1", 100);
    // 用户自己的工程（非 MUXI- 前缀）永远不在清单里，因此也永远删不掉。
    const outsider = path.join(draftsRoot, "我的短剧");
    fs.mkdirSync(outsider, { recursive: true });
    fs.writeFileSync(path.join(outsider, "draft_content.json"), Buffer.alloc(100, 1));
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    const result = reclaimItems({
      projectId: "p1",
      token: report.token,
      paths: [orphan, outsider],
      draftsRoot,
      rendersRoot,
    });

    expect(result.removed.map((item) => item.path)).toEqual([orphan]);
    expect(result.refused).toEqual([{ path: outsider, reason: "不在当前可清理清单内" }]);
    expect(fs.existsSync(outsider)).toBe(true);
  });

  it("有引用的产物不在清单里，因此也删不掉", () => {
    const kept = makeRender("project/renders/delivery/plan_a/a.mp4", 2048);
    state.db
      ?.prepare(
        "INSERT INTO assets (id, project_id, source_path, has_audio, availability_status, created_at, updated_at) VALUES ('a1', 'p1', ?, 1, 'available', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run(kept);
    state.db
      ?.prepare(
        "INSERT INTO clips (id, project_id, asset_id, name, start_ms, end_ms, status, created_at, updated_at) VALUES ('c1', 'p1', 'a1', '片段', 0, 1000, 'derived', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run();
    state.db
      ?.prepare(
        "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, created_at, updated_at) VALUES ('r1', 'c1', 'p1', ?, 'succeeded', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z')",
      )
      .run(kept);

    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(report.items).toEqual([]);

    const result = reclaimItems({ projectId: "p1", token: report.token, paths: [kept], draftsRoot, rendersRoot });
    expect(result.removed).toEqual([]);
    expect(result.refused[0]?.reason).toBe("不在当前可清理清单内");
    expect(fs.existsSync(kept)).toBe(true);
  });

  it("清单里的目录在确认前被外部删掉时，指纹失效、整批拒绝（保守）",
    () => {
      const orphan = makeDraft("ORPHAN-v1", 64);
      const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
      fs.rmSync(orphan, { recursive: true, force: true });

      expect(() =>
        reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot }),
      ).toThrowError(/清单已变化/);
    });


  it("删除前先把结构文件快照到回收站，删除结果里带快照摘要", () => {
    const draft = makeDraft("snap", 32);
    const trashRoot = path.join(root, "trash");
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    const result = reclaimItems({
      projectId: "p1",
      token: report.token,
      paths: [draft],
      draftsRoot,
      rendersRoot,
      trashRoot,
    });

    expect(result.removed).toHaveLength(1);
    expect(result.snapshot?.kept).toHaveLength(1);
    expect(fs.existsSync(path.join(result.snapshot!.kept[0]!.copyPath, "draft_content.json"))).toBe(true);
  });

  it("快照失败就不删：没有证据的删除比不删更糟", () => {
    const draft = makeDraft("nofail", 32);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    // 让 trashRoot 指向一个「文件」，mkdir 必然失败。
    const notADirectory = path.join(root, "trash-is-a-file");
    fs.writeFileSync(notADirectory, "x");

    expect(() =>
      reclaimItems({
        projectId: "p1",
        token: report.token,
        paths: [draft],
        draftsRoot,
        rendersRoot,
        trashRoot: notADirectory,
      }),
    ).toThrow(/快照失败/);
    expect(fs.existsSync(draft)).toBe(true);
  });
  it("空选择直接拒绝", () => {
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    expect(() => reclaimItems({ projectId: "p1", token: report.token, paths: [], draftsRoot, rendersRoot })).toThrowError(
      /没有选择要清理的项/,
    );
  });

  it("删除成功后写入审计记录，指纹与字节数与结果一致", () => {
    const orphan = makeDraft("ORPHAN-v1", 777);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    const result = reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot });

    const records = listReclaimRecords("p1");
    expect(records).toHaveLength(1);
    expect(records[0]?.listToken).toBe(report.token);
    expect(records[0]?.removedCount).toBe(1);
    expect(records[0]?.removedBytes).toBe(result.removedBytes);
    expect(records[0]?.removed).toEqual(result.removed);
  });

  it("一项都没删时不写审计（空操作不需要流水）", () => {
    const orphan = makeDraft("ORPHAN-v1", 10);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
    reclaimItems({ projectId: "p1", token: report.token, paths: [path.join(draftsRoot, "不存在")], draftsRoot, rendersRoot });
    expect(listReclaimRecords("p1")).toEqual([]);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("审计按时间倒序返回并遵守 limit", () => {
    const a = makeDraft("A-v1", 1);
    const b = makeDraft("B-v1", 2);
    for (const target of [a, b]) {
      const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });
      reclaimItems({ projectId: "p1", token: report.token, paths: [target], draftsRoot, rendersRoot });
    }

    const all = listReclaimRecords("p1");
    expect(all).toHaveLength(2);
    expect(all[0]?.removed[0]?.path).toBe(b);
    expect(listReclaimRecords("p1", 1)).toHaveLength(1);
  });
});
