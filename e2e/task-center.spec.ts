import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const CLIP_ID = "33333333-3333-4333-8333-333333333333";
const SINGLE_JOB_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_ID = "55555555-5555-4555-8555-555555555555";
const VARIANT_ID = "66666666-6666-4666-8666-666666666666";
const BATCH_CLIP_ID = "77777777-7777-4777-8777-777777777777";
const BATCH_JOB_ID = "88888888-8888-4888-8888-888888888888";
const RENDER_CLIP_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

function seedDatabase(dbPath: string, mediaPath: string, projectRoot: string): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, 'E2E 项目', ?, datetime('now'), '测试素材')"
  ).run(PROJECT_ID, projectRoot);
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
  ).run(ASSET_ID, PROJECT_ID, mediaPath);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '历史片段', 200, 1200)"
  ).run(CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '手工片段', 500, 2000)"
  ).run(RENDER_CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, 'C:/tmp/single.mp4', 'completed', 'done', 100)"
  ).run(SINGLE_JOB_ID, CLIP_ID, PROJECT_ID);

  db.prepare(
    "INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec) VALUES (?, ?, '第一批', 3, 30, 60)"
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, 'opening', '反转开场', '', '', 'ready', 'validated')"
  ).run(VARIANT_ID, BATCH_ID);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status) VALUES (?, ?, ?, '批量片段', 200, 1500, 'derived')"
  ).run(BATCH_CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent, variant_id, batch_id, error_code, error_message)
     VALUES (?, ?, ?, 'C:/tmp/batch.mp4', 'qa_failed', 'done', 100, ?, ?, 'QA_FAILED', '黑帧阻断')`
  ).run(BATCH_JOB_ID, BATCH_CLIP_ID, PROJECT_ID, VARIANT_ID, BATCH_ID);
  db.prepare(
    "INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES (?, ?, 'failed', ?)"
  ).run("99999999-9999-4999-8999-999999999999", BATCH_JOB_ID, JSON.stringify([
    { checkId: "black_frames", category: "visual", severity: "blocker", status: "failed", observedValue: "3.0s / 100%", expectedRange: "黑帧占比 < 50%", message: "黑帧占比 100%，成片可能为黑屏", recommendedAction: "检查素材时间码与渲染输入，重新渲染" },
  ]));
  db.prepare(
    "INSERT INTO approvals (id, render_job_id, decision, qa_report_id) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ?, 'rejected', '99999999-9999-4999-8999-999999999999')"
  ).run(BATCH_JOB_ID);
  db.prepare("INSERT INTO task_events (task_id, sequence, event_type, stage, message) VALUES (?, 1, 'queued', 'queued', '批量渲染任务已排队')").run(BATCH_JOB_ID);
  db.prepare("INSERT INTO task_events (task_id, sequence, event_type, stage, message) VALUES (?, 2, 'failed', 'failed', 'QA 未通过')").run(BATCH_JOB_ID);
  db.close();
}

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-e2e-"));
  const userData = path.join(tempRoot, "userData");
  const dbDir = path.join(userData, "data");
  const projectRoot = path.join(tempRoot, "project");
  const mediaDir = path.join(tempRoot, "media");
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  const mediaPath = path.join(mediaDir, "sample.mp4");
  const generated = spawnSync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=320x180:d=4:r=25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mediaPath,
  ], { windowsHide: true, encoding: "utf8" });
  if (generated.status !== 0) throw new Error(`生成测试视频失败: ${generated.stderr}`);
  fs.mkdirSync(dbDir, { recursive: true });
  seedDatabase(path.join(dbDir, "muxi.db"), mediaPath, projectRoot);

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("[renderer console]", message.text());
  });
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("task center lists single and batch tasks with QA and event detail", async () => {
  await expect(page.getByText("MUXI").first()).toBeVisible();
  if (!page.url().includes("/project/")) await page.getByTestId("project-card").filter({ hasText: "E2E 项目" }).click();
  await page.getByTestId("mode-pro").click();
  await expect(page).toHaveURL(/\/project\/[^/]+\/assets/);

  await page.getByRole("link", { name: "任务中心" }).click();
  await expect(page).toHaveURL(/\/tasks/);
  const list = page.getByTestId("task-list");
  const detail = page.getByTestId("task-detail");
  await expect(list.getByText("历史片段")).toBeVisible();
  await list.getByText("历史片段").click();
  await expect(detail.getByTestId("task-resources")).toBeVisible();
  await expect(detail.getByTestId("task-resources")).toContainText("建议并发 1");
  await expect(detail.getByTestId("task-resources")).toContainText("磁盘约");

  await list.getByText("反转开场 · 第一批").click();
  await expect(detail.getByText("反转开场 · 第一批")).toBeVisible();
  await expect(detail.getByText("black_frames")).toBeVisible();
  await expect(detail.getByText("黑帧占比 100%，成片可能为黑屏")).toBeVisible();
  await expect(detail.getByText("批量渲染任务已排队")).toBeVisible();
  await expect(detail.getByText("QA 未通过").first()).toBeVisible();
  await expect(detail.getByTestId("task-approval")).toContainText("已退回修改");
  await expect(detail.getByTestId("task-approval")).toContainText("审核人：未记录");

  await page.getByRole("button", { name: "已完成", exact: true }).click();
  await expect(list.getByText("历史片段")).toBeVisible();
  await expect(list.getByText("反转开场 · 第一批")).toHaveCount(0);

  await page.getByRole("button", { name: "失败/取消", exact: true }).click();
  await expect(list.getByText("反转开场 · 第一批")).toBeVisible();
  await expect(detail.getByText("QA_FAILED: 黑帧阻断")).toBeVisible();
});

test("renders a real clip and reports QA through the task center", async () => {
  if (!page.url().includes("/project/")) await page.getByTestId("project-card").filter({ hasText: "E2E 项目" }).click();
  await page.getByTestId("mode-pro").click();
  await page.getByRole("link", { name: "渲染任务" }).click();
  const renderButton = page.getByRole("button", { name: /手工片段/ });
  await expect(renderButton).toBeVisible();
  await renderButton.click();

  await expect(page.getByText("已完成").first()).toBeVisible({ timeout: 90_000 });

  await page.getByRole("link", { name: "任务中心" }).click();
  await page.getByRole("button", { name: "已完成", exact: true }).click();
  const list = page.getByTestId("task-list");
  await expect(list.getByText("手工片段")).toBeVisible();
  await list.getByText("手工片段").click();
  const detail = page.getByTestId("task-detail");
  await expect(detail.getByText("QA 结果", { exact: true })).toBeVisible();
  await expect(detail.getByText("通过").first()).toBeVisible();
  await expect(detail.getByText("black_frames")).toBeVisible();

  await detail.getByLabel("审核人").fill("E2E 审核员");
  await detail.getByRole("button", { name: "批准交付" }).click();
  await expect(detail.getByTestId("task-approval")).toContainText("已批准交付");
  await expect(detail.getByTestId("task-approval")).toContainText("审核人：E2E 审核员");
});
