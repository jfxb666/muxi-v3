import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("danger-confirm", path.join(root, "docs", "b05-screenshots"));

const PROJECT_ID = "33555555-1111-4111-8111-111111111111";
const ASSET_A = "33555555-2222-4222-8222-222222222221";
const ASSET_B = "33555555-2222-4222-8222-222222222222";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

// node:sqlite does not export SQLInputValue, so bound parameters are typed locally.
type SqlParam = null | number | bigint | string | NodeJS.ArrayBufferView;

function queryDb<T>(sql: string, ...params: SqlParam[]): T[] {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "确认弹窗验收项目", projectRoot);
    for (const [index, id] of [ASSET_A, ASSET_B].entries()) {
      const mediaPath = path.join(projectRoot, `asset-${index + 1}.mp4`);
      fs.writeFileSync(mediaPath, "placeholder media for confirm dialog test");
      db.prepare(
        "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
      ).run(id, PROJECT_ID, mediaPath);
    }
  } finally {
    db.close();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-danger-confirm-"));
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
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("project deletion uses the shared confirm dialog: cancel, ESC and focus rules", async () => {
  await expect(page.getByTestId("project-card")).toHaveCount(1);
  const dialog = page.getByRole("dialog", { name: "删除项目" });

  // 打开确认弹窗：说明包含项目名与可恢复性，默认焦点在「取消」。
  await page.getByTestId("project-delete").click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("确认弹窗验收项目");
  await expect(dialog).toContainText("不会删除源文件");
  await expect(dialog).toContainText("无法撤销");
  await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "01-project-delete-confirm-1440x900.png"), animations: "disabled" });

  // 取消（按钮）：项目仍在，数据库无变化。
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM projects WHERE id = ?", PROJECT_ID)[0].count).toBe(1);

  // ESC 取消：同样无副作用。
  await page.getByTestId("project-delete").click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM projects WHERE id = ?", PROJECT_ID)[0].count).toBe(1);
});

test("bulk asset removal confirm shows the real selection count and supports cancel", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/assets`);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
  await page.getByTestId("asset-select-all").click();
  const bulkButton = page.getByTestId("asset-remove-selected");
  await expect(bulkButton).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "批量移除素材引用" });
  await bulkButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("2 个素材引用");
  await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
  await page.screenshot({ path: path.join(screenshotDir, "02-bulk-remove-confirm-1440x900.png"), animations: "disabled" });

  // 取消：素材全部保留。
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM assets WHERE project_id = ?", PROJECT_ID)[0].count).toBe(2);

  // 确认：两条引用被移除，源文件保留在磁盘上。
  await bulkButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId("asset-select-all")).toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM assets WHERE project_id = ?", PROJECT_ID)[0].count).toBe(0);
  fs.mkdirSync(path.join(projectRoot), { recursive: true });
  expect(fs.readdirSync(projectRoot).filter((name) => name.endsWith(".mp4"))).toHaveLength(2);
});

test("single asset removal uses the same confirm dialog", async () => {
  // 重新种入一个素材，从素材行移除按钮走同一确认流程。
  const db = new DatabaseSync(dbPath);
  try {
    const mediaPath = path.join(projectRoot, "single.mp4");
    fs.writeFileSync(mediaPath, "placeholder");
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
    ).run("33555555-2222-4222-8222-222222222223", PROJECT_ID, mediaPath);
  } finally {
    db.close();
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
  const removeButtons = page.getByTestId("asset-remove");
  await expect(removeButtons).toHaveCount(1);
  const dialog = page.getByRole("dialog", { name: "移除素材引用" });
  await removeButtons.first().click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("single.mp4");
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM assets WHERE project_id = ?", PROJECT_ID)[0].count).toBe(0);
});

test("project deletion executes exactly once on confirm", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, "#/projects");
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByTestId("project-card")).toHaveCount(1);
  const dialog = page.getByRole("dialog", { name: "删除项目" });
  await page.getByTestId("project-delete").click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId("project-card")).toHaveCount(0);
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM projects WHERE id = ?", PROJECT_ID)[0].count).toBe(0);
  await page.screenshot({ path: path.join(screenshotDir, "03-project-deleted-1440x900.png"), animations: "disabled" });
});

test("confirm dialog stays usable at 640x800", async () => {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run("33555555-1111-4111-8111-111111111112", "窄屏确认项目", projectRoot);
  } finally {
    db.close();
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await page.getByTestId("project-delete").click();
  const dialog = page.getByRole("dialog", { name: "删除项目" });
  await expect(dialog).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await page.screenshot({ path: path.join(screenshotDir, "04-confirm-640x800.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});
