// B-12 最终视觉验收（v0.2.0）：12 页 × 5 尺寸 + 引导页 + 助手面板，输出 docs/ui-acceptance-v0.2.0-final/。：启动真实 Electron 应用（构建产物），创建真实样例项目，
// 在 5 个窗口尺寸下保存真实运行截图到 docs/ui-acceptance-v0.2.0-final/。
// 只读真实数据；不修改数据库 schema、IPC 或业务逻辑。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-v0.2.0-final");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-b12-final-"));
const sizes = [
  [1440, 900],
  [1280, 800],
  [1024, 768],
  [768, 900],
  [640, 800],
];

const app = await _electron.launch({
  args: ["--disable-gpu", "--disable-crashpad-reporter", "--force-device-scale-factor=1", path.join(root, "dist", "main", "index.js")],
  cwd: root,
  env: { ...process.env, MUXI_USER_DATA_DIR: userData },
});
const page = await app.firstWindow();
page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
page.on("console", (message) => {
  if (message.type() === "error") console.error("[renderer console]", message.text());
});
await page.waitForLoadState("domcontentloaded");

async function setContentSize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(size.width, size.height);
  }, { width, height });
  await page.waitForFunction(
    (size) => window.innerWidth === size.width && window.innerHeight === size.height,
    { width, height },
  );
}

async function shot(name) {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, fullPage: false });
  console.log("saved", path.relative(root, file));
}

await page.waitForTimeout(1200);
await shot("00-onboarding-1440x900.png");

// 走完向导步骤 → 创建真实样例项目（本机 FFmpeg 生成测试素材，触发真实扫描）。
// 向导共 4 步：步骤 1/2 各有「下一步」，步骤 3 用「稍后配置」进入步骤 4。
const nextButton = page.getByRole("button", { name: /下一步/ });
await nextButton.click();
await nextButton.click();
await page.getByRole("button", { name: /稍后配置/ }).click();
await page.getByRole("button", { name: "创建样例项目" }).click();
await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });

// 回到项目总览，等待真实扫描完成与统计刷新。
await page.evaluate(() => { window.location.hash = "#/projects"; });
await page.getByTestId("project-card").first().waitFor({ timeout: 60_000 });
await page.getByText("扫描完成", { exact: false }).first().waitFor({ timeout: 120_000 });
await page.waitForTimeout(3000);

// 12 个页面 × 5 尺寸截图（与 E2E 审计相同的路由与尺寸）。
const routes = [
  { hash: "#/projects", name: "projects" },
  { hash: "#/project/SAMPLE_ID/assets", name: "assets", projectId: true },
  { hash: "#/project/SAMPLE_ID/analysis", name: "analysis", projectId: true },
  { hash: "#/project/SAMPLE_ID/candidates", name: "candidates", projectId: true },
  { hash: "#/project/SAMPLE_ID/composition", name: "composition", projectId: true },
  { hash: "#/project/SAMPLE_ID/batches", name: "batches", projectId: true },
  { hash: "#/project/SAMPLE_ID/tasks", name: "tasks", projectId: true },
  { hash: "#/project/SAMPLE_ID/reports", name: "reports", projectId: true },
  { hash: "#/project/SAMPLE_ID/clips", name: "clips", projectId: true },
  { hash: "#/project/SAMPLE_ID/renders", name: "renders", projectId: true },
  { hash: "#/project/SAMPLE_ID/export", name: "export", projectId: true },
  { hash: "#/settings", name: "settings" },
];

const projectId = await page.evaluate(async () => {
  const result = await window.muxi.projects.list();
  return result.ok && result.data?.length ? result.data[0].id : null;
});
if (!projectId) throw new Error("样例项目未创建成功");

for (const [width, height] of sizes) {
  await setContentSize(width, height);
  for (const route of routes) {
    const hash = route.hash.replace("SAMPLE_ID", projectId);
    await page.evaluate((value) => { window.location.hash = value; }, hash);
    await page.waitForTimeout(600);
    await shot(`${route.name}-${width}x${height}.png`);
  }
}

// 小幕助手面板展开状态（真实项目统计）。
await setContentSize(1440, 900);
await page.evaluate(() => { window.location.hash = "#/projects"; });
await page.waitForTimeout(600);
await page.getByTitle("打开小幕助手").click();
await page.locator("#muxi-assistant-panel").waitFor({ timeout: 15000 });
await page.waitForTimeout(400);
await shot("assistant-panel-1440x900.png");
await page.keyboard.press("Escape");

await app.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("batch A acceptance screenshots done:", outDir);
