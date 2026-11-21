// A-01 帮助中心视觉验收：真实 Electron 应用 + 真实样例项目（带项目上下文），
// 覆盖帮助首页、搜索结果、文章详情、无结果状态与 5 尺寸，输出到 docs/ui-acceptance-help-v0.1.7/。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "docs", "ui-acceptance-help-v0.1.7");
fs.mkdirSync(outDir, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-help-acceptance-"));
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

// 样例项目（真实 FFmpeg 素材 + 扫描），建立项目上下文。
const nextButton = page.getByRole("button", { name: /下一步/ });
await nextButton.click();
await nextButton.click();
await page.getByRole("button", { name: /稍后配置/ }).click();
await page.getByRole("button", { name: "创建样例项目" }).click();
await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });

// 帮助首页 × 5 尺寸。
for (const [width, height] of sizes) {
  await setContentSize(width, height);
  await page.evaluate(() => { window.location.hash = "#/help"; });
  await page.waitForTimeout(600);
  await shot(`help-home-${width}x${height}.png`);
}

// 1440：搜索命中、文章详情、相关文章侧栏。
await setContentSize(1440, 900);
await page.evaluate(() => { window.location.hash = "#/help"; });
await page.waitForTimeout(500);
await page.getByTestId("help-search-input").fill("SHA-256");
await page.waitForTimeout(300);
await shot("help-search-hit-1440x900.png");

await page.getByTestId("help-article-link-export-delivery").click();
await page.waitForTimeout(500);
await shot("help-article-detail-1440x900.png");

// 无结果状态。
await page.evaluate(() => { window.location.hash = "#/help"; });
await page.waitForTimeout(400);
await page.getByTestId("help-search-input").fill("完全不存在的内容xyzq");
await page.waitForTimeout(300);
await shot("help-search-empty-1440x900.png");

// 项目上下文：从项目页进入帮助，验证直达按钮存在。
await page.getByTestId("help-clear-search").click();
await page.waitForTimeout(300);
await page.evaluate(() => { window.location.hash = "#/projects"; });
await page.waitForTimeout(500);
await page.getByRole("link", { name: "帮助中心" }).click();
await page.waitForTimeout(500);
await page.getByTestId("help-article-link-first-project").click();
await page.waitForTimeout(500);
await shot("help-article-with-project-context-1440x900.png");

await app.close();
fs.rmSync(userData, { recursive: true, force: true });
console.log("help center acceptance screenshots done:", outDir);
