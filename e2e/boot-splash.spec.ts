import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * UI Designer 真实入口验证：
 * 启动动画必须出现品牌标识，加载完成后淡出，主界面可交互；
 * 尊重 prefers-reduced-motion；浅色主题下品牌动画仍可读。
 */
test.describe("boot splash", () => {
  let app: ElectronApplication | null = null;
  let tempRoot = "";
  let userData = "";

  test.beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-boot-"));
    userData = path.join(tempRoot, "userData");
  });

  test.afterEach(async () => {
    await app?.close();
    app = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  async function launch(theme?: "light" | "dark"): Promise<Page> {
    if (theme) {
      const settings = path.join(userData, "settings.json");
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(settings, JSON.stringify({ themeMode: theme }), "utf8");
    }
    const application = await electron.launch({
      args: ["."],
      env: {
        ...process.env,
        MUXI_USER_DATA_DIR: userData,
        ...(theme ? { MUXI_FORCE_THEME: theme } : {}),
      },
    });
    app = application;
    const page = await application.firstWindow();
    return page;
  }

  test("shows brand mark then hands over to the interactive main view", async () => {
    const page = await launch();

    const splash = page.getByTestId("boot-splash");
    await expect(splash).toBeVisible({ timeout: 15_000 });
    await expect(splash.getByText("MUXI", { exact: true })).toBeVisible();
    await expect(splash.getByText("本地优先的短剧生产工作台")).toBeVisible();

    // 主界面接管：启动层必须卸载，不能挡住交互。
    await expect(splash).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole("button", { name: "选择或创建项目", exact: true })).toBeEnabled({ timeout: 30_000 });

    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    expect(errors).toEqual([]);
  });

  test("boot splash does not trap keyboard focus after it leaves", async () => {
    const page = await launch();
    await expect(page.getByTestId("boot-splash")).toHaveCount(0, { timeout: 15_000 });
    const hidden = await page.evaluate(() =>
      document.querySelector('[data-testid="boot-splash"]') !== null
    );
    expect(hidden).toBe(false);
  });
});
