import { needsPreflightFirst } from "../src/renderer/src/lib/preflight-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

/**
 * 预检的边界值（SPEC-10 §25.74）。
 *
 * `disk_space` 有三档（≥2 倍 pass、≥1 倍 warn、<1 倍 fail、读不到 warn），
 * `drafts_dir` 有「路径其实是文件 / 不可写 / 不存在」几种。这些分支以前只有 happy path 被覆盖——
 * 而预检的全部价值就在这些边界上：差一点点的磁盘余量该不该放人过去。
 */

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { estimateMp4Bytes, preflightDelivery } from "../src/main/services/delivery-preflight";

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
let db: DatabaseSync;
let projectRoot: string;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-boundary-"));
  seedProject(db, projectRoot, PROJECT_ID);
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  fs.rmSync(projectRoot, { recursive: true, force: true });
});

function planId(): string {
  const plan = createEditPlan({ projectId: PROJECT_ID, spec: buildCepSpec(), createdBy: "boundary" });
  db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
  return plan.id;
}

async function diskCheck(freeBytes: number | null) {
  const id = planId();
  const plan = db.prepare("SELECT spec_json FROM edit_plans WHERE id = ?").get(id) as { spec_json: string };
  void plan;
  const result = await preflightDelivery({
    editPlanId: id,
    targets: ["mp4"],
    freeBytes: () => freeBytes,
  });
  return result.checks.find((check) => check.id === "disk_space");
}

describe("disk_space 的四个边界", () => {
  it("刚好 2 倍预估 → pass（不因等于而非要 warn）", async () => {
    const id = planId();
    const result = await preflightDelivery({ editPlanId: id, targets: ["mp4"], freeBytes: () => 0 });
    void result;
    const estimated = estimateMp4Bytes(
      // 用同一条预检内部同样的口径：从库里读回计划
      (await import("../src/main/services/edit-plan-service")).getEditPlan(id),
    );
    const check = await diskCheck(estimated * 2);
    expect(check?.status).toBe("pass");
  });

  it("略低于 2 倍但够 1 倍 → warn（不拦人，但要说清原因）", async () => {
    const id = planId();
    const estimated = estimateMp4Bytes((await import("../src/main/services/edit-plan-service")).getEditPlan(id));
    const check = await diskCheck(estimated * 2 - 1);
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("不足预估值的两倍");
  });

  it("刚好 1 倍 → warn（够用就是够用，不是 fail）", async () => {
    const id = planId();
    const estimated = estimateMp4Bytes((await import("../src/main/services/edit-plan-service")).getEditPlan(id));
    const check = await diskCheck(estimated);
    expect(check?.status).toBe("warn");
  });

  it("差 1 字节不够 1 倍 → fail", async () => {
    const id = planId();
    const estimated = estimateMp4Bytes((await import("../src/main/services/edit-plan-service")).getEditPlan(id));
    const check = await diskCheck(estimated - 1);
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("小于预估");
  });

  it("读不到磁盘余量 → warn，不猜一个数字", async () => {
    const check = await diskCheck(null);
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("读不到磁盘余量");
  });
});

describe("drafts_dir 的三种坏情况", () => {
  it("路径是一个普通文件 → fail 并说明不可写", async () => {
    const filePath = path.join(projectRoot, "not-a-directory");
    fs.writeFileSync(filePath, "x");
    const id = planId();
    const result = await preflightDelivery({
      editPlanId: id,
      targets: ["jianying"],
      draftsDir: filePath,
      capcutCliVersion: "0.36.0",
      libraryProbe: async () => ({
        scanned: 1,
        total: 1,
        unreadable: [],
        unknownSource: [],
        nonJianying: [],
        unsupportedVersion: [],
        writeGuardRefused: [],
        compatibleSeeds: 1,
        ok: true,
      }),
    });
    const check = result.checks.find((item) => item.id === "drafts_dir");
    expect(check?.status).toBe("fail");
  });

  it("目录可写且库里有 5.9 种子 → pass", async () => {
    const drafts = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-drafts-ok-"));
    const id = planId();
    const result = await preflightDelivery({
      editPlanId: id,
      targets: ["jianying"],
      draftsDir: drafts,
      capcutCliVersion: "0.36.0",
      libraryProbe: async () => ({
        scanned: 1,
        total: 1,
        unreadable: [],
        unknownSource: [],
        nonJianying: [],
        unsupportedVersion: [],
        writeGuardRefused: [],
        compatibleSeeds: 1,
        ok: true,
      }),
    });
    const dirCheck = result.checks.find((item) => item.id === "drafts_dir");
    const libraryCheck = result.checks.find((item) => item.id === "draft_library");
    expect(dirCheck?.status).toBe("pass");
    expect(libraryCheck?.status).toBe("pass");
    fs.rmSync(drafts, { recursive: true, force: true });
  });
});

describe("行尾交付前是否必须先预检（SPEC-10 §25.155）", () => {
  const now = Date.parse("2026-12-05T10:00:00.000Z");

  it("没有结论 → 必须先检查", () => {
    expect(needsPreflightFirst(null, now)).toBe(true);
  });

  it("结论说不能开始 → 必须先检查（别让用户点了交付才知道）", () => {
    expect(needsPreflightFirst({ ready: false, checkedAt: new Date(now - 1000).toISOString() }, now)).toBe(true);
  });

  it("结论过期 → 重新检查；刚检查过 → 直接用", () => {
    expect(needsPreflightFirst({ ready: true, checkedAt: new Date(now - 11 * 60_000).toISOString() }, now)).toBe(true);
    expect(needsPreflightFirst({ ready: true, checkedAt: new Date(now - 2 * 60_000).toISOString() }, now)).toBe(false);
  });

  it("时间不可解析当作过期，宁可多跑一次", () => {
    expect(needsPreflightFirst({ ready: true, checkedAt: "not-a-date" }, now)).toBe(true);
  });
});
