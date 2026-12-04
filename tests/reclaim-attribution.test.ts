import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, userData: "" }));

vi.mock("electron", () => ({
  app: { getPath: () => state.userData || process.cwd(), getAppPath: () => process.cwd() },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => state.db,
  getDatabasePath: () => ":memory:",
}));

import { runMigrations } from "../src/main/database/migrations";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { findReclaimable, listReclaimRecords, reclaimItems } from "../src/main/services/delivery-reclaim";
import { operatorIdentity } from "../src/main/services/operator-identity";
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

beforeEach(() => {
  state.userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-userdata-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-reclaim-attrib-"));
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

describe("清理审计的归因（§25.136）", () => {
  it("显式传入的操作者被记进审计记录", () => {
    const orphan = makeDraft("ORPHAN-A", 512);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    reclaimItems({
      projectId: "p1",
      token: report.token,
      paths: [orphan],
      draftsRoot,
      rendersRoot,
      requestedBy: "alice@design-box",
    });

    const [record] = listReclaimRecords("p1");
    expect(record?.requestedBy).toBe("alice@design-box");
  });

  it("不传时由主进程补齐身份，而不是留一个空字符串", () => {
    const orphan = makeDraft("ORPHAN-B", 256);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot });

    const [record] = listReclaimRecords("p1");
    expect(record?.requestedBy).toBe(operatorIdentity());
    expect(record?.requestedBy.length ?? 0).toBeGreaterThan(0);
  });

  it("空白字符串不算身份，仍然落成系统账户", () => {
    const orphan = makeDraft("ORPHAN-C", 128);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    reclaimItems({
      projectId: "p1",
      token: report.token,
      paths: [orphan],
      draftsRoot,
      rendersRoot,
      requestedBy: "   ",
    });

    expect(listReclaimRecords("p1")[0]?.requestedBy).toBe(operatorIdentity());
  });

  it("同一份清单指纹只能成功执行一次：重放被拒，文件不会被再删一遍", () => {
    const orphan = makeDraft("ORPHAN-D", 1024);
    const report = findReclaimable({ projectId: "p1", draftsRoot, rendersRoot });

    reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot });

    // 重放：同一个 token、同一批路径（此时清单已重算，token 本来就对不上）
    expect(() =>
      reclaimItems({ projectId: "p1", token: report.token, paths: [orphan], draftsRoot, rendersRoot }),
    ).toThrow(DeliveryError);
    // 只留下第一次那条审计：重放不该伪造第二条「删了同样的东西」
    expect(listReclaimRecords("p1")).toHaveLength(1);
  });
});
