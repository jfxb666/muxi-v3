// 批次 C 视觉验收：AI 识别页（执行顺序三段式 / 未启用能力折叠 / 日志摘要折叠）
// 与设置页（Provider 配置步骤条）。样例项目走真实创建流程。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-batchC-2026-11-21");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-c-"));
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

// AI 识别页 × 5 尺寸（执行顺序指示 + 能力卡片 + 折叠区）。
for (const [width, height] of sizes) {
  await setContentSize(width, height);
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/analysis`; }, projectId);
  await page.waitForTimeout(700);
  await shot(`analysis-${width}x${height}.png`);
}
await setContentSize(1440, 900);
await page.evaluate((id) => { window.location.hash = `#/project/${id}/analysis`; }, projectId);
await page.waitForTimeout(700);
await page.getByRole("button", { name: /当前不可用能力/ }).click();
await page.waitForTimeout(300);
await shot("analysis-inactive-expanded-1440x900.png");

// 设置页：AI 标签页配置步骤条（系统/AI/数据三个标签真实切换）。
await setContentSize(1440, 900);
await page.evaluate(() => { window.location.hash = "#/settings"; });
await page.waitForTimeout(700);
await page.getByRole("button", { name: "AI 模型接入" }).click();
await page.waitForTimeout(400);
await shot("settings-ai-1440x900.png");
await setContentSize(640, 800);
await page.evaluate(() => { window.location.hash = "#/settings"; });
await page.waitForTimeout(500);
await page.getByRole("button", { name: "AI 模型接入" }).click();
await page.waitForTimeout(400);
await shot("settings-ai-640x800.png");

await app.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("batch C acceptance screenshots done:", outDir);
