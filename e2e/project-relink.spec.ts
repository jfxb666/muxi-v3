import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("project-relink", path.join(root, "docs", "p0b-screenshots"));
const PROJECT_ID = "aaaaaaaa-1111-4111-8111-111111111111";
const ASSET_ID = "bbbbbbbb-2222-4222-8222-222222222222";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let oldRoot = "";
let newRoot = "";
let notDirectory = "";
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

async function stubDirectory(target: string): Promise<void> {
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
  }, target);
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
    ).run(PROJECT_ID, "目录修复项目", oldRoot);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES (?, ?, ?, 'missing')"
    ).run(ASSET_ID, PROJECT_ID, path.join(oldRoot, "lost.mp4"));
  } finally {
    db.close();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-project-relink-"));
  userData = path.join(tempRoot, "userData");
  oldRoot = path.join(tempRoot, "old-root");
  newRoot = path.join(tempRoot, "new-root");
  notDirectory = path.join(tempRoot, "not-a-directory.txt");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(newRoot);
  fs.writeFileSync(notDirectory, "not a directory");
  dbPath = path.join(userData, "data", "muxi.db");
  seedDatabase();
  await launch();
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByText("目录已失效")).toBeVisible();
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("relinks a missing project root without deleting historical assets", async () => {
  await stubDirectory(notDirectory);
  await page.getByTestId("project-relink-root").click();
  await expect(page.getByText(/所选路径不是目录/)).toBeVisible();
  const afterReject = queryDb<{ root_path: string }>(
    "SELECT root_path FROM projects WHERE id = ?", PROJECT_ID
  )[0];
  expect(afterReject.root_path).toBe(oldRoot);
  expect(queryDb<{ count: number }>(
    "SELECT COUNT(*) AS count FROM assets WHERE project_id = ?", PROJECT_ID
  )[0].count).toBe(1);

  await stubDirectory(newRoot);
  await page.getByTestId("project-relink-root").click();
  await expect(page.getByText(/工作目录已更新/)).toBeVisible();
  await expect(page.getByText("目录为空", { exact: true })).toBeVisible();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "01-projects-root-repair.png"), animations: "disabled" });

  const project = queryDb<{ root_path: string }>(
    "SELECT root_path FROM projects WHERE id = ?", PROJECT_ID
  )[0];
  expect(project.root_path).toBe(path.resolve(newRoot));
  const assets = queryDb<{ source_path: string; availability_status: string }>(
    "SELECT source_path, availability_status FROM assets WHERE project_id = ?", PROJECT_ID
  );
  expect(assets).toHaveLength(1);
  expect(assets[0].source_path).toBe(path.join(oldRoot, "lost.mp4"));
  expect(assets[0].availability_status).toBe("missing");

  await page.getByTestId("project-rescan").click();
  await expect(page.getByText(/已启动重新扫描/)).toBeVisible();
  await expect.poll(() => queryDb<{ status: string }>(
    "SELECT status FROM project_scan_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
    PROJECT_ID
  )[0]?.status, { timeout: 60_000 }).toMatch(/completed/);

  const afterScan = queryDb<{ source_path: string; availability_status: string }>(
    "SELECT source_path, availability_status FROM assets WHERE project_id = ?", PROJECT_ID
  );
  expect(afterScan).toHaveLength(1);
  expect(afterScan[0].source_path).toBe(path.join(oldRoot, "lost.mp4"));
});
