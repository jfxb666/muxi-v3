// 批次 D 视觉验收：剪辑片段（职责说明/素材总时长）、渲染任务（产物/失败详情跳转）、
// 任务中心（URL 定位 / 取消确认 / 设计系统）、组合编排（结构回归）。
// 种子遵循仓库既有 p0b-visual.spec 模式；UI 渲染的均为 IPC 真实数据。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-batchD-2026-11-21");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-d-"));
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

// 第一次启动：样例项目（真实 FFmpeg 素材 + 扫描）。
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

// 种子：两条候选 + 一条已完成渲染 + 一条失败渲染（错误文本与 e2e 契约格式一致）。
const dbPath = path.join(userData, "data", "muxi.db");
const db = new DatabaseSync(dbPath);
const assetId = db.prepare("SELECT id FROM assets WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId)?.id;
if (!assetId) throw new Error("未找到样例素材");
const clipIds = db.prepare("SELECT id FROM clips WHERE project_id = ? ORDER BY created_at LIMIT 2").all(projectId).map((row) => row.id);
if (clipIds.length < 2) throw new Error("样例片段不足");
const now = "2026-11-21 10:00:00";
const insertCandidate = db.prepare(
  `INSERT INTO candidates (
     id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
     confidence, source, review_status, evidence_status, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
insertCandidate.run("d1111111-1111-4111-8111-111111111111", assetId, projectId, 1000, 4000,
  "手工标记的开场冲突片段，等待人工核对时间码。", "[]", "[]", "medium", "manual", "pending", "manual", now, now);
insertCandidate.run("d1111111-2222-4222-8222-222222222222", assetId, projectId, 5000, 8500,
  "模型推测的情绪转折点，但没有引用有效场景证据。", "[]", JSON.stringify(["模型推断 · 未引用场景证据"]),
  "low", "ai", "pending", "inferred", now, now);
const insertJob = db.prepare(
  `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent, error_code, error_message, created_at, updated_at)
   VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?)`
);
insertJob.run("d2222222-1111-4111-8111-111111111111", clipIds[0], projectId,
  path.join(userData, "seed-render", "sample-render.mp4"), "completed", "completed", 100, null, null, now, now);
insertJob.run("d2222222-2222-4222-8222-222222222222", clipIds[1], projectId,
  path.join(userData, "seed-render", "failed-render.mp4"), "failed", "qa_failed", 60,
  "QA_FAILED", "黑帧阻断：检测到连续黑帧，请检查片段内容", now, now);
db.close();
console.log("seeded candidates + render jobs for project", projectId);

// 第二次启动：批次 D 页面验收。
const second = await launchApp();
page = second.window;

// 剪辑片段页 × 5 尺寸（含新建片段编辑器 + 素材总时长提示）。
await page.evaluate((id) => { window.location.hash = `#/project/${id}/clips`; }, projectId);
await page.waitForTimeout(600);
await page.getByRole("button", { name: "新建片段" }).click();
await page.waitForTimeout(300);
for (const [width, height] of sizes) {
  await setContentSize(second.instance, page, width, height);
  await page.waitForTimeout(400);
  await shot(page, `clips-${width}x${height}.png`);
}
await page.getByRole("button", { name: "取消" }).click();

// 渲染任务页：失败卡片 + 「查看任务详情」跳转任务中心并定位。
await setContentSize(second.instance, page, 1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/renders`; }, projectId);
await page.waitForTimeout(800);
await shot(page, "renders-1440x900.png");
await page.getByRole("button", { name: "查看任务详情" }).click();
await page.waitForTimeout(900);
await shot(page, "tasks-located-from-renders-1440x900.png");
const url = page.url();
console.log("task center url:", url);

// 任务中心页（设计系统 + 详情面板）。
await page.evaluate((id) => { window.location.hash = `#/project/${id}/tasks`; }, projectId);
await page.waitForTimeout(800);
await shot(page, "tasks-1440x900.png");
await setContentSize(second.instance, page, 640, 800);
await page.waitForTimeout(400);
await shot(page, "tasks-640x800.png");

// 组合编排页结构回归。
await setContentSize(second.instance, page, 1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/composition`; }, projectId);
await page.waitForTimeout(800);
await shot(page, "composition-1440x900.png");

await second.instance.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("batch D acceptance screenshots done:", outDir);
