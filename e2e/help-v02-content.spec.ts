import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const screenshotDir = resolveScreenshotDir("help-v02-content", path.join(root, "docs", "b08-screenshots"));

let app: ElectronApplication;
let page: Page;
let userData = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-help-v02-"));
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
  fs.rmSync(userData, { recursive: true, force: true });
});

async function shot(name: string): Promise<void> {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
}

test("help center exposes the v0.2.0 features via search and deep links", async () => {
  await page.evaluate(() => { window.location.hash = "#/help"; });
  await expect(page.getByRole("heading", { name: "帮助中心" })).toBeVisible();
  await shot("01-help-home-1440x900.png");

  // 搜索「重命名」命中管理项目文章。
  await page.getByTestId("help-search-input").fill("重命名");
  await expect(page.getByTestId("help-article-link-projects-manage")).toBeVisible();
  await shot("02-help-search-rename-1440x900.png");

  // 文章详情包含重命名与危险操作确认新章节。
  await page.getByTestId("help-article-link-projects-manage").click();
  await expect(page).toHaveURL(new RegExp("/help/projects-manage"));
  await expect(page.getByRole("heading", { name: "重命名项目：只改名称，不动目录" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "危险操作确认" })).toBeVisible();
  await shot("03-help-projects-manage-1440x900.png");

  // 搜索「快捷键」命中审核快捷键文章。
  await page.evaluate(() => { window.location.hash = "#/help"; });
  await page.getByTestId("help-search-input").fill("快捷键");
  await page.getByTestId("help-article-link-review-evidence-detail").click();
  await expect(page.getByRole("heading", { name: "键盘快捷键与适用范围" })).toBeVisible();
  await shot("04-help-shortcuts-1440x900.png");

  // 「任务计数」命中任务计数章节。
  await page.evaluate(() => { window.location.hash = "#/help"; });
  await page.getByTestId("help-search-input").fill("任务计数");
  await page.getByTestId("help-article-link-render-qa-approval").click();
  await expect(page.getByRole("heading", { name: "任务计数与自动刷新" })).toBeVisible();
  await shot("05-help-task-count-1440x900.png");
});

test("updated articles declare 0.2.0 verification", async () => {
  await page.evaluate(() => { window.location.hash = "#/help/projects-manage"; });
  await expect(page.getByText(/内容核对版本/)).toBeVisible();
  await expect(page.getByText(/0\.2\.0/).first()).toBeVisible();
});
