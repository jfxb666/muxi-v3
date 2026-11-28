import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("budget", path.join(root, "docs"));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const CANDIDATE_ID = "33333333-3333-4333-8333-333333333333";
const BATCH_ID = "44444444-4444-4444-8444-444444444444";
const VARIANT_ID = "55555555-5555-4555-8555-555555555555";
const RUN_ID = "66666666-6666-4666-8666-666666666666";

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

async function capture(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), fullPage: false });
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-budget-e2e-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot, { recursive: true });
  dbPath = path.join(userData, "data", "muxi.db");

  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '预算验收项目', ?)")
    .run(PROJECT_ID, projectRoot);
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, duration_ms, availability_status)
     VALUES (?, ?, ?, 6000, 'available')`
  ).run(ASSET_ID, PROJECT_ID, path.join(projectRoot, "clip.mp4"));
  db.prepare(
    `INSERT INTO candidates
       (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status, source)
     VALUES (?, ?, ?, 500, 5500, '预算 E2E 候选', 'manual', 'approved', 'manual')`
  ).run(CANDIDATE_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO batches
       (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec,
        quality_threshold, dedupe_threshold, strategy, status, platform, aspect_ratio, api_budget_usd)
     VALUES (?, ?, '超预算批次', 1, 1, 1, 5, 30, 'medium', 0.65, 'auto', 'ready_to_render', 'generic', 'original', 0.5)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status)
     VALUES (?, ?, 'auto', '预算测试方案', '真实预算阻断', '5 秒测试片段', 'ready', 'valid')`
  ).run(VARIANT_ID, BATCH_ID);
  db.prepare(
    `INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms)
     VALUES ('77777777-7777-4777-8777-777777777777', ?, ?, 0, 'body', 500, 5500)`
  ).run(VARIANT_ID, CANDIDATE_ID);
  db.prepare(
    `INSERT INTO analysis_runs
       (id, project_id, asset_id, model, status, input_tokens, output_tokens, estimated_cost_usd)
     VALUES (?, ?, ?, 'budget-test-model', 'completed', 1000, 500, 0.63)`
  ).run(RUN_ID, PROJECT_ID, ASSET_ID);
  db.close();

  await launch();
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("blocks over-budget production in the main process and recovers after a real budget edit", async () => {
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await page.getByTestId("project-card").first().click();
  await page.getByTestId("mode-pro").click();
  await page.getByRole("link", { name: "批量生产" }).click();
  await expect(page.getByRole("heading", { name: "批量生产" })).toBeVisible();

  const budgetCard = page.getByTestId(`batch-budget-${BATCH_ID}`);
  await expect(budgetCard).toBeVisible();
  await expect(page.getByTestId(`batch-budget-badge-${BATCH_ID}`)).toContainText("超预算");
  const reason = page.getByTestId(`batch-budget-reason-${BATCH_ID}`);
  await expect(reason).toContainText("$0.50");
  await expect(reason).toContainText("$0.6300");
  await expect(reason).toContainText("已阻止启动渲染");
  await capture("p0-budget-blocked.png");

  await page.getByRole("button", { name: "查看方案" }).click();
  await expect(page.getByText("预算测试方案")).toBeVisible();
  await expect(page.getByTestId(`variant-render-${VARIANT_ID}`)).toBeDisabled();

  const rejected = await page.evaluate(async ({ projectId, batchId, variantId }) => {
    const api = (window as unknown as {
      muxi: { batches: { startRender: (input: { projectId: string; batchId: string; variantId: string }) => Promise<{ ok: boolean; error?: string }> } };
    }).muxi;
    return api.batches.startRender({ projectId, batchId, variantId });
  }, { projectId: PROJECT_ID, batchId: BATCH_ID, variantId: VARIANT_ID });
  expect(rejected.ok).toBe(false);
  expect(rejected.error).toContain("API 预算");
  expect(rejected.error).toContain("已阻止启动渲染");
  expect(queryDb<{ c: number }>("SELECT count(*) AS c FROM render_jobs WHERE batch_id = ?", BATCH_ID)[0].c).toBe(0);

  await page.getByTestId(`batch-budget-edit-${BATCH_ID}`).click();
  await page.getByTestId(`batch-budget-input-${BATCH_ID}`).fill("1.00");
  await page.getByTestId(`batch-budget-save-${BATCH_ID}`).click();

  await expect(page.getByTestId(`batch-budget-badge-${BATCH_ID}`)).toContainText("预算内", { timeout: 15_000 });
  await expect(reason).toContainText("剩余额度 $0.3700");
  await expect(page.getByTestId(`variant-render-${VARIANT_ID}`)).toBeEnabled();
  const stored = queryDb<{ api_budget_usd: number }>("SELECT api_budget_usd FROM batches WHERE id = ?", BATCH_ID);
  expect(stored[0].api_budget_usd).toBe(1);
  await capture("p0-budget-within.png");
});
