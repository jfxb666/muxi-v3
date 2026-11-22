import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("dialog-focus-trap", path.join(root, "docs", "c02-screenshots"));

const PROJECT_ID = "88999999-1111-4111-8111-111111111111";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";

async function activeElementInfo(): Promise<{ testid: string | null; label: string | null; inDialog: boolean }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector('[role="dialog"]');
    return {
      testid: el?.getAttribute("data-testid") ?? null,
      label: el?.getAttribute("aria-label") ?? el?.textContent?.slice(0, 20) ?? null,
      inDialog: !!el && !!dialog && dialog.contains(el),
    };
  });
}

async function openRenameDialog(): Promise<void> {
  await page.getByTestId("project-rename").click();
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("project-rename-input")).toBeFocused();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-c02-focus-"));
  userData = path.join(tempRoot, "userData");
  const projectRoot = path.join(tempRoot, "root");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot);
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(path.join(userData, "data", "muxi.db"));
  try {
    runMigrations(db);
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "焦点圈闭验收项目", projectRoot);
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
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByTestId("project-card")).toHaveCount(1);
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("Tab cycles forward through dialog elements without leaving the dialog", async () => {
  await openRenameDialog();
  // DOM 顺序：关闭按钮 → 输入框 → 取消 → 保存；从输入框出发 Tab 两次到「保存」，
  // 再 Tab 一次循环回第一个可聚焦元素（关闭按钮），焦点始终在弹窗内。
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("project-rename-cancel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("project-rename-submit")).toBeFocused();
  await page.keyboard.press("Tab");
  const info = await activeElementInfo();
  expect(info.inDialog).toBe(true);
  expect(info.label).toBe("关闭对话框");
  await page.keyboard.press("Tab");
  // 循环回到第一个可聚焦元素（关闭按钮）。
  const wrapped = await activeElementInfo();
  expect(wrapped.inDialog).toBe(true);
  await shot("01-tab-cycle-1440x900.png");
});

test("Shift+Tab cycles backward inside the dialog", async () => {
  // 前一测试结束时焦点在输入框；Shift+Tab 反向：输入框 → 关闭按钮（第一个）→
  // 再 Shift+Tab 触发圈闭循环到最后（保存按钮）→ 取消 → 回到输入框。
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "关闭对话框" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("project-rename-submit")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("project-rename-cancel")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("project-rename-input")).toBeFocused();
});

test("Escape closes the dialog and restores focus to the opener", async () => {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "重命名项目" })).not.toBeVisible();
  await expect(page.getByTestId("project-rename")).toBeFocused();
});

test("ESC no longer closes after the dialog is gone (no residual listener)", async () => {
  // 关闭后再按 ESC：不应产生任何重开或报错；再次打开验证监听仍工作（StrictMode 双挂载安全）。
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "重命名项目" })).toHaveCount(0);
  await openRenameDialog();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "重命名项目" })).not.toBeVisible();
  await expect(page.getByTestId("project-rename")).toBeFocused();
});

test("confirm dialog keeps default focus on cancel inside the trap", async () => {
  // 打开删除确认（重命名弹窗关闭后主页面可用）：默认焦点落在取消按钮，Tab 循环同样不出弹窗。
  await page.getByTestId("project-delete").click();
  const dialog = page.getByRole("dialog", { name: "删除项目" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
  await page.keyboard.press("Tab");
  const info = await activeElementInfo();
  expect(info.inDialog).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId("project-delete")).toBeFocused();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "02-confirm-focus-1440x900.png"), animations: "disabled" });
});

test("rename dialog stays usable at 640x800 with focus trap", async () => {
  await openRenameDialog();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await page.keyboard.press("Tab");
  const info = await activeElementInfo();
  expect(info.inDialog).toBe(true);
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "03-focus-640x800.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", name);
}
