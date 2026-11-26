import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");

// 首次制作引导：步骤状态来自真实项目数据（样例项目：素材已入库、未识别），
// 关闭后按项目持久化在 localStorage，刷新后仍关闭；业务门禁不受引导影响。
let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-first-run-guide-e2e-"));
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: path.join(tempRoot, "userData") },
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("first-run guide reflects real project state, collapses and dismisses persistently", async () => {
  // 走完向导创建真实样例项目（素材已入库、尚未识别）。
  const nextButton = page.getByRole("button", { name: /下一步/ });
  await nextButton.click();
  await nextButton.click();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await page.getByRole("button", { name: "创建样例项目" }).click();
  await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });

  // 回到项目总览，引导卡按真实状态渲染。
  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await page.getByTestId("first-run-guide").waitFor({ timeout: 60_000 });

  await expect(page.getByTestId("guide-step-create")).toContainText("创建项目");
  await expect(page.getByTestId("guide-step-create")).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("guide-step-assets")).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("guide-step-local-analysis")).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("guide-step-action-local-analysis")).toBeVisible();
  await expect(page.getByTestId("guide-step-cloud-analysis")).toContainText("可选");
  await expect(page.getByTestId("guide-step-action-cloud-analysis")).toHaveCount(0);

  // 折叠/展开。
  await page.getByTestId("first-run-guide-toggle").click();
  await expect(page.getByTestId("guide-step-assets")).toHaveCount(0);
  await page.getByTestId("first-run-guide-toggle").click();
  await expect(page.getByTestId("guide-step-assets")).toBeVisible();

  // 关闭后消失，刷新后仍然关闭（localStorage 按项目持久化）。
  await page.getByTestId("first-run-guide-dismiss").click();
  await expect(page.getByTestId("first-run-guide")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("first-run-guide")).toHaveCount(0);
  await expect(page.getByTestId("project-card").first()).toBeVisible();

  // 业务数据不受引导影响：行动卡仍正常显示。
  await expect(page.getByTestId("next-step-card")).toBeVisible();
});
