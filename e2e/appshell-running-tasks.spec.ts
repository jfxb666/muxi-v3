import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("appshell-running-tasks", path.join(root, "docs", "b03-screenshots"));

const PROJECT_ID = "12333333-1111-4111-8111-111111111111";
const SECOND_PROJECT_ID = "12333333-2222-4222-8222-222222222222";
const ASSET_ID = "12333333-3333-4333-8333-333333333333";
const CLIP_A = "12333333-4444-4444-8444-444444444441";
const CLIP_B = "12333333-4444-4444-8444-444444444442";
const JOB_QUEUED = "12333333-5555-4555-8555-555555555551";
const JOB_RUNNING = "12333333-5555-4555-8555-555555555552";
const JOB_DONE = "12333333-5555-4555-8555-555555555553";
const SECOND_JOB_QUEUED = "12333333-5555-4555-8555-555555555554";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let dbPath = "";

// node:sqlite does not export SQLInputValue, so bound parameters are typed locally.
type SqlParam = null | number | bigint | string | NodeJS.ArrayBufferView;

function runDb(sql: string, ...params: SqlParam[]): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    const dummyMedia = path.join(tempRoot, "dummy-media.mp4");
    fs.writeFileSync(dummyMedia, "not a real media file, only used as a path for task counting");
    for (const [id, name] of [
      [PROJECT_ID, "任务计数 · 项目一"],
      [SECOND_PROJECT_ID, "任务计数 · 项目二"],
    ] as const) {
      db.prepare(
        "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
      ).run(id, name, tempRoot);
    }
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
    ).run(ASSET_ID, PROJECT_ID, dummyMedia);
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '计数片段一', 200, 1200)"
    ).run(CLIP_A, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '计数片段二', 500, 2000)"
    ).run(CLIP_B, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/out-1.mp4', 'queued', 'queued', 0)"
    ).run(JOB_QUEUED, CLIP_A, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/out-2.mp4', 'paused', 'render', 35)"
    ).run(JOB_RUNNING, CLIP_A, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/out-3.mp4', 'completed', 'done', 100)"
    ).run(JOB_DONE, CLIP_B, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/out-4.mp4', 'queued', 'queued', 0)"
    ).run(SECOND_JOB_QUEUED, CLIP_A, SECOND_PROJECT_ID);
  } finally {
    db.close();
  }
}

async function gotoProject(projectId: string): Promise<void> {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${projectId}/assets`);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
}

const chip = () => page.getByTestId("topbar-running-tasks");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-running-tasks-"));
  userData = path.join(tempRoot, "userData");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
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

test("shows the real count of active tasks for the current project", async () => {
  await gotoProject(PROJECT_ID);
  await expect(chip()).toHaveText(/任务 · 2/);
  await expect(chip()).toHaveAttribute("title", /2 个任务进行中/);
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "01-running-count-1440x900.png"), animations: "disabled" });
});

test("clicking the count opens the task center", async () => {
  await chip().click();
  await expect(page).toHaveURL(new RegExp(`/project/${PROJECT_ID}/tasks`));
  await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDir, "02-task-center-1440x900.png"), animations: "disabled" });
});

test("switching projects switches the counting scope", async () => {
  await gotoProject(SECOND_PROJECT_ID);
  await expect(chip()).toHaveText(/任务 · 1/);
  await gotoProject(PROJECT_ID);
  await expect(chip()).toHaveText(/任务 · 2/);
});

test("count refreshes in place within one poll cycle after tasks finish", async () => {
  await gotoProject(PROJECT_ID);
  await expect(chip()).toHaveText(/任务 · 2/);
  runDb("UPDATE render_jobs SET status = 'completed' WHERE id = ?", JOB_RUNNING);
  // 12s 轮询周期内原地更新为 1（queued 仍在进行中）。
  await expect(chip()).toHaveText(/任务 · 1/, { timeout: 20000 });
  runDb("UPDATE render_jobs SET status = 'completed' WHERE id = ?", JOB_QUEUED);
  // 全部完成后回到空闲：隐藏计数，显示真实 0 语义（仅「任务」）。
  await expect(chip()).toHaveText(/^任务$/, { timeout: 20000 });
  await expect(chip()).toHaveAttribute("title", /当前没有进行中的任务/);
  await page.screenshot({ path: path.join(screenshotDir, "03-idle-zero-1440x900.png"), animations: "disabled" });
});

test("count entry stays visible and clickable at 640x800", async () => {
  runDb("UPDATE render_jobs SET status = 'queued' WHERE id = ?", JOB_DONE);
  await gotoProject(PROJECT_ID);
  await expect(chip()).toHaveText(/任务 · 1/, { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await expect(chip()).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDir, "04-running-count-640x800.png"), animations: "disabled" });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});

// —— 以下为失败注入用例（removeHandler 无法无损恢复，因此放在文件末尾） ——

test("keeps the last real value and hints instead of faking zero when refresh fails", async () => {
  // 建立非零基线（真实 handler 仍注册）。
  runDb("UPDATE render_jobs SET status = 'paused' WHERE id = ?", JOB_QUEUED);
  await expect(chip()).toHaveText(/任务 · 1/, { timeout: 20000 });
  // 注入失败：后续轮询失败时保留上次真实值（1），并以 title 提示，不显示假 0。
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:tasks:list");
    ipcMain.handle("muxi:tasks:list", () => ({ ok: false, error: "测试注入：任务查询失败" }));
  });
  await expect(chip()).toHaveAttribute("title", /最近一次任务状态刷新失败/, { timeout: 20000 });
  await expect(chip()).toHaveText(/任务 · 1/);
});

test("no fake count is shown before the first successful load", async () => {
  // 整页重载使 AppShell 重新挂载（计数状态复位为未知）；handler 仍处于注入失败状态。
  await page.reload();
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible({ timeout: 20000 });
  // 首次加载即失败：仅显示「任务」，不显示假 0，也不显示编造的计数。
  await expect(chip()).toHaveText(/^任务$/, { timeout: 20000 });
  await expect(chip()).not.toHaveText(/·/);
});
