import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("task-center-refresh", path.join(root, "docs", "b04-screenshots"));

const PROJECT_ID = "22333333-1111-4111-8111-111111111111";
const ASSET_ID = "22333333-2222-4222-8222-222222222222";
const CLIP_DONE = "22333333-3333-4333-8333-333333333331";
const CLIP_ACTIVE = "22333333-3333-4333-8333-333333333332";
const JOB_DONE = "22333333-4444-4444-8444-444444444441";
const JOB_ACTIVE = "22333333-4444-4444-8444-444444444442";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let dbPath = "";
const pageErrors: string[] = [];

function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    const dummyMedia = path.join(tempRoot, "dummy-media.mp4");
    fs.writeFileSync(dummyMedia, "placeholder path for refresh stability test");
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "刷新稳定性 · 项目", tempRoot);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
    ).run(ASSET_ID, PROJECT_ID, dummyMedia);
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '已完成片段', 200, 1200)"
    ).run(CLIP_DONE, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '进行中片段', 500, 2000)"
    ).run(CLIP_ACTIVE, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/done.mp4', 'completed', 'done', 100)"
    ).run(JOB_DONE, CLIP_DONE, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/active.mp4', 'paused', 'render', 42)"
    ).run(JOB_ACTIVE, CLIP_ACTIVE, PROJECT_ID);
    const insertEvent = db.prepare(
      "INSERT INTO task_events (task_id, sequence, event_type, stage, message, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (let index = 1; index <= 10; index += 1) {
      insertEvent.run(JOB_DONE, index, index === 10 ? "completed" : "progress", index === 10 ? "done" : "render", `事件 ${index} · 渲染推进正常`, `2026-11-21 10:00:${String(index).padStart(2, "0")}`);
    }
    for (let index = 1; index <= 3; index += 1) {
      insertEvent.run(JOB_ACTIVE, index, "progress", "render", `事件 ${index} · 暂停前推进`, `2026-11-21 11:00:${String(index).padStart(2, "0")}`);
    }
  } finally {
    db.close();
  }
}

async function gotoTaskCenter(query = ""): Promise<void> {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/tasks${query}`);
  await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-task-refresh-"));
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
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("?task= deep link still positions on the requested task", async () => {
  await gotoTaskCenter(`?task=${JOB_DONE}`);
  const detail = page.getByTestId("task-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByText("已完成片段")).toBeVisible();
  await expect(detail).toContainText("输出：C:/tmp/done.mp4");
});

test("approval input and event-log scroll survive multiple auto-refresh cycles", async () => {
  await gotoTaskCenter(`?task=${JOB_DONE}`);
  const detail = page.getByTestId("task-detail");
  const reasonInput = detail.locator("#review-reason");
  await reasonInput.fill("刷新期间输入保持测试理由ABC");
  const reviewerInput = detail.locator("#reviewer-label");
  await reviewerInput.fill("验收员甲");

  // 滚动事件日志到底部，记录位置。
  const eventLog = detail.locator("div.max-h-64.overflow-auto");
  await eventLog.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  const scrollTopBefore = await eventLog.evaluate((node) => node.scrollTop);
  expect(scrollTopBefore).toBeGreaterThan(0);

  // 等待超过两个自动刷新周期（2.5s × 2 + 余量）。
  await page.waitForTimeout(6200);

  // 输入草稿保持（自动刷新不清空未提交输入）。
  await expect(reasonInput).toHaveValue("刷新期间输入保持测试理由ABC");
  await expect(reviewerInput).toHaveValue("验收员甲");
  // 事件日志滚动位置保持。
  const scrollTopAfter = await eventLog.evaluate((node) => node.scrollTop);
  expect(scrollTopAfter).toBe(scrollTopBefore);
  // 选中任务稳定，筛选保持「全部」。
  await expect(page.getByTestId("task-detail").getByText("已完成片段")).toBeVisible();
  await expect(page.getByRole("button", { name: "全部", exact: true })).toHaveClass(/is-active/);
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "01-refresh-input-stable-1440x900.png"), animations: "disabled" });
});

test("rapid filter switching settles on the last selected filter without stale rows", async () => {
  await gotoTaskCenter();
  // 快速连续切换筛选：旧筛选的在途请求不得覆盖最新筛选结果。
  await page.getByRole("button", { name: "已完成", exact: true }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: "已完成", exact: true }).click();
  await page.waitForTimeout(3200);
  await expect(page.getByRole("button", { name: "已完成", exact: true })).toHaveClass(/is-active/);
  const rows = page.getByTestId("task-list").locator("button.mui-task-row");
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId("task-list").getByText("已完成片段")).toBeVisible();
  await expect(page.getByTestId("task-list").getByText("进行中片段")).toHaveCount(0);
  await page.screenshot({ path: path.join(screenshotDir, "02-filter-settled-1440x900.png"), animations: "disabled" });

  // 回到「全部」后两条任务均可见，选中任务详情保持一致。
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(page.getByTestId("task-list").locator("button.mui-task-row")).toHaveCount(2);
});

test("no renderer errors after navigating away during active refresh", async () => {
  await gotoTaskCenter();
  await expect(page.getByTestId("task-list").locator("button.mui-task-row")).toHaveCount(2);
  // 刷新周期内离开页面，等待两个周期确认卸载后无状态更新报错。
  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await page.waitForTimeout(6000);
  expect(pageErrors).toEqual([]);
});

test("task detail stays usable at 640x800 during refresh", async () => {
  await gotoTaskCenter(`?task=${JOB_DONE}`);
  const detail = page.getByTestId("task-detail");
  await expect(detail).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await page.waitForTimeout(3000);
  await expect(detail.getByText("已完成片段")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDir, "03-detail-640x800.png"), animations: "disabled" });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});
