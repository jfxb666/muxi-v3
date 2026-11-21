// 批次 E 视觉验收：批量生产（核心目标第一层 + 高级输出设置折叠）、批次报告（漏斗转化率 + 口径说明 + 响应式）、
// 素材管理（失败项快捷筛选 + 批量栏作用范围）。种子遵循仓库既有 p0b-visual.spec 模式。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-batchE-2026-11-21");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-e-"));
const sizes = [
  [1440, 900],
  [1280, 800],
  [1024, 768],
  [768, 900],
  [640, 800],
];

async function launchApp() {
  const instance = await _electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", "--force-device-scale-factor=1", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  const window = await instance.firstWindow();
  window.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await window.waitForLoadState("domcontentloaded");
  return { instance, window };
}

async function setContentSize(instance, page, width, height) {
  await instance.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(size.width, size.height);
  }, { width, height });
  await page.waitForFunction(
    (size) => window.innerWidth === size.width && window.innerHeight === size.height,
    { width, height },
  );
}

async function shot(page, name) {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, fullPage: false });
  console.log("saved", path.relative(root, file));
}

// 第一次启动：样例项目（真实素材 + 扫描入库）。
const first = await launchApp();
let page = first.window;
const nextButton = page.getByRole("button", { name: /下一步/ });
await nextButton.click();
await nextButton.click();
await page.getByRole("button", { name: /稍后配置/ }).click();
await page.getByRole("button", { name: "创建样例项目" }).click();
await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });
const projectId = await page.evaluate(async () => {
  const result = await window.muxi.projects.list();
  return result.ok && result.data?.length ? result.data[0].id : null;
});
if (!projectId) throw new Error("样例项目未创建成功");
await first.instance.close();

// 关闭应用后写种子：缺失素材 + 候选 + 批次 + 已完成渲染。
const dbPath = path.join(userData, "data", "muxi.db");
const db = new DatabaseSync(dbPath);
const now = "2026-11-21 10:00:00";
const assetId = db.prepare("SELECT id FROM assets WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId)?.id;
if (!assetId) throw new Error("未找到样例素材");
db.prepare(
  `INSERT INTO assets (
     id, project_id, source_path, content_hash, duration_ms, width, height, fps,
     video_codec, audio_codec, has_audio, file_size_bytes, availability_status,
     thumbnail_path, last_scanned_at, created_at, updated_at
   ) VALUES (?, ?, ?, NULL, 6000, 960, 540, 25, 'h264', 'aac', 1, 10240, 'missing', NULL, ?, ?, ?)`
).run("e1111111-3333-4333-8333-333333333333", projectId, "D:\\已移动\\缺失素材.mp4", now, now, now);
const insertCandidate = db.prepare(
  `INSERT INTO candidates (
     id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
     confidence, source, review_status, evidence_status, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
insertCandidate.run("e2222222-1111-4111-8111-111111111111", assetId, projectId, 1000, 4000, "已审核通过的开场片段。", "[]", "[]", "high", "manual", "approved", "manual", now, now);
insertCandidate.run("e2222222-2222-4222-8222-222222222222", assetId, projectId, 4500, 8000, "已审核通过的反转片段。", "[]", "[]", "high", "manual", "approved", "manual", now, now);
insertCandidate.run("e2222222-3333-4333-8333-333333333333", assetId, projectId, 8200, 11000, "待人工审核的结尾片段。", "[]", "[]", "medium", "ai", "pending", "inferred", now, now);
db.prepare(
  `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, strategy, status, estimated_capacity_min, estimated_capacity_max, estimated_reason, platform, aspect_ratio, created_at, updated_at)
   VALUES (?, ?, '样例批次 · 首轮', 3, 1, 8, 8, 30, 'medium', 0.65, 'auto', 'ready_to_render', 2, 2, '2 条带证据候选可用于组合', 'douyin', '9:16', ?, ?)`
).run("e3333333-1111-4111-8111-111111111111", projectId, now, now);
const clipId = db.prepare("SELECT id FROM clips WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId)?.id;
if (!clipId) throw new Error("未找到样例片段");
db.prepare(
  `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent, created_at, updated_at)
   VALUES (?, ?, ?, ?, '{}', 'completed', 'completed', 100, ?, ?)`
).run("e4444444-1111-4111-8111-111111111111", clipId, projectId, path.join(userData, "seed-render", "sample.mp4"), now, now);
db.close();
console.log("seeded missing asset + candidates + batch + render job");

// 第二次启动：批次 E 页面验收。
const second = await launchApp();
page = second.window;

// 批量生产：核心目标第一层 + 高级输出折叠。
await setContentSize(second.instance, page, 1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/batches`; }, projectId);
await page.waitForTimeout(700);
await shot(page, "batches-1440x900.png");
await page.getByRole("button", { name: "新建批次" }).click();
await page.waitForTimeout(300);
await shot(page, "batches-form-core-1440x900.png");
await page.getByRole("button", { name: /高级输出设置/ }).click();
await page.waitForTimeout(300);
await shot(page, "batches-form-advanced-expanded-1440x900.png");
await page.getByRole("button", { name: "取消" }).click();

// 批次报告：漏斗转化率 + 口径说明。
for (const [width, height] of [[1440, 900], [640, 800]]) {
  await setContentSize(second.instance, page, width, height);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/reports`; }, projectId);
  await page.waitForTimeout(700);
  await shot(page, `reports-${width}x${height}.png`);
}

// 素材管理：失败项快捷筛选。
await setContentSize(second.instance, page, 1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/assets`; }, projectId);
await page.waitForTimeout(800);
await shot(page, "assets-1440x900.png");
await page.getByRole("button", { name: /查看问题素材/ }).click();
await page.waitForTimeout(400);
await shot(page, "assets-failed-filter-1440x900.png");

// 其余尺寸：素材管理 + 批量生产回归。
for (const [width, height] of [[1280, 800], [1024, 768], [768, 900], [640, 800]]) {
  await setContentSize(second.instance, page, width, height);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/assets`; }, projectId);
  await page.waitForTimeout(500);
  await shot(page, `assets-${width}x${height}.png`);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/batches`; }, projectId);
  await page.waitForTimeout(500);
  await shot(page, `batches-${width}x${height}.png`);
}

await second.instance.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("batch E acceptance screenshots done:", outDir);
