import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const ERROR_TEXT = "UI 语义验收错误";
const WARNING_TEXT = "AI 自动提取结果默认不代表事实。请核对原片证据与时间码；有歧义的人物不要强行合并。";
const MINT_TEXT = "已确认该条剧情信息。";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let projectId = "";

async function navigate(hash: string, heading: string): Promise<void> {
  await page.evaluate((value) => { window.location.hash = value; }, hash);
  await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
}

async function expectReadableContrast(locator: Locator, label: string): Promise<void> {
  const result = await locator.evaluate((element) => {
    const parse = (value: string) => {
      const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return channels.length >= 3 ? [...channels.slice(0, 3), channels[3] ?? 1] : null;
    };
    const style = getComputedStyle(element);
    const foreground = parse(style.color);
    const surface = parse(style.backgroundColor);
    if (!foreground || !surface) return { contrast: 0, foregroundAlpha: 0, backgroundAlpha: 0 };
    const layers: number[][] = [];
    for (let current: HTMLElement | SVGElement | null = element; current; current = current.parentElement) {
      const background = parse(getComputedStyle(current).backgroundColor);
      if (background && background[3] > 0) layers.push(background);
    }
    let background = [255, 255, 255];
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const layer = layers[index];
      background = background.map((channel, offset) => layer[offset] * layer[3] + channel * (1 - layer[3]));
    }
    const luminance = (rgb: number[]) => {
      const linear = rgb.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    const light = luminance(background);
    const dark = luminance(foreground);
    return {
      contrast: (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05),
      foregroundAlpha: foreground[3],
      backgroundAlpha: surface[3],
    };
  });
  expect(result.foregroundAlpha, `${label} foreground opacity`).toBe(1);
  expect(result.backgroundAlpha, `${label} surface opacity`).toBe(1);
  expect(result.contrast, label).toBeGreaterThanOrEqual(4.5);
}

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-ui-semantics-"));
  const userData = path.join(tempRoot, "userData");
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900);
  });
  await page.getByRole("button", { name: "选择项目" }).click();
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByRole("button", { name: /稍后配置/ }).click();
  await page.getByRole("button", { name: "创建样例项目" }).click();
  await page.waitForURL(/\/project\/.+\/assets/, { timeout: 120_000 });
  projectId = new URL(page.url()).hash.split("/")[2];
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("ErrorBanner exposes an alert role", async () => {
  await navigate(`#/project/${projectId}/assets`, "素材管理");
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:scan:start");
    ipcMain.handle("muxi:scan:start", () => ({ ok: false, error: "UI 语义验收错误" }));
  });
  const scanButton = page.getByRole("button", { name: "扫描项目目录", exact: true });
  await expect(scanButton).toBeEnabled({ timeout: 120_000 });
  await scanButton.click();
  await expect(page.getByText(ERROR_TEXT)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: ERROR_TEXT })).toBeVisible();
});

test("Segmented exposes group and pressed semantics and switches once", async () => {
  await navigate(`#/project/${projectId}/assets`, "素材管理");
  const group = page.getByRole("group", { name: "选项", exact: true });
  await expect(group).toBeVisible();
  const grid = group.getByRole("button", { name: "网格视图", exact: true });
  const list = group.getByRole("button", { name: "列表视图", exact: true });
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  await expect(list).toHaveAttribute("aria-pressed", "false");
  await list.click();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(grid).toHaveAttribute("aria-pressed", "false");
});

test("Toggle label is separate from its switch and text click toggles once", async () => {
  await navigate(`#/project/${projectId}/analysis`, "AI 识别");
  const toggle = page.getByRole("switch", { name: "场景切分", exact: true });
  const label = page.locator("label").filter({ hasText: "场景切分" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(label).toHaveCount(1);
  await expect.soft(label.locator('button[role="switch"]')).toHaveCount(0);
  await label.getByText("场景切分", { exact: true }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await label.getByText("场景切分", { exact: true }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
});

test("warning NoticeBanner exposes an alert role", async () => {
  await navigate(`#/project/${projectId}/story`, "剧情知识校正");
  await expect(page.getByText(WARNING_TEXT, { exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: WARNING_TEXT })).toBeVisible();
});

async function stubStoryKnowledge(): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const graph = {
      entities: [{
        id: "89900000-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        canonical_name: "验收人物",
        name: "验收人物",
        entity_type: "person",
        aliases_json: "[]",
        description: "",
        review_status: "needs_review",
        confidence: "high",
      }],
      relations: [],
      events: [],
      eventParticipants: [],
      eventLinks: [],
      threads: [],
      threadEvents: [],
      evidenceLinks: [],
    };
    ipcMain.removeHandler("muxi:storyKnowledge:list");
    ipcMain.handle("muxi:storyKnowledge:list", () => ({ ok: true, data: graph }));
    ipcMain.removeHandler("muxi:storyKnowledge:candidateLinks");
    ipcMain.handle("muxi:storyKnowledge:candidateLinks", () => ({ ok: true, data: [] }));
    ipcMain.removeHandler("muxi:storyKnowledge:review");
    ipcMain.handle("muxi:storyKnowledge:review", () => ({ ok: true, data: null }));
  });
  await navigate(`#/project/${projectId}/assets`, "素材管理");
  await navigate(`#/project/${projectId}/story`, "剧情知识校正");
}

test("mint NoticeBanner exposes a status role", async () => {
  await stubStoryKnowledge();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.getByText(MINT_TEXT, { exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: MINT_TEXT })).toBeVisible();
});

test("light-theme notice banners preserve readable text contrast", async () => {
  if (await page.evaluate(() => document.documentElement.dataset.resolvedTheme !== "light")) {
    await page.getByRole("button", { name: "切换到浅色外观" }).click();
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.resolvedTheme)).toBe("light");

  await navigate(`#/project/${projectId}/assets`, "素材管理");
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("muxi:scan:start");
    ipcMain.handle("muxi:scan:start", () => ({ ok: false, error: "UI 语义验收错误" }));
  });
  // 素材页在页头和空状态各有一个「扫描项目目录」入口，两个都合法；这里点页头那个。
  await page.getByRole("button", { name: "扫描项目目录", exact: true }).first().click();
  const errorBanner = page.getByRole("alert").filter({ hasText: ERROR_TEXT });
  await expect(errorBanner).toBeVisible();
  await expectReadableContrast(errorBanner, "light error banner");

  await navigate(`#/project/${projectId}/story`, "剧情知识校正");
  const warningBanner = page.getByRole("alert").filter({ hasText: WARNING_TEXT });
  await expect(warningBanner).toBeVisible();
  await expectReadableContrast(warningBanner, "light warning banner");

  await stubStoryKnowledge();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  const mintBanner = page.getByRole("status").filter({ hasText: MINT_TEXT });
  await expect(mintBanner).toBeVisible();
  await expectReadableContrast(mintBanner, "light status banner");
});
