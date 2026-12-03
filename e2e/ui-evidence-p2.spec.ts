// P2 UI evidence: renders the two screens changed by the batch-configuration and
// role-count fixes, and asserts the new surface is present (regression guard for
// the ConfirmDialog refactors on these pages too).
// Screenshots go to the isolated artifacts dir, so repository evidence under docs/ is never overwritten.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("ui-evidence-p2", path.join(root, "docs", "c01-screenshots"));

const PROJECT_ID = "99000000-1111-4111-8111-111111111111";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "P2 界面证据项目", projectRoot);
  } finally {
    db.close();
  }
}

async function goto(hash: string): Promise<void> {
  await page.evaluate((value) => { window.location.hash = value; }, hash);
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", name);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p2-evidence-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project-root");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot);
  dbPath = path.join(userData, "data", "muxi.db");
  seedDatabase();
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("batch creation exposes configurable hook/ending reuse limits", async () => {
  await goto(`#/project/${PROJECT_ID}/batches`);
  await expect(page.getByRole("heading", { name: "批量生产" })).toBeVisible();
  await page.getByRole("button", { name: "新建批次" }).click();
  const hookLimit = page.getByTestId("batch-max-hook-reuse");
  const endingLimit = page.getByTestId("batch-max-ending-reuse");
  await expect(hookLimit).toBeVisible();
  await expect(endingLimit).toBeVisible();
  await expect(hookLimit).toHaveValue("3");
  await expect(endingLimit).toHaveValue("3");
  await hookLimit.fill("2");
  await endingLimit.fill("4");
  await expect(hookLimit).toHaveValue("2");
  await shot("01-batches-reuse-limits-after.png");
});

test("agent workbench reports the configured-role count from the role list", async () => {
  await goto("#/agent");
  // 角色计数移到模型状态条，文案随之调整；仍只统计当前 tab 的 3 个角色。
  await expect(page.getByText("0/3 个角色")).toBeVisible();
  await expect(page.getByText("0/6")).toHaveCount(0);
  await shot("02-agent-workbench-role-count-after.png");
});
