import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

const PROJECT_ID = "8a5c0000-1111-4111-8111-111111111111";
const ASSET_ID = "8a5c0000-5555-4555-8555-555555555551";
const CANDIDATE_VERIFIED = "8a5c0000-4444-4444-8444-444444444441";
const CANDIDATE_INFERRED = "8a5c0000-4444-4444-8444-444444444442";
const PASS_BATCH = "8a5c0000-2222-4222-8222-222222222221";
const FAIL_BATCH = "8a5c0000-2222-4222-8222-222222222222";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

/**
 * SPEC-05 质量闭环的界面验收：批次卡片要同时给出"按现在数据重算的门槛结论"
 * 和"策划当时是否达标"，两者不一致时必须明说，不能只显示一个绿灯。
 */
function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    const mediaPath = path.join(projectRoot, "p2.mp4");
    fs.writeFileSync(mediaPath, "placeholder media for quality card test");
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(PROJECT_ID, "P2 质量项目", projectRoot);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 60000, 640, 360, 25, 1, 'available')"
    ).run(ASSET_ID, PROJECT_ID, mediaPath);
    db.prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status) VALUES (?, ?, ?, 1000, 4000, '开场钩子', '[]', '[]', 'high', 'ai', 'approved', 'verified')"
    ).run(CANDIDATE_VERIFIED, ASSET_ID, PROJECT_ID);
    db.prepare(
      "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags, confidence, source, review_status, evidence_status) VALUES (?, ?, ?, 5000, 20000, '模型推断的开场', '[]', '[]', 'low', 'ai', 'approved', 'inferred')"
    ).run(CANDIDATE_INFERRED, ASSET_ID, PROJECT_ID);

    const insertBatch = db.prepare(
      `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, status, quality_report)
       VALUES (?, ?, ?, 1, 1, 1, 3, 40, 'medium', 0.65, ?, ?)`
    );
    insertBatch.run(PASS_BATCH, PROJECT_ID, "质量通过批次", "ready_to_render", "{}");
    // 策划当时判过，但批次里后来混进了推断证据的片段：界面要提示"当时达标、现在不达标"。
    insertBatch.run(
      FAIL_BATCH,
      PROJECT_ID,
      "质量回退批次",
      "quality_below_threshold",
      JSON.stringify({ threshold: "medium", passed: true, averages: { hookEvidence: 1, endingSuspense: 0, maxSimilarity: 0, densityPerMinute: 1 } })
    );

    const insertVariant = db.prepare(
      "INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'story-aware', ?, 'ready', 'valid')"
    );
    const insertSegment = db.prepare(
      "INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, 0, 'hook', ?, ?)"
    );
    insertVariant.run("8a5c0000-3333-4333-8333-333333333331", PASS_BATCH, "通过方案");
    insertSegment.run("8a5c0000-7777-4777-8777-777777777771", "8a5c0000-3333-4333-8333-333333333331", CANDIDATE_VERIFIED, ASSET_ID, 1000, 30000);
    insertVariant.run("8a5c0000-3333-4333-8333-333333333332", FAIL_BATCH, "回退方案");
    insertSegment.run("8a5c0000-7777-4777-8777-777777777772", "8a5c0000-3333-4333-8333-333333333332", CANDIDATE_INFERRED, ASSET_ID, 5000, 30000);
  } finally {
    db.close();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p2-quality-"));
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

test("batch card reports the quality gate verdict with live numbers", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/batches`);
  await expect(page.getByRole("heading", { name: "批量生产" })).toBeVisible();

  const passCard = page.getByTestId(`batch-card-${PASS_BATCH}`);
  await passCard.getByRole("button", { name: "查看方案" }).click();
  await expect(passCard.getByTestId(`batch-quality-${PASS_BATCH}`)).toBeVisible();
  await expect(passCard.getByTestId(`batch-quality-badge-${PASS_BATCH}`)).toHaveText("已达标");
  await expect(passCard.getByTestId(`batch-quality-${PASS_BATCH}`)).toContainText("开场证据 100%");
  // 项目没有悬念剧情线，这条维度必须被标成"未评估"而不是悄悄判红。
  await expect(passCard.getByTestId(`batch-quality-${PASS_BATCH}`)).toContainText("未评估：项目还没有已确认的悬念剧情线");
});

test("regressed batch explains why it no longer meets the bar", async () => {
  const failCard = page.getByTestId(`batch-card-${FAIL_BATCH}`);
  await failCard.getByRole("button", { name: "查看方案" }).click();
  await expect(failCard.getByTestId(`batch-quality-badge-${FAIL_BATCH}`)).toHaveText("未达标");
  const card = failCard.getByTestId(`batch-quality-${FAIL_BATCH}`);
  await expect(card).toContainText("开场证据覆盖率 0% 低于要求的 100%");
  await expect(card).toContainText("策划当时达标，按现在的数据未达标");
});
