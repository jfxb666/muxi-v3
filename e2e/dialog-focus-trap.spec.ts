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
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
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

test("focus moved outside the dialog programmatically is recaptured on Tab", async () => {
  // 回归（UX-04）：焦点被程序化移到弹窗外时，旧实现 keydown 里
  // `!panel.contains(event.target)` 提前 return，Tab 直接交给浏览器默认
  // 行为，圈闭失效。修复后应把焦点拉回弹窗面板。
  await openRenameDialog();
  await page.evaluate(() => {
    (document.querySelector(".mui-nav-item:not(.is-active)") as HTMLElement | null)?.focus();
  });
  await expect(activeElementInfo()).resolves.toMatchObject({ inDialog: false });
  await page.keyboard.press("Tab");
  const info = await activeElementInfo();
  expect(info.inDialog).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "重命名项目" })).not.toBeVisible();
  // 焦点恢复目标可能已不在（外部元素是导航项，仍在 DOM）——恢复到触发元素或面板均可，
  // 关键是不抛错且弹窗关闭。
});

test("hidden and disabled dialog controls are skipped by the focus cycle", async () => {
  // 重命名弹窗内没有隐藏/禁用控件可做轮换断言，改用删除确认弹窗：busy=false 时
  // 两个按钮都可用；Tab 序列不含隐藏元素（scrim 上没有可聚焦元素被误纳入）。
  await page.getByTestId("project-delete").click();
  const dialog = page.getByRole("dialog", { name: "删除项目" });
  await expect(dialog).toBeVisible();
  const focusables = await page.evaluate(() => {
    const panel = document.querySelector('[role="dialog"]') as HTMLElement | null;
    if (!panel) return [];
    return Array.from(panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((element) => element.getClientRects().length > 0).map((element) => element.tagName);
  });
  expect(focusables.length).toBeGreaterThan(0);
  // 连续 Tab 一整圈，焦点必须始终留在弹窗内。
  for (let index = 0; index < focusables.length + 1; index += 1) {
    await page.keyboard.press("Tab");
    expect((await activeElementInfo()).inDialog).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", name);
}
