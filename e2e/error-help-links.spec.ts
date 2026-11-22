import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("error-help-links", path.join(root, "docs", "b06-screenshots"));

const PROJECT_ID = "44666666-1111-4111-8111-111111111111";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-error-help-"));
  userData = path.join(tempRoot, "userData");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(path.join(userData, "data", "muxi.db"));
  try {
    runMigrations(db);
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "错误帮助验收项目", tempRoot);
  } finally {
    db.close();
  }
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

async function openHelpFromError(
  injectChannel: string,
  pageHash: string,
  heading: string,
  linkPattern: RegExp,
  articleId: string,
  shotName: string,
): Promise<void> {
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => ({ ok: false, error: "测试注入：加载失败，用于验收错误帮助入口" }));
  }, injectChannel);
  await page.evaluate((hash) => { window.location.hash = hash; }, pageHash);
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  const helpLink = page.getByTestId("error-help-link").getByRole("button");
  await expect(helpLink).toHaveText(linkPattern);
  // 错误原文保持不变（不被帮助链接改写或吞掉）。
  await expect(page.getByText("测试注入：加载失败，用于验收错误帮助入口")).toBeVisible();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, shotName), animations: "disabled" });
  await helpLink.click();
  await expect(page).toHaveURL(new RegExp(`/help/${articleId}`));
  await expect(page.getByText("返回帮助中心")).toBeVisible();
  // 还原真实 handler，避免影响后续用例。
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
  }, injectChannel);
}

test("candidates page error links to the evidence review article", async () => {
  await openHelpFromError(
    "muxi:candidates:list",
    `#/project/${PROJECT_ID}/candidates`,
    "高光审核",
    /证据类型、风险与人工核实详解/,
    "review-evidence-detail",
    "01-candidates-error-help-1440x900.png",
  );
});

test("batches page error links to the batches overview article", async () => {
  await openHelpFromError(
    "muxi:batches:list",
    `#/project/${PROJECT_ID}/batches`,
    "批量生产",
    /批量生产：批次、方案与预算/,
    "batches-overview",
    "02-batches-error-help-1440x900.png",
  );
});

test("clips page error links to the composition article", async () => {
  await openHelpFromError(
    "muxi:clips:list",
    `#/project/${PROJECT_ID}/clips`,
    "剪辑片段",
    /组合编排成片方案/,
    "composition",
    "03-clips-error-help-1440x900.png",
  );
});

test("settings backup failure links to the settings guide", async () => {
  // 备份失败（注入 IPC 错误）：backupError 独立展示并链接设置指南，不再误用 Provider 连接文章。
  await page.evaluate(() => { window.location.hash = "#/settings"; });
  await expect(page.getByRole("heading", { name: "设置" })).toBeVisible();
  await page.getByRole("button", { name: "备份与诊断" }).click();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:backup:create");
    ipcMain.handle("muxi:backup:create", () => ({ ok: false, error: "测试注入：备份写入失败" }));
  });
  await page.getByRole("button", { name: /创建备份/ }).click();
  const banner = page.getByTestId("error-help-link").getByRole("button");
  await expect(banner).toHaveText(/设置页指南/);
  await expect(page.getByText("测试注入：备份写入失败")).toBeVisible();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "04-backup-error-help-1440x900.png"), animations: "disabled" });
  await banner.click();
  await expect(page).toHaveURL(new RegExp("/help/settings-guide"));
  await expect(page.getByText("返回帮助中心")).toBeVisible();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:backup:create");
  });
});
