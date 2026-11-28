import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const CLIP_ID = "33333333-3333-4333-8333-333333333333";
const JOB_ID = "44444444-4444-4444-8444-444444444444";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

function seed(dbPath: string, projectRoot: string, mediaPath: string): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, 'E2E 备份项目', ?, datetime('now'), '测试')"
  ).run(PROJECT_ID, projectRoot);
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status, file_size_bytes) VALUES (?, ?, ?, 4000, 320, 180, 25, 1, 'available', 16)"
  ).run(ASSET_ID, PROJECT_ID, mediaPath);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '片段', 0, 2000)"
  ).run(CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, ?, 'completed', 'done', 100)"
  ).run(JOB_ID, CLIP_ID, PROJECT_ID, path.join(projectRoot, "renders", "clip.mp4"));
  db.close();
}

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-backup-e2e-"));
  const userData = path.join(tempRoot, "userData");
  const projectRoot = path.join(tempRoot, "project");
  const mediaDir = path.join(tempRoot, "media");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  const mediaPath = path.join(mediaDir, "sample.mp4");
  fs.writeFileSync(mediaPath, "fake-video-bytes");
  seed(path.join(userData, "data", "muxi.db"), projectRoot, mediaPath);

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("creates a default-location backup and restores it as a new project", async () => {
  await page.getByRole("link", { name: "设置" }).click();
  await page.getByRole("button", { name: "备份与诊断" }).click();
  await expect(page.getByRole("heading", { name: "项目备份" })).toBeVisible();
  await expect(page.locator("select").first()).not.toHaveValue("");

  await page.getByRole("button", { name: "创建备份" }).click();
  await expect(page.getByText(/备份完成/)).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "校验", exact: true }).click();
  await expect(page.getByText("校验通过")).toBeVisible({ timeout: 20_000 });

  // C-01 之后恢复走应用内确认弹窗（原 window.confirm 已移除），必须再点弹窗里的确认按钮。
  await page.getByRole("button", { name: "恢复为新项目" }).click();
  const restoreDialog = page.getByRole("dialog");
  await expect(restoreDialog).toBeVisible();
  await restoreDialog.getByRole("button", { name: "恢复为新项目", exact: true }).click();
  await expect(page.getByText(/已恢复项目/)).toBeVisible({ timeout: 30_000 });

  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByTestId("project-card")).toHaveCount(2);
  await expect(page.getByTestId("project-card").first()).toContainText("E2E 备份项目");
});
