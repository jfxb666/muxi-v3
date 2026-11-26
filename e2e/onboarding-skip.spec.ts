import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-onboarding-skip-e2e-"));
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

async function walkToLastStep(): Promise<void> {
  const nextButton = page.getByRole("button", { name: /下一步/ });
  await expect(nextButton).toBeEnabled({ timeout: 30_000 });
  await nextButton.click();
  await nextButton.click();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await expect(page.getByText("开始你的第一个项目")).toBeVisible();
}

test("skipping the wizard persists and can be reopened", async () => {
  await expect(page.getByTestId("onboarding-wizard")).toBeVisible();
  await walkToLastStep();
  await page.getByRole("button", { name: "跳过向导" }).click();

  await expect(page.getByTestId("onboarding-wizard")).toHaveCount(0);
  await expect(page.getByText("首次启动")).toBeVisible();
  await expect(page.getByText("创建第一个项目")).toBeVisible();

  await page.getByTestId("reopen-onboarding").click();
  await expect(page.getByTestId("onboarding-wizard")).toBeVisible();
  await expect(page.getByText("步骤 1 / 4")).toBeVisible();

  await walkToLastStep();
  await page.getByRole("button", { name: "跳过向导" }).click();
  await page.reload();
  await expect(page.getByText("创建第一个项目")).toBeVisible();
});
