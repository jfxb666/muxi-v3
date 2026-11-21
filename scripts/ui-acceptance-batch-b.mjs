// 批次 B 视觉验收：
// 1) 真实启动应用并创建样例项目（真实 FFmpeg 素材 + 真实扫描入库）；
// 2) 关闭应用后用 node:sqlite 按仓库既有验收模式（同 p0b-visual.spec）向样例项目插入 2 条
//    结构真实的种子候选（manual 无证据 / inferred 带风险），用于验收证据层级与阻断说明 UI；
// 3) 重启应用，验收高光审核页（证据→理由→风险层级、上一条/下一条、阻断说明）
//    与导出成片页（门禁清单 + 前往任务中心入口）。
// 不修改 schema、IPC、业务逻辑；UI 渲染的仍是 IPC 返回的真实数据。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-batchB-2026-11-21");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-b-"));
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

// 第一次启动：走完向导，创建真实样例项目（FFmpeg 生成素材并扫描入库）。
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
await page.evaluate(async (id) => {
  const result = await window.muxi.assets.list({ projectId: id });
  if (!result.ok || !(result.data || []).length) throw new Error("样例素材未入库");
}, projectId);
await first.instance.close();

// 关闭应用后写入种子候选（与 p0b-visual.spec 相同的列结构与模式）。
const dbPath = path.join(userData, "data", "muxi.db");
const db = new DatabaseSync(dbPath);
const assetId = db.prepare("SELECT id FROM assets WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId)?.id;
if (!assetId) throw new Error("未找到样例素材");
const insertCandidate = db.prepare(
  `INSERT INTO candidates (
     id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
     confidence, source, review_status, evidence_status, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const now = "2026-11-21 10:00:00";
insertCandidate.run(
  "b1111111-1111-4111-8111-111111111111", assetId, projectId, 1000, 4000,
  "手工标记的开场冲突片段，等待人工核对时间码。", "[]", "[]",
  "medium", "manual", "pending", "manual", now, now,
);
insertCandidate.run(
  "b1111111-2222-4222-8222-222222222222", assetId, projectId, 5000, 8500,
  "模型推测的情绪转折点，但没有引用有效场景证据。", "[]",
  JSON.stringify(["模型推断 · 未引用场景证据"]),
  "low", "ai", "pending", "inferred", now, now,
);
// 种子一条已完成渲染任务（关联样例项目真实 clip），用于验收导出门禁行与修复入口。
// 无 QA 报告与批准记录 → 门禁显示"缺少 QA 报告 / 待批准"并出现"前往任务中心"按钮。
const clipId = db.prepare("SELECT id FROM clips WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId)?.id;
if (!clipId) throw new Error("未找到样例片段");
db.prepare(
  `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent, created_at, updated_at)
   VALUES (?, ?, ?, ?, '{}', 'completed', 'completed', 100, ?, ?)`
).run(
  "c1111111-1111-4111-8111-111111111111", clipId, projectId,
  path.join(userData, "seed-render", "sample-render.mp4"), now, now,
);
db.close();
console.log("seeded 2 candidates + 1 completed render for project", projectId);

// 第二次启动：验收高光审核页与导出成片页。
const second = await launchApp();
page = second.window;
for (const [width, height] of sizes) {
  await setContentSize(second.instance, page, width, height);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/candidates`; }, projectId);
  await page.waitForTimeout(700);
  await shot(page, `candidates-${width}x${height}.png`);
}
await setContentSize(second.instance, page, 1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/candidates`; }, projectId);
await page.waitForTimeout(700);
await page.evaluate(() => { window.scrollBy(0, 340); });
await page.waitForTimeout(300);
await shot(page, "candidates-detail-1440x900.png");

for (const [width, height] of [[1440, 900], [640, 800]]) {
  await setContentSize(second.instance, page, width, height);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/export`; }, projectId);
  await page.waitForTimeout(700);
  await shot(page, `export-${width}x${height}.png`);
}

await second.instance.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("batch B acceptance screenshots done:", outDir);
