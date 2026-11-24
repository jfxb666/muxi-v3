import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-mode-theme-e2e-"));
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: path.join(tempRoot, "userData") },
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "选择项目" }).click();
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await page.getByRole("button", { name: "创建样例项目" }).click();
  await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });
});

test.beforeEach(async () => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => {
    localStorage.removeItem("muxi:theme-mode");
    localStorage.removeItem("muxi:workflow-mode");
  });
  await page.reload();
  await expect(page.getByTestId("mode-quick")).toBeVisible();
  for (let index = 0; index < 3 && await page.locator("html").getAttribute("data-muxi-theme") !== "system"; index += 1) {
    await page.getByTestId("theme-toggle").click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-muxi-theme", "system");
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("mode and appearance persist without changing the current project route", async () => {
  const originalUrl = page.url();
  await page.getByTestId("mode-pro").click();
  await expect(page.locator("html")).toHaveAttribute("data-workflow-mode", "pro");
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-muxi-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
  expect(page.url()).toBe(originalUrl);

  await page.reload();
  await expect(page.getByTestId("mode-pro")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-muxi-theme", "light");
  expect(page.url()).toBe(originalUrl);
});

test("system appearance follows OS changes and exposes the resolved theme", async () => {
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
});

test("explicit light and system-resolved light share the same workspace styling", async () => {
  await page.emulateMedia({ colorScheme: "light" });
  const projectId = page.url().match(/\/project\/([^/]+)/)?.[1] || "";
  const snapshot = async () => {
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.constructor.name === "CSSTransition").length)).toBe(0);
    return page.evaluate(() => {
    const style = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const computed = getComputedStyle(element);
      return {
        color: computed.color,
        backgroundColor: computed.backgroundColor,
        backgroundImage: computed.backgroundImage,
        borderColor: computed.borderColor,
        boxShadow: computed.boxShadow,
      };
    };
    return {
      app: style(".mui-app"),
      sidebar: style(".mui-sidebar"),
      topbar: style(".mui-topbar"),
      activeNav: style(".mui-nav-item.is-active"),
      activeMode: style(".mui-mode-switch button.is-active"),
      card: style(".mui-card"),
    };
  });
  };
  const setTheme = async (theme: string) => {
    for (let index = 0; index < 3 && await page.locator("html").getAttribute("data-muxi-theme") !== theme; index += 1) {
      await page.getByTestId("theme-toggle").click();
    }
    await expect(page.locator("html")).toHaveAttribute("data-muxi-theme", theme);
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
  };

  for (const route of ["analysis", "agent"]) {
    await page.evaluate(({ id, pageRoute }) => { window.location.hash = `#/project/${id}/${pageRoute}`; }, { id: projectId, pageRoute: route });
    await expect(page.locator(".mui-app")).toHaveAttribute("data-workspace", route === "agent" ? "agent" : "workflow");
    await setTheme("light");
    const explicit = await snapshot();
    await setTheme("system");
    const system = await snapshot();
    expect(system, route).toEqual(explicit);
  }
});

test("saved appearance and workflow mode are applied before the body renders", async () => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => {
    localStorage.setItem("muxi:theme-mode", "light");
    localStorage.setItem("muxi:workflow-mode", "pro");
  });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      (window as unknown as { __themeAtBody: Record<string, string> }).__themeAtBody = {
        muxiTheme: document.documentElement.dataset.muxiTheme ?? "",
        resolvedTheme: document.documentElement.dataset.resolvedTheme ?? "",
        workflowMode: document.documentElement.dataset.workflowMode ?? "",
      };
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  expect(await page.evaluate(() => (window as unknown as { __themeAtBody: Record<string, string> }).__themeAtBody)).toEqual({
    muxiTheme: "light",
    resolvedTheme: "light",
    workflowMode: "pro",
  });
});

test("workspace accents are distinct and the neutral canvas stays cool", async () => {
  await page.evaluate(() => { window.location.hash = `#/project/${window.location.hash.split("/")[2]}/analysis`; });
  await expect(page.locator(".mui-app")).toHaveAttribute("data-workspace", "workflow");
  const workflow = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return { primary: style.getPropertyValue("--color-primary").trim(), agent: style.getPropertyValue("--color-agent-accent").trim() };
  });
  expect(workflow.agent).not.toBe("");
  expect(workflow.agent).not.toBe(workflow.primary);

  await page.evaluate(() => { window.location.hash = `#/project/${window.location.hash.split("/")[2]}/agent`; });
  await expect(page.locator(".mui-app")).toHaveAttribute("data-workspace", "agent");
  const canvas = await page.evaluate(() => getComputedStyle(document.querySelector(".mui-app")!).backgroundColor);
  const channels = canvas.match(/\d+/g)!.slice(0, 3).map(Number);
  expect(channels[2]).toBeGreaterThan(channels[0]);
});

test("quick/pro changes Analysis detail density without navigating or losing input", async () => {
  await page.getByRole("link", { name: "AI 智能选片", exact: true }).click();
  await expect(page).toHaveURL(/\/project\/.+\/analysis$/);
  const analysisUrl = page.url();
  const search = page.getByPlaceholder("搜索素材");
  const detail = page.getByTestId("analysis-evidence-detail");
  const startButton = page.getByRole("button", { name: "开始识别", exact: true });
  const marker = "MUXI-MODE-KEEP-输入保留";
  await search.fill(marker);

  await expect(page.getByTestId("mode-quick")).toHaveAttribute("aria-pressed", "true");
  await expect(detail.locator("summary")).toHaveText("查看证据与详细配置");
  await expect(detail).toHaveJSProperty("open", false);
  await expect(detail.getByText("本地对白", { exact: true })).not.toBeVisible();
  await expect(startButton).toBeVisible();
  await expect(startButton).toBeEnabled();

  await page.getByTestId("mode-pro").click();
  await expect(detail).toHaveJSProperty("open", true);
  await expect(detail.getByText("本地对白", { exact: true })).toBeVisible();
  await expect(search).toHaveValue(marker);
  await expect(page).toHaveURL(analysisUrl);
  await expect(startButton).toBeEnabled();

  await page.getByTestId("mode-quick").click();
  await expect(detail).toHaveJSProperty("open", false);
  await expect(search).toHaveValue(marker);
  await expect(page).toHaveURL(analysisUrl);
  await expect(startButton).toBeEnabled();

  await detail.locator("summary").click();
  await expect(detail).toHaveJSProperty("open", true);
  await expect(detail.getByText("本地对白", { exact: true })).toBeVisible();
  await expect(search).toHaveValue(marker);
  await expect(startButton).toBeEnabled();

  await page.getByTestId("mode-pro").click();
  await expect(detail).toHaveJSProperty("open", true);
  await page.getByTestId("mode-quick").click();
  await expect(detail).toHaveJSProperty("open", true);
  await expect(search).toHaveValue(marker);
});

test("mode changes preserve batch planning inputs and advanced output choices", async () => {
  const projectId = page.url().match(/\/project\/([^/]+)/)?.[1] || "";
  await page.evaluate((id) => { window.location.hash = `#/project/${id}/batches`; }, projectId);
  await expect(page.getByRole("heading", { name: "批量生产" })).toBeVisible();
  await page.getByRole("button", { name: "新建批次" }).click();
  const name = page.getByPlaceholder("例如：晚间批次");
  await name.fill("MUXI-MODE-KEEP-批次");
  const detail = page.getByTestId("batch-advanced-output-detail");
  await expect(detail).toHaveJSProperty("open", false);
  await detail.locator("summary").click();
  await page.getByText("画幅", { exact: true }).locator("..").locator("select").selectOption("9:16");
  await detail.locator("select").nth(0).selectOption("1080p");
  const planningUrl = page.url();

  await page.getByTestId("mode-pro").click();
  await expect(detail).toHaveJSProperty("open", true);
  await expect(detail.locator("select").nth(0)).toHaveValue("1080p");
  await expect(name).toHaveValue("MUXI-MODE-KEEP-批次");
  await expect(page).toHaveURL(planningUrl);

  await page.getByTestId("mode-quick").click();
  await expect(detail).toHaveJSProperty("open", true);
  await expect(detail.locator("select").nth(0)).toHaveValue("1080p");
  await expect(name).toHaveValue("MUXI-MODE-KEEP-批次");
  await expect(page).toHaveURL(planningUrl);
});

test("the product map exposes four stages while keeping detailed production checkpoints", async () => {
  const projectId = page.url().match(/\/project\/([^/]+)/)?.[1] || "";
  await page.evaluate(() => { window.location.hash = "#/"; });
  await expect(page.locator(".mui-home-pipeline-step")).toHaveText([
    "01项目准备",
    "02AI 智能选片",
    "03成片策划",
    "04包装与交付",
  ]);
  await expect(page.getByText("04 STAGES", { exact: true })).toBeVisible();
  await expect(page.getByLabel("四阶段生产链")).toBeVisible();

  await page.evaluate((id) => { window.location.hash = `#/project/${id}/workflow`; }, projectId);
  await expect(page.getByText("四阶段流程 · 五个执行检查点", { exact: true })).toBeVisible();
  await expect(page.getByLabel("五个执行检查点产出概览")).toBeVisible();

  await page.evaluate((id) => { window.location.hash = `#/project/${id}/assets`; }, projectId);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
  await expect(page.getByRole("link", { name: "项目准备", exact: true })).toHaveClass(/is-active/);
});

test("storage failures do not prevent using appearance and mode controls", async () => {
  await page.reload();
  await page.evaluate(() => {
    Storage.prototype.getItem = () => { throw new DOMException("denied", "SecurityError"); };
    Storage.prototype.setItem = () => { throw new DOMException("denied", "SecurityError"); };
  });
  await expect(page.getByTestId("mode-quick")).toBeVisible();
  await page.getByTestId("mode-quick").click();
  await page.getByTestId("theme-toggle").click();
  await expect(page.getByTestId("mode-quick")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-muxi-theme", "light");

  page.on("pageerror", (error) => console.error("[storage pageerror]", error));
  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
});
