import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("asset-filter-scope", path.join(root, "docs", "b07-screenshots"));

const PROJECT_ID = "55777777-1111-4111-8111-111111111111";
const ASSETS = [
  "55777777-2222-4222-8222-222222222221",
  "55777777-2222-4222-8222-222222222222",
  "55777777-2222-4222-8222-222222222223",
];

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
    ).run(PROJECT_ID, "素材筛选验收项目", projectRoot);
    // 三种状态：2 个可用（其一已识别）、1 个文件缺失。
    const rows = [
      { id: ASSETS[0], name: " beta镜头.mp4", status: "available", analyzed: true },
      { id: ASSETS[1], name: "alpha开场.mp4", status: "available", analyzed: false },
      { id: ASSETS[2], name: "gamma结尾.mp4", status: "missing", analyzed: false },
    ] as const;
    for (const row of rows) {
      const mediaPath = path.join(projectRoot, row.name.trim());
      fs.writeFileSync(mediaPath, "placeholder media for filter test");
      db.prepare(
        "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 4000, 320, 180, 25, 1, ?)"
      ).run(row.id, PROJECT_ID, mediaPath, row.status);
      if (row.analyzed) {
        db.prepare(
          "INSERT INTO analysis_runs (id, project_id, asset_id, status, summary) VALUES (?, ?, ?, 'completed', '测试识别完成')"
        ).run(`55777777-3333-4333-8333-33333333${rows.indexOf(row) === 0 ? "01" : "02"}`, PROJECT_ID, row.id);
      }
    }
  } finally {
    db.close();
  }
}

async function gotoAssets(): Promise<void> {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/assets`);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
}

const selectAll = () => page.getByTestId("asset-select-all");
const summary = () => page.getByTestId("asset-filter-summary");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-asset-filter-"));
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
  fs.mkdirSync(screenshotDir, { recursive: true });
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("select-all scope is explicit: only the filtered result is selected", async () => {
  await gotoAssets();
  // 默认无筛选：全选=全部 3 个，摘要说明作用范围。
  await expect(summary()).toContainText("全部状态");
  await expect(summary()).toContainText("3 / 3 个素材");
  await selectAll().click();
  await expect(summary()).toContainText("已选中 3");
  await expect(selectAll()).toHaveText(/清除全选（3）/);
  await page.screenshot({ path: path.join(screenshotDir, "01-all-selected-1440x900.png"), animations: "disabled" });
  await selectAll().click();
  await expect(summary()).toContainText("3 / 3 个素材");
  await expect(summary()).not.toContainText("已选中");

  // 状态筛选「可用」后：只显示 2 个，全选仅作用于筛选结果。
  await page.locator("select").first().selectOption("available");
  await expect(summary()).toContainText("可用");
  await expect(summary()).toContainText("2 / 3 个素材");
  await selectAll().click();
  await expect(summary()).toContainText("已选中 2");
  // 全选按钮说明只覆盖筛选结果。
  await expect(selectAll()).toHaveText(/清除全选（2）/);
  await page.screenshot({ path: path.join(screenshotDir, "02-filtered-selected-1440x900.png"), animations: "disabled" });
  // 批量浮条明确作用范围。
  await expect(page.getByText("已选择 2 个素材 · 操作仅作用于选中素材")).toBeVisible();
});

test("clear-filters button restores default state in one click", async () => {
  await gotoAssets();
  await page.locator("select").first().selectOption("available");
  await page.getByPlaceholder("搜索文件名").fill("alpha");
  await expect(summary()).toContainText("搜索「alpha」");
  await expect(summary()).toContainText("1 / 3 个素材");
  await page.screenshot({ path: path.join(screenshotDir, "03-combined-filter-1440x900.png"), animations: "disabled" });

  await page.getByTestId("asset-clear-filters").click();
  await expect(summary()).toContainText("全部状态");
  await expect(summary()).toContainText("3 / 3 个素材");
  await expect(summary()).not.toContainText("搜索「");
  await expect(page.getByTestId("asset-clear-filters")).toHaveCount(0);
});

test("search and status filter combine with AND logic", async () => {
  await gotoAssets();
  await page.getByPlaceholder("搜索文件名").fill("alpha");
  await expect(summary()).toContainText("1 / 3 个素材");
  // 组合「可用」状态：alpha 可用 → 仍 1 条；组合「文件缺失」：与 alpha 相交为空 → 0 条。
  await page.locator("select").first().selectOption("missing");
  await expect(summary()).toContainText("0 / 3 个素材");
  await expect(selectAll()).toBeDisabled();
  await page.screenshot({ path: path.join(screenshotDir, "04-empty-intersection-1440x900.png"), animations: "disabled" });
  await page.getByTestId("asset-clear-filters").click();
});

test("assets toolbar stays usable at 640x800", async () => {
  await gotoAssets();
  await page.locator("select").first().selectOption("available");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await expect(summary()).toContainText("2 / 3 个素材");
  await page.screenshot({ path: path.join(screenshotDir, "05-toolbar-640x800.png"), animations: "disabled" });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});
