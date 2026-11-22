import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("a11y-semantics", path.join(root, "docs", "c03-screenshots"));

const PROJECT_ID = "89900000-1111-4111-8111-111111111111";
const BATCH_ID = "89900000-2222-4222-8222-222222222221";
const VARIANT_ID = "89900000-3333-4333-8333-333333333331";
const CANDIDATE_ID = "89900000-4444-4444-8444-444444444441";
const CANDIDATE_INFERRED = "89900000-4444-4444-8444-444444444442";
const ASSET_ID = "89900000-5555-4555-8555-555555555551";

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
    const mediaPath = path.join(projectRoot, "c03.mp4");
    fs.writeFileSync(mediaPath, "placeholder media for a11y test");
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "C03 语义验收项目", projectRoot);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 30000, 640, 360, 25, 1, 'available')"
    ).run(ASSET_ID, PROJECT_ID, mediaPath);
    db.prepare(
      `INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'approved', 'verified', datetime('now'), datetime('now'))`
    ).run(CANDIDATE_ID, ASSET_ID, PROJECT_ID, 1000, 10000, "C03 校验候选");
    // inferred 候选最早创建（ASC 列表第一位，默认选中），供 ErrorBanner 测试的人工核实失败注入。
    db.prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'pending', 'inferred', datetime('now','-1 minute'), datetime('now','-1 minute'))"
    ).run(CANDIDATE_INFERRED, ASSET_ID, PROJECT_ID, 200, 3200, "C03 推断候选");
    db.prepare(
      "INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec) VALUES (?, ?, 'C03 语义批次', 3, 8, 60)"
    ).run(BATCH_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, 'opening', 'C03 语义方案', '', '', 'ready', 'valid')"
    ).run(VARIANT_ID, BATCH_ID);
    const segments = JSON.stringify([{ candidateId: CANDIDATE_ID, startMs: 1000, endMs: 10000, role: "hook" }]);
    db.prepare(
      "INSERT INTO variant_plan_versions (id, variant_id, version, segments, label) VALUES (?, ?, 1, ?, '初始版本')"
    ).run("89900000-6666-4666-8666-666666666661", VARIANT_ID, segments);
    db.prepare(
      "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, 0, 'hook', 1000, 10000)"
    ).run("89900000-7777-4777-8777-777777777771", VARIANT_ID, CANDIDATE_ID);
  } finally {
    db.close();
  }
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", name);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-c03-a11y-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "root");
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
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("ErrorBanner close button has a stable accessible name", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/candidates`);
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  // 注入列表失败产生错误横幅（含帮助链接的错误态）。
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:candidates:confirmEvidence");
    ipcMain.handle("muxi:candidates:confirmEvidence", () => ({ ok: false, error: "测试注入：核实失败" }));
  });
  const verifyButton = page.getByRole("button", { name: "人工核实", exact: true });
  await expect(verifyButton).toBeVisible();
  await verifyButton.click();
  const dialog = page.getByRole("dialog", { name: "记录人工核实" });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  // 操作失败 → ErrorBanner 出现；关闭按钮可通过可访问名称定位。
  const closeButton = page.getByRole("button", { name: "关闭错误提示" });
  await expect(closeButton).toBeVisible();
  await shot("01-error-banner-close-1440x900.png");
  await closeButton.click();
  await expect(page.getByText("测试注入：核实失败")).toHaveCount(0);
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:candidates:confirmEvidence");
  });
});

test("determinate ProgressBar exposes clamped progressbar semantics", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/composition`);
  await expect(page.getByRole("heading", { name: "组合编排" })).toBeVisible();
  const bar = page.getByRole("progressbar", { name: "批次时长占用" });
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuemin", "0");
  await expect(bar).toHaveAttribute("aria-valuemax", "100");
  const now = await bar.getAttribute("aria-valuenow");
  expect(now).not.toBeNull();
  const clamped = Number(now);
  expect(Number.isFinite(clamped)).toBe(true);
  expect(clamped).toBeGreaterThanOrEqual(0);
  expect(clamped).toBeLessThanOrEqual(100);
  await shot("02-progressbar-semantics-1440x900.png");
});

test("Field binds its label to the contained input (rename dialog)", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, "#/projects");
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await page.getByTestId("project-rename").click();
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  await expect(dialog).toBeVisible();
  // Field 自动 htmlFor 关联：通过 label 文本可定位到输入框。
  const inputByLabel = dialog.getByLabel("项目名称");
  await expect(inputByLabel).toBeVisible();
  await expect(inputByLabel).toHaveValue("C03 语义验收项目");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

test("page help modal reuses shared Dialog semantics (ESC + focus restore)", async () => {
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  const helpButton = page.getByTestId("page-help-button");
  await expect(helpButton).toBeVisible();
  await helpButton.click();
  const modal = page.getByTestId("page-help-modal");
  await expect(modal).toBeVisible();
  await expect(modal).toHaveAttribute("role", "dialog");
  await expect(modal).toHaveAttribute("aria-modal", "true");
  // 焦点进入弹窗（面板或内部元素），Tab 循环不出弹窗。
  await page.keyboard.press("Tab");
  const inDialog = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector('[data-testid="page-help-modal"]');
    return !!el && !!dialog && dialog.contains(el);
  });
  expect(inDialog).toBe(true);
  await shot("03-page-help-modal-1440x900.png");
  await page.keyboard.press("Escape");
  await expect(modal).not.toBeVisible();
  await expect(helpButton).toBeFocused();
});
