import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-update-settings-e2e-"));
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

test("update settings render real status and stay offline in development", async () => {
  const nextButton = page.getByRole("button", { name: /下一步/ });
  await expect(nextButton).toBeEnabled({ timeout: 30_000 });
  await nextButton.click();
  await nextButton.click();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await page.getByRole("button", { name: "跳过向导" }).click();

  await page.getByRole("link", { name: "设置" }).click();
  await expect(page.getByRole("heading", { name: "应用更新" })).toBeVisible();
  await expect(page.getByTestId("update-status")).toContainText("开发模式");
  await expect(page.getByTestId("update-status")).toContainText("不连接更新源");
  await expect(page.getByTestId("update-token-input")).toBeVisible();
  await expect(page.getByTestId("update-check")).toBeDisabled();
  await expect(page.getByTestId("update-download")).toBeDisabled();
  await expect(page.getByTestId("update-install")).toBeDisabled();
  await expect(page.getByTestId("update-token-save")).toBeDisabled();
  await expect(page.getByTestId("update-token-clear")).toBeDisabled();
});
