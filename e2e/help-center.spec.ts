import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");

// 帮助中心为纯前端页面，不依赖业务数据：使用全新 userData 直接验收。
// 覆盖：入口、搜索、分类、文章详情、相关文章、未知文章兜底、640px 窄窗口。
let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-help-center-e2e-"));
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: path.join(tempRoot, "userData") },
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("opens the help center from the shell, searches, browses and deep-links articles", async () => {
  // 从全局侧栏入口打开帮助中心。
  await page.getByRole("link", { name: "帮助中心" }).click();
  await expect(page.getByRole("heading", { name: "帮助中心" })).toBeVisible();
  await expect(page.getByTestId("help-center")).toBeVisible();

  // 分类卡片与文章总数。
  await expect(page.getByTestId("help-category-card-getting-started")).toBeVisible();
  await expect(page.getByTestId("help-search-input")).toBeVisible();

  // 搜索标题命中。
  await page.getByTestId("help-search-input").fill("第一次创建项目");
  await expect(page.getByTestId("help-article-link-first-project")).toBeVisible();

  // 搜索关键词命中。
  await page.getByTestId("help-search-input").fill("SHA-256");
  await expect(page.getByTestId("help-article-link-export-delivery")).toBeVisible();

  // 无结果状态。
  await page.getByTestId("help-search-input").fill("完全不存在的内容xyzq");
  await expect(page.getByText("没有找到匹配的帮助文章")).toBeVisible();
  await page.getByTestId("help-clear-search").click();
  await expect(page.getByTestId("help-search-input")).toHaveValue("");

  // 分类浏览：只显示该分类文章。
  await page.getByTestId("help-category-render-qa-export").click();
  await expect(page.getByTestId("help-article-link-render-qa-approval")).toBeVisible();
  await expect(page.getByTestId("help-article-link-first-project")).toHaveCount(0);

  // 文章详情：真实内容与返回。
  await page.getByTestId("help-article-link-render-qa-approval").click();
  await expect(page.getByRole("heading", { name: "渲染、QA 与人工批准" })).toBeVisible();
  await expect(page.getByTestId("help-article-detail")).toBeVisible();

  // 相关文章跳转。
  await page.getByRole("button", { name: "导出成片" }).click();
  await expect(page.getByRole("heading", { name: "导出成片" })).toBeVisible();

  // 返回帮助中心。
  await page.getByRole("button", { name: "返回帮助中心" }).click();
  await expect(page.getByTestId("help-center")).toBeVisible();

  // 未知文章 ID 兜底。
  await page.evaluate(() => { window.location.hash = "#/help/definitely-not-a-real-article"; });
  await expect(page.getByText("没有找到这篇帮助文章")).toBeVisible();
  await page.getByTestId("help-article-missing-back").click();
  await expect(page.getByTestId("help-center")).toBeVisible();

  // 浏览器后退（hash 历史）回到文章详情。
  await page.goBack();
  await expect(page.getByText("没有找到这篇帮助文章")).toBeVisible();
});

test("keeps the help center usable at 640x800 without horizontal overflow", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(0, 0);
    win.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);

  await page.evaluate(() => { window.location.hash = "#/help"; });
  await expect(page.getByTestId("help-center")).toBeVisible();

  const metrics = await page.evaluate(() => {
    const issues: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      issues.push("horizontal overflow on document");
    }
    for (const element of Array.from(document.querySelectorAll("button, a[href], input"))) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      if (!visible) continue;
      if (rect.right > window.innerWidth + 1 || rect.left < -1) {
        issues.push(`control outside viewport: ${element.tagName} "${element.textContent?.slice(0, 30) || ""}"`);
      }
    }
    return issues;
  });
  expect(metrics).toEqual([]);

  // 窄窗口下文章详情可用。
  await page.getByTestId("help-article-link-first-project").click();
  await expect(page.getByRole("heading", { name: "第一次创建项目" })).toBeVisible();
  const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(detailOverflow).toBeLessThanOrEqual(1);
});
