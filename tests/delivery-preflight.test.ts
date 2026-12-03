import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan, lockEditPlan } from "../src/main/services/edit-plan-service";
import { estimateMp4Bytes, preflightDelivery } from "../src/main/services/delivery-preflight";
import { buildCepSpec } from "./helpers/cep-fixture";

/**
 * 交付预检（SPEC-10 §25.16）。
 *
 * 预检的价值全在「说真话」：素材不在就是 fail，不写假 pass；平台读不到磁盘余量
 * 就 warn，而不是猜一个数。这里逐条验证「能失败」的检查真的会失败。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
let db: DatabaseSync;
let projectRoot: string;
let draftsDir: string;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-preflight-project-"));
  draftsDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-preflight-drafts-"));
  seedProject(db, projectRoot, PROJECT_ID);
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  fs.rmSync(projectRoot, { recursive: true, force: true });
  fs.rmSync(draftsDir, { recursive: true, force: true });
});

function writeMedia(relPath: string): void {
  const absolute = path.join(projectRoot, relPath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, "video");
}

function seedPlan(status: "validated" | "locked" = "validated") {
  const plan = createEditPlan({ projectId: PROJECT_ID, spec: buildCepSpec(), createdBy: "t" });
  return status === "locked" ? lockEditPlan({ editPlanId: plan.id }) : plan;
}


/** 干净草稿库：测试不该为了预检去 spawn 真 CLI（慢，且在 CI 上没有剪映）。 */
const cleanLibrary = async () => ({
  scanned: 0,
  total: 0,
  unreadable: [] as string[],
  unknownSource: [] as string[],
  nonJianying: [] as string[],
  unsupportedVersion: [] as string[],
  writeGuardRefused: [] as string[],
  compatibleSeeds: 3,
  ok: true,
});
describe("交付预检", () => {
  it("素材在、目录可写、CLI 在、草稿库干净 → ready，且给出体积预估", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary,
      editPlanId: plan.id,
      draftsDir,
      capcutCliVersion: "0.36.0",
    });
    expect(result.checks.map((check) => check.id)).toEqual([
      "plan_state",
      "sources_present",
      "mp4_output_writable",
      "disk_space",
      "drafts_dir",
      "draft_library",
      "capcut_cli",
    ]);
    expect(result.checks.every((check) => check.status === "pass")).toBe(true);
    expect(result.ready).toBe(true);
    expect(result.estimatedBytes).toBe(estimateMp4Bytes(plan));
    expect(result.estimatedBytes).toBeGreaterThan(0);
  });

  it("素材缺一个 → fail 并点名，ready 变 false", async () => {
    const plan = seedPlan();
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary, editPlanId: plan.id, draftsDir, capcutCliVersion: "0.36.0" });
    const sources = result.checks.find((check) => check.id === "sources_present");
    expect(sources).toMatchObject({ status: "fail" });
    expect(sources?.message).toContain("source.mp4");
    expect(result.ready).toBe(false);
  });

  it("草稿库不可写 → fail（指向一个文件当目录）", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const notADir = path.join(projectRoot, "file-not-dir");
    fs.writeFileSync(notADir, "x");
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary, editPlanId: plan.id, draftsDir: notADir, capcutCliVersion: "0.36.0" });
    expect(result.checks.find((check) => check.id === "drafts_dir")).toMatchObject({ status: "fail" });
    expect(result.ready).toBe(false);
  });

  it("capcut-cli 缺失 → fail，且这条排在草稿库后面（不是第一个吓人）", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary, editPlanId: plan.id, draftsDir, capcutCliVersion: null });
    expect(result.checks.find((check) => check.id === "capcut_cli")).toMatchObject({ status: "fail" });
    expect(result.ready).toBe(false);
  });

  it("计划被拒 → plan_state fail（不能靠预检绕过校验状态）", async () => {
    writeMedia("source.mp4");
    const plan = createEditPlan({ projectId: PROJECT_ID, spec: buildCepSpec(), createdBy: "t" });
    // 手工把状态压成 rejected，模拟「校验没过」的库内事实
    db.prepare("UPDATE edit_plans SET status = 'rejected' WHERE id = ?").run(plan.id);
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary, editPlanId: plan.id, draftsDir, capcutCliVersion: "0.36.0" });
    expect(result.checks.find((check) => check.id === "plan_state")).toMatchObject({ status: "fail" });
    expect(result.ready).toBe(false);
  });

  it("只交付 MP4 时不检查剪映相关项", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const result = await preflightDelivery({
      libraryProbe: cleanLibrary,
      editPlanId: plan.id,
      targets: ["mp4"],
      draftsDir: null,
      capcutCliVersion: null,
    });
    expect(result.checks.map((check) => check.id)).toEqual([
      "plan_state",
      "sources_present",
      "mp4_output_writable",
      "disk_space",
    ]);
    expect(result.ready).toBe(true);
  });
  it("草稿库里有加密工程 → fail，并在 ready 前把它说清", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const result = await preflightDelivery({
      editPlanId: plan.id,
      draftsDir,
      capcutCliVersion: "0.36.0",
      libraryProbe: async () => ({
        scanned: 3,
        total: 5,
        unreadable: ["C:/drafts/MUXI-SPIKE-11x"],
        unknownSource: [],
        nonJianying: [],
        unsupportedVersion: [],
        writeGuardRefused: [],
        compatibleSeeds: 0,
        ok: false,
      }),
    });
    const check = result.checks.find((item) => item.id === "draft_library");
    expect(check).toMatchObject({ status: "fail" });
    expect(check?.message).toContain("加密或不可读");
    expect(check?.message).toContain("先整理或换一个草稿库");
    expect(result.ready).toBe(false);
  });

  it("体检跑不起来 → 只 warn，不冒充「绝对交不了」", async () => {
    writeMedia("source.mp4");
    const plan = seedPlan();
    const result = await preflightDelivery({
      editPlanId: plan.id,
      draftsDir,
      capcutCliVersion: "0.36.0",
      libraryProbe: async () => {
        throw new Error("spawn ENOENT");
      },
    });
    const check = result.checks.find((item) => item.id === "draft_library");
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("无法体检草稿库");
    expect(result.ready).toBe(true);
  });
});
