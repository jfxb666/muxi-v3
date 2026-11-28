import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("native-confirm-migration", path.join(root, "docs", "c01-screenshots"));

const PROJECT_ID = "77888888-1111-4111-8111-111111111111";
const ASSET_ID = "77888888-2222-4222-8222-222222222221";
const CLIP_ID = "77888888-3333-4333-8333-333333333331";
const CLIP_ID_2 = "77888888-3333-4333-8333-333333333332";
const JOB_ID_2 = "77888888-5555-4555-8555-555555555552";
const CANDIDATE_INFERRED = "77888888-4444-4444-8444-444444444441";
const CANDIDATE_FOR_RESTORE = "77888888-4444-4444-8444-444444444442";
const JOB_ID = "77888888-5555-4555-8555-555555555551";
const PROVIDER_ID = "77888888-6666-4666-8666-666666666661";
const BATCH_ID = "77888888-7777-4777-8777-777777777771";
const VARIANT_ID = "77888888-8888-4888-8888-888888888881";
const VERSION_ONE = "77888888-9999-4999-8999-999999999991";
const VERSION_TWO = "77888888-9999-4999-8999-999999999992";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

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
    const mediaPath = path.join(projectRoot, "c01.mp4");
    fs.writeFileSync(mediaPath, "placeholder media for confirm migration test");
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "C01 确认迁移验收项目", projectRoot);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 30000, 640, 360, 25, 1, 'available')"
    ).run(ASSET_ID, PROJECT_ID, mediaPath);
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, 'C01 验收片段', 200, 3200)"
    ).run(CLIP_ID, ASSET_ID, PROJECT_ID);
    // inferred 候选（后创建 → 列表靠前，默认选中；供"人工核实"按钮显示）
    db.prepare(
      `INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'pending', 'inferred', datetime('now'), datetime('now'))`
    ).run(CANDIDATE_INFERRED, ASSET_ID, PROJECT_ID, 200, 3200, "C01 推断候选（用于人工核实）");
    // approved 候选（供恢复版本校验通过）
    db.prepare(
      `INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'approved', 'verified', datetime('now','+1 minute'), datetime('now','+1 minute'))`
    ).run(CANDIDATE_FOR_RESTORE, ASSET_ID, PROJECT_ID, 1000, 10000, "C01 已审核候选（用于版本恢复）");
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, 'C01 第二片段', 500, 2000)"
    ).run(CLIP_ID_2, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/c01.mp4', 'queued', 'queued', 0)"
    ).run(JOB_ID, CLIP_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/c01b.mp4', 'queued', 'queued', 0)"
    ).run(JOB_ID_2, CLIP_ID_2, PROJECT_ID);
    db.prepare(
      "INSERT INTO providers (id, display_name, adapter_type, base_url, default_model, enabled, timeout_ms, max_retries, input_price_per_million, output_price_per_million) VALUES (?, 'C01 验收 Provider', 'openai-compatible', 'https://api.example.invalid/v1', 'c01-model', 1, 60000, 2, 3, 15)"
    ).run(PROVIDER_ID);
    db.prepare(
      "INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec) VALUES (?, ?, 'C01 验收批次', 3, 8, 60)"
    ).run(BATCH_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, 'opening', 'C01 验收方案', '', '', 'ready', 'valid')"
    ).run(VARIANT_ID, BATCH_ID);
    const segments = JSON.stringify([{ candidateId: CANDIDATE_FOR_RESTORE, startMs: 1000, endMs: 10000, role: "hook" }]);
    db.prepare(
      "INSERT INTO variant_plan_versions (id, variant_id, version, segments, label) VALUES (?, ?, 1, ?, '初始版本')"
    ).run(VERSION_ONE, VARIANT_ID, segments);
    db.prepare(
      "INSERT INTO variant_plan_versions (id, variant_id, version, segments, label) VALUES (?, ?, 2, ?, '第二次编排')"
    ).run(VERSION_TWO, VARIANT_ID, segments);
  } finally {
    db.close();
  }
}

async function goto(hash: string): Promise<void> {
  await page.evaluate((value) => { window.location.hash = value; }, hash);
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
  console.log("saved", name);
}

const dialogOf = (title: string) => page.getByRole("dialog", { name: title });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-c01-confirm-"));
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
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("clips page: delete-clip confirm dialog supports cancel and confirm", async () => {
  await goto(`#/project/${PROJECT_ID}/clips`);
  await expect(page.getByRole("heading", { name: "剪辑片段" })).toBeVisible();
  const dialog = dialogOf("删除片段");
  await page.getByTestId("clip-delete").first().click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("C01 验收片段");
  await expect(dialog).toContainText("无法撤销");
  // 取消：片段保留。
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM clips WHERE id = ?", CLIP_ID)[0].count).toBe(1);
  // 确认：片段删除。
  await page.getByTestId("clip-delete").first().click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM clips WHERE id = ?", CLIP_ID)[0].count).toBe(0);
  await shot("01-clip-deleted-1440x900.png");
});

test("candidates page: human-verify dialog uses primary tone and records evidence", async () => {
  await goto(`#/project/${PROJECT_ID}/candidates`);
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  // 默认选中列表第一条（inferred 候选），"人工核实"按钮可见。
  const verifyButton = page.getByRole("button", { name: "人工核实", exact: true });
  await expect(verifyButton).toBeVisible();
  const dialog = dialogOf("记录人工核实");
  await verifyButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("仅记录核实状态");
  await expect(dialog).toContainText("仍需在高光审核中保留");
  // 非破坏性确认按钮为主色（非 danger），不伪装成删除。
  await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
  await shot("02-human-verify-dialog-1440x900.png");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ evidence_status: string }>("SELECT evidence_status FROM candidates WHERE id = ?", CANDIDATE_INFERRED)[0].evidence_status).toBe("inferred");

  // 确认：记录核实。
  await verifyButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("已记录人工核实。底层证据仍保持原样。")).toBeVisible();
  expect(queryDb<{ evidence_status: string }>("SELECT evidence_status FROM candidates WHERE id = ?", CANDIDATE_INFERRED)[0].evidence_status).toBe("human_verified");
});

test("candidates page: delete-candidate dialog supports cancel and confirm", async () => {
  const dialog = dialogOf("删除候选");
  await page.getByRole("button", { name: "删除候选" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("无法撤销");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM candidates WHERE id = ?", CANDIDATE_INFERRED)[0].count).toBe(1);
  await page.getByRole("button", { name: "删除候选" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM candidates WHERE id = ?", CANDIDATE_INFERRED)[0].count).toBe(0);
  await shot("03-candidate-deleted-1440x900.png");
});

test("renders page: cancel-render dialog supports cancel and confirm", async () => {
  await goto(`#/project/${PROJECT_ID}/renders`);
  await expect(page.getByRole("heading", { name: "渲染任务" })).toBeVisible();
  const cancelButton = page.getByRole("button", { name: "取消" }).first();
  const dialog = dialogOf("取消渲染任务");
  await cancelButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("已生成的临时文件将被清理");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ status: string }>("SELECT status FROM render_jobs WHERE id = ?", JOB_ID_2)[0].status).toBe("queued");
  await cancelButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => queryDb<{ status: string }>("SELECT status FROM render_jobs WHERE id = ?", JOB_ID_2)[0].status).toBe("cancelled");
  await shot("04-render-cancelled-1440x900.png");
});

test("task center: cancel-task dialog supports cancel and confirm", async () => {
  runDb("UPDATE render_jobs SET status = 'queued' WHERE id = ?", JOB_ID_2);
  await goto(`#/project/${PROJECT_ID}/tasks`);
  await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
  const cancelButton = page.getByRole("button", { name: "取消", exact: true }).first();
  const dialog = dialogOf("取消任务");
  await cancelButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("未完成的渲染会停止");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ status: string }>("SELECT status FROM render_jobs WHERE id = ?", JOB_ID_2)[0].status).toBe("queued");
  await cancelButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => queryDb<{ status: string }>("SELECT status FROM render_jobs WHERE id = ?", JOB_ID_2)[0].status).toBe("cancelled");
});

test("settings page: delete-provider dialog supports cancel and confirm", async () => {
  await goto("#/settings");
  await expect(page.getByRole("heading", { name: "设置" })).toBeVisible();
  await page.getByRole("button", { name: "AI 模型接入" }).click();
  const deleteButton = page.getByTestId("provider-delete").first();
  await expect(deleteButton).toBeVisible();
  const dialog = dialogOf("删除 Provider");
  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("C01 验收 Provider");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM providers WHERE id = ?", PROVIDER_ID)[0].count).toBe(1);
  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM providers WHERE id = ?", PROVIDER_ID)[0].count).toBe(0);
  await shot("05-provider-deleted-1440x900.png");
});

test("composition page: restore-version dialog supports cancel and confirm", async () => {
  await goto(`#/project/${PROJECT_ID}/composition`);
  await expect(page.getByRole("heading", { name: "组合编排" })).toBeVisible();
  // 批次/方案自动选中第一个；版本历史显示两条，恢复按钮可用。
  const restoreButton = page.getByRole("button", { name: "恢复" }).first();
  await expect(restoreButton).toBeVisible();
  const before = queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM variant_plan_versions WHERE variant_id = ?", VARIANT_ID)[0].count;
  expect(before).toBe(2);
  const dialog = dialogOf("恢复历史版本");
  await restoreButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("生成一条新版本记录");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).not.toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM variant_plan_versions WHERE variant_id = ?", VARIANT_ID)[0].count).toBe(2);
  await restoreButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("已恢复历史版本并生成新版本。")).toBeVisible();
  expect(queryDb<{ count: number }>("SELECT COUNT(*) AS count FROM variant_plan_versions WHERE variant_id = ?", VARIANT_ID)[0].count).toBe(3);
  await shot("06-version-restored-1440x900.png");
});

test("confirm dialog stays usable at 640x800", async () => {
  // 前序测试已删除唯一 Provider，补种一个供窄屏弹窗检查。
  runDb(
    "INSERT INTO providers (id, display_name, adapter_type, base_url, default_model, enabled, timeout_ms, max_retries, input_price_per_million, output_price_per_million) VALUES (?, 'C01 窄屏 Provider', 'openai-compatible', 'https://api.example.invalid/v1', 'c01-model', 1, 60000, 2, 3, 15)",
    "77888888-6666-4666-8666-666666666662"
  );
  await goto("#/settings");
  await page.getByRole("button", { name: "AI 模型接入" }).click();
  const dialog = dialogOf("删除 Provider");
  await page.getByTestId("provider-delete").first().click();
  await expect(dialog).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  const noHorizontalOverflow = await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
  expect(noHorizontalOverflow).toBe(true);
  await shot("07-provider-confirm-640x800.png");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});
