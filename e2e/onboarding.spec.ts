import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-onboarding-e2e-"));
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

test("first-run onboarding creates a real sample project with clips", async () => {
  await expect(page.getByTestId("onboarding-wizard")).toBeVisible();
  await expect(page.getByText("步骤 1 / 4")).toBeVisible();

  const nextButton = page.getByRole("button", { name: /下一步/ });
  await expect(nextButton).toBeEnabled({ timeout: 30_000 });
  await nextButton.click();
  await expect(page.getByText("本地优先的数据与备份")).toBeVisible();
  await nextButton.click();
  await expect(page.getByText("AI Provider（可选）")).toBeVisible();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await expect(page.getByText("开始你的第一个项目")).toBeVisible();

  const sampleButton = page.getByRole("button", { name: "创建样例项目" });
  await expect(sampleButton).toBeEnabled();
  await sampleButton.click();

  await expect(page).toHaveURL(/\/project\/[^/]+\/assets/, { timeout: 90_000 });
  await expect(page.getByText("sample.mp4", { exact: true })).toBeVisible();

  await page.getByTestId("mode-pro").click();
  await page.getByRole("link", { name: "剪辑片段" }).click();
  await expect(page.getByText("开场")).toBeVisible();
  await expect(page.getByText("中段")).toBeVisible();
  await expect(page.getByText("收尾")).toBeVisible();
});
