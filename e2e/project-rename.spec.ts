import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("project-rename", path.join(root, "docs", "b01-screenshots"));
const PROJECT_ID = "cccccccc-3333-4333-8333-333333333333";
const INITIAL_NAME = "重命名验收项目";
const RENAMED_NAME = "深夜食堂剪辑计划";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

async function launch(): Promise<void> {
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
}

async function setContentSize(width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(size.width, size.height);
  }, { width, height });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", path.join(screenshotDir, name));
}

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
    ).run(PROJECT_ID, INITIAL_NAME, projectRoot);
  } finally {
    db.close();
  }
}

async function openRenameDialog(expectedName: string): Promise<void> {
  await page.getByTestId("project-rename").click();
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("project-rename-input")).toHaveValue(expectedName);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-project-rename-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project-root");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot);
  dbPath = path.join(userData, "data", "muxi.db");
  seedDatabase();
  await launch();
  await setContentSize(1440, 900);
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByTestId("project-card")).toHaveCount(1);
  await expect(page.getByTestId("project-card").getByText(INITIAL_NAME)).toBeVisible();
  await shot("01-projects-list-1440x900.png");
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("cancel rename keeps the project name unchanged without side effects", async () => {
  await openRenameDialog(INITIAL_NAME);
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  const input = dialog.getByTestId("project-rename-input");
  await shot("02-rename-dialog-1440x900.png");

  // 修改输入后按 Escape 取消：不产生任何副作用。
  await input.fill("不该被保存的名字");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId("project-card").getByText(INITIAL_NAME)).toBeVisible();
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(INITIAL_NAME);

  // 再次打开并点击取消按钮：输入复位为当前名称，取消同样无副作用。
  await openRenameDialog(INITIAL_NAME);
  await dialog.getByTestId("project-rename-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(INITIAL_NAME);
});

test("renames a project via the rename IPC and keeps the new name after reload", async () => {
  await openRenameDialog(INITIAL_NAME);
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  const input = dialog.getByTestId("project-rename-input");
  await input.fill(RENAMED_NAME);
  await input.press("Enter");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText(`项目已重命名为「${RENAMED_NAME}」`)).toBeVisible();
  await expect(page.getByTestId("project-card").getByText(RENAMED_NAME)).toBeVisible();
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(RENAMED_NAME);
  await shot("03-rename-success-1440x900.png");

  // 重新加载后名称保持（由既有 SQLite 持久化保证）。
  await page.reload();
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByTestId("project-card").getByText(RENAMED_NAME)).toBeVisible();
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(RENAMED_NAME);
});

test("rejects an empty project name with a real error and keeps the dialog open", async () => {
  await openRenameDialog(RENAMED_NAME);
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  const input = dialog.getByTestId("project-rename-input");
  await input.fill("   ");
  // 受控输入只在 React 提交后才呈现新值：等待该提交，避免 fill 与 Enter 之间的竞态。
  await expect(input).toHaveValue("   ");
  await input.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("项目名称不能为空")).toBeVisible();
  // 关闭后名称不变。
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(RENAMED_NAME);
});

test("shows the real IPC error and keeps user input when rename fails", async () => {
  // 测试注入：临时替换主进程 rename handler 返回失败（任务书允许的失败态注入方式）。
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:projects:rename");
    ipcMain.handle("muxi:projects:rename", () => ({ ok: false, error: "测试注入：重命名失败（IPC 返回错误）" }));
  });

  await openRenameDialog(RENAMED_NAME);
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  const input = dialog.getByTestId("project-rename-input");
  const failedName = "IPC失败也不应保存的名字";
  await input.fill(failedName);
  await dialog.getByTestId("project-rename-submit").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("测试注入：重命名失败（IPC 返回错误）")).toBeVisible();
  // 失败后用户输入被保留，不会被清空。
  await expect(dialog.getByTestId("project-rename-input")).toHaveValue(failedName);
  expect(queryDb<{ name: string }>("SELECT name FROM projects WHERE id = ?", PROJECT_ID)[0].name).toBe(RENAMED_NAME);
  await shot("04-rename-error-1440x900.png");

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

test("keeps the rename dialog usable at 640x800 without blocking the list", async () => {
  await setContentSize(640, 800);
  await openRenameDialog(RENAMED_NAME);
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  await expect(dialog).toBeVisible();
  await shot("05-rename-dialog-640x800.png");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  // 恢复标准尺寸，避免影响同文件的后续断言（无）与截图归档一致性。
  await setContentSize(1440, 900);
});
