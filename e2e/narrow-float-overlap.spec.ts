import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("narrow-float-overlap", path.join(root, "docs", "b10-screenshots"));

const PROJECT_ID = "66888888-1111-4111-8111-111111111111";
const ASSET_ID = "66888888-2222-4222-8222-222222222221";
const CANDIDATES = ["66888888-3333-4333-8333-333333333331", "66888888-3333-4333-8333-333333333332", "66888888-3333-4333-8333-333333333333"];

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";

interface Box { left: number; right: number; top: number; bottom: number }

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

async function boxOf(selector: string): Promise<Box | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }, selector);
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
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-b10-overlap-"));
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
    ).run(PROJECT_ID, "B10 悬浮层验收项目", projectRoot);
    for (const [index, id] of [
      "66888888-2222-4222-8222-222222222221",
      "66888888-2222-4222-8222-222222222222",
      "66888888-2222-4222-8222-222222222223",
    ].entries()) {
      const assetPath = path.join(projectRoot, `b10-${index + 1}.mp4`);
      fs.writeFileSync(assetPath, "placeholder media");
      db.prepare(
        "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 8000, 640, 360, 25, 1, 'available')"
      ).run(id, PROJECT_ID, assetPath);
    }
    for (const id of CANDIDATES) {
      db.prepare(
        `INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'pending', 'verified', datetime('now'), datetime('now'))`
      ).run(id, ASSET_ID, PROJECT_ID, 200, 3200, "B10 验收候选");
    }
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

test("assistant FAB is keyboard operable and the narrow drawer traps focus with ESC exit", async () => {
  await setContentSize(640, 800);
  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  const fab = page.locator(".mui-assistant-fab");
  await expect(fab).toBeVisible();
  await expect(fab).toHaveAttribute("aria-expanded", "false");
  await fab.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator("#muxi-assistant-panel");
  await expect(panel).toBeVisible();
  await expect(fab).toHaveCount(0); // 打开后 FAB 让位给抽屉。
  await shot("01-fab-drawer-640x800.png");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(fab).toBeVisible();
  await expect(fab).toHaveAttribute("aria-expanded", "false");
});

test("assets bulk bar and assistant FAB coexist without overlap at 640x800", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/assets`);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
  await page.getByTestId("asset-select-all").click();
  const bulkBar = page.getByTestId("asset-bulk-bar");
  await expect(bulkBar).toBeVisible();
  await expect(bulkBar).toContainText("已选择 3 个素材 · 操作仅作用于选中素材");
  const fabBox = await boxOf(".mui-assistant-fab");
  const bulkBox = await boxOf('[data-testid="asset-bulk-bar"]');
  expect(fabBox).not.toBeNull();
  expect(bulkBox).not.toBeNull();
  // 两个入口都可见、可点，且互不遮挡。
  expect(intersects(fabBox!, bulkBox!)).toBe(false);
  await expect(page.locator(".mui-assistant-fab")).toBeVisible();
  await shot("02-bulk-bar-and-fab-640x800.png");
  // FAB 在批量条存在时仍可点击打开抽屉。
  await page.locator(".mui-assistant-fab").click();
  await expect(page.locator("#muxi-assistant-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#muxi-assistant-panel")).toHaveCount(0);
  await setContentSize(1440, 900);
});

test("candidates busy indicator no longer covers the assistant FAB", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/candidates`);
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  // 注入慢速 review handler，使 busy 浮条保持可见以便测量。
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:candidates:review");
    ipcMain.handle("muxi:candidates:review", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return { ok: true, data: null };
    });
  });
  await setContentSize(640, 800);
  const selectAllCheckbox = page.locator('input[type="checkbox"]').first();
  await selectAllCheckbox.click();
  await page.getByRole("button", { name: /批量保留/ }).click();
  const busyBar = page.locator("div.fixed", { hasText: "正在处理批量审核…" });
  await expect(busyBar).toBeVisible();
  const fabBox = await boxOf(".mui-assistant-fab");
  const busyBox = await boxOf("div.fixed.bottom-10.left-5");
  expect(fabBox).not.toBeNull();
  expect(busyBox).not.toBeNull();
  expect(intersects(fabBox!, busyBox!)).toBe(false);
  await shot("03-busy-indicator-640x800.png");
  // busy 结束后浮条消失（真实流程完成）。
  await expect(busyBar).toHaveCount(0, { timeout: 10000 });
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:candidates:review");
  });
  await setContentSize(1440, 900);
});
