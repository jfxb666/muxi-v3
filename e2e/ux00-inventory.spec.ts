// UX-00 visual baseline inventory: captures 7 areas x 2 desktop sizes into the
// isolated artifacts dir (MUXI_E2E_ARTIFACTS_DIR). Read-only against the repo;
// seeds a temp user-data dir with real migrations + fixture data (same approach
// as p0b-visual.spec.ts). Not part of the standard e2e suite (not run by `npm run e2e`
// because it is filtered out by name; run manually for UX-00/UX-09 evidence).
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("ux00-inventory", path.join(root, "docs", "p0b-screenshots"));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "a1111111-1111-4111-8111-111111111111";
const PROVIDER_ID = "f1111111-1111-4111-8111-111111111111";

function generateClip(target: string, seconds: number): void {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `testsrc2=duration=${seconds}:size=320x180:rate=15`,
    "-pix_fmt", "yuv420p", target,
  ], { stdio: "ignore" });
}

function generateImage(fromVideo: string, target: string, seconds: number): void {
  execFileSync("ffmpeg", [
    "-y", "-ss", String(seconds), "-i", fromVideo, "-frames:v", "1", "-q:v", "4", target,
  ], { stdio: "ignore" });
}

function fileHash(filePath: string): string {
  return require("node:crypto").createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

const AREAS = [
  { name: "home", hash: "#/", title: "把创作流程， 变成可控的作品。" },
  { name: "projects", hash: "#/projects", title: "项目总览" },
  { name: "workflow", hash: `#/project/${PROJECT_ID}/workflow`, title: "生产工作流" },
  { name: "assets", hash: `#/project/${PROJECT_ID}/assets`, title: "素材管理" },
  { name: "clips", hash: `#/project/${PROJECT_ID}/clips`, title: "剪辑片段" },
  { name: "renders", hash: `#/project/${PROJECT_ID}/renders`, title: "渲染任务" },
  { name: "analysis", hash: `#/project/${PROJECT_ID}/analysis`, title: "AI 识别" },
  { name: "story", hash: `#/project/${PROJECT_ID}/story`, title: "剧情知识校正" },
  { name: "candidates", hash: `#/project/${PROJECT_ID}/candidates`, title: "高光审核" },
  { name: "batches", hash: `#/project/${PROJECT_ID}/batches`, title: "批量生产" },
  { name: "composition", hash: `#/project/${PROJECT_ID}/composition`, title: "组合编排" },
  { name: "packaging", hash: `#/project/${PROJECT_ID}/packaging`, title: "模板与片尾库" },
  { name: "export", hash: `#/project/${PROJECT_ID}/export`, title: "导出成片" },
  { name: "agent", hash: `#/project/${PROJECT_ID}/agent`, title: "和小幕一起完成创作" },
  { name: "tasks", hash: `#/project/${PROJECT_ID}/tasks`, title: "任务中心" },
  { name: "reports", hash: `#/project/${PROJECT_ID}/reports`, title: "批次报告" },
  { name: "settings", hash: "#/settings", title: "设置" },
  { name: "help", hash: "#/help", title: "帮助中心" },
];
const LIGHT_CONTENT_SURFACES: Record<string, string> = {
  projects: ".mui-hero",
  workflow: ".mui-workflow-overview",
  assets: ".mui-asset-command",
  agent: ".mui-agent-chat-panel",
  tasks: ".mui-task-command",
};
const LIGHT_NESTED_SURFACES: Record<string, string> = {
  projects: '[data-testid="first-run-guide"] [data-guide-steps] li',
  tasks: ".mui-task-page .mui-empty",
};
const PRIMARY_AREAS = new Set(["home", "workflow", "assets", "analysis", "batches", "packaging", "settings", "help"]);
const SIZES = [
  { w: 1440, h: 900, tag: "1440x900" },
  { w: 1280, h: 800, tag: "1280x800" },
];

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-ux00-inventory-"));
  const userData = path.join(tempRoot, "userData");
  const projectRoot = path.join(tempRoot, "project");
  const mediaDir = path.join(tempRoot, "media");
  const dataDir = path.join(userData, "data");
  for (const dir of [projectRoot, mediaDir, dataDir]) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(screenshotDir, { recursive: true });

  const mediaPath = path.join(mediaDir, "sample-clip.mp4");
  generateClip(mediaPath, 3);
  fs.copyFileSync(mediaPath, path.join(projectRoot, "sample-clip.mp4"));
  const thumbnailDir = path.join(userData, "thumbnails", PROJECT_ID);
  fs.mkdirSync(thumbnailDir, { recursive: true });
  const thumbnailPath = path.join(thumbnailDir, `${ASSET_ID}.jpg`);
  generateImage(mediaPath, thumbnailPath, 1.2);

  const dbPath = path.join(dataDir, "muxi.db");
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    const now = "2026-11-22 10:00:00";
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), ?, ?, ?)",
    ).run(PROJECT_ID, "雨夜告白 · 第 01 集", projectRoot, "自制短剧样片 · 仅本地演示", now, now);

    db.prepare(
      `INSERT INTO assets (
         id, project_id, source_path, content_hash, duration_ms, width, height, fps,
         video_codec, audio_codec, has_audio, file_size_bytes, availability_status,
         thumbnail_path, last_scanned_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 3000, 320, 180, 15, 'h264', 'aac', 1, ?, 'available', ?, ?, ?, ?)`,
    ).run(ASSET_ID, PROJECT_ID, mediaPath, fileHash(mediaPath), 1_200_000, thumbnailPath, now, now, now);

    db.prepare(
      "INSERT INTO providers (id, display_name, adapter_type, base_url, default_model, enabled, timeout_ms, max_retries, input_price_per_million, output_price_per_million) VALUES (?, '本机剧情分析', 'openai-compatible', 'https://api.example.invalid/v1', 'muxi-story-pro', 1, 60000, 2, 3, 15)",
    ).run(PROVIDER_ID);
    db.prepare(
      "INSERT INTO provider_roles (role, provider_id, model) VALUES ('story_analysis', ?, 'muxi-story-pro')",
    ).run(PROVIDER_ID);

    db.prepare(
      `INSERT INTO candidates (
         id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
         confidence, source, review_status, evidence_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?)`,
    ).run(
      "c1111111-1111-4111-8111-111111111111", ASSET_ID, PROJECT_ID,
      200, 2800, "雨夜递伞后的停顿与眼神变化，适合做开场钩子。", "[]", "[]",
      "high", "pending", "verified", now, now,
    );
    db.prepare(
      `INSERT INTO candidates (
         id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
         confidence, source, review_status, evidence_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?)`,
    ).run(
      "c1111111-2222-4222-8222-222222222222", ASSET_ID, PROJECT_ID,
      800, 3000, "告白前长达 3 秒的沉默，适合作为反转前留白。", "[]",
      JSON.stringify(["对白音量偏低"]),
      "medium", "approved", "human_verified", "2026-11-22 09:40:00", "2026-11-22 09:41:00",
    );
  } finally {
    db.close();
  }

  app = await electron.launch({
    args: [
      "--disable-gpu",
      "--disable-crashpad-reporter",
      "--force-device-scale-factor=1",
      path.join(root, "dist", "main", "index.js"),
    ],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setMinimumSize(0, 0);
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900);
  });
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("captures all product areas at desktop sizes with the cool dark palette", async () => {
  for (let index = 0; index < 3 && await page.locator("html").getAttribute("data-muxi-theme") !== "dark"; index += 1) {
    await page.getByTestId("theme-toggle").click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
  expect(
    await page.locator(".mui-app").evaluate((app) => getComputedStyle(app).getPropertyValue("--color-bg").trim()),
    "dark canvas token",
  ).toBe("#0d131e");
  const findings: Array<{ area: string; size: string; kind: string; detail: string }> = [];

  for (const size of SIZES) {
    await app.evaluate(({ BrowserWindow }, s) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(s.w, s.h);
    }, size);
    await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.w, size.h]);

    for (const area of AREAS) {
      await page.evaluate((hash) => { window.location.hash = hash; }, area.hash);
      await expect(page.getByRole("heading", { name: area.title })).toBeVisible();
      await page.waitForTimeout(350);
      if (PRIMARY_AREAS.has(area.name)) await expect(page.locator(".mui-nav-item.is-active:visible").first()).toBeVisible();

      const issues = await page.evaluate(() => {
        const results: Array<{ kind: string; detail: string }> = [];
        const doc = document.documentElement;
        if (doc.scrollWidth > doc.clientWidth + 1) {
          results.push({ kind: "h-overflow", detail: `document scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}` });
        }
        const active = document.querySelector<HTMLElement>(".mui-nav-item.is-active");
        if (!active) results.push({ kind: "no-active-nav", detail: "no .is-active nav item" });
        const iconButtons = Array.from(document.querySelectorAll("button.mui-icon-btn")).filter((button) => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        for (const button of iconButtons) {
          if (!button.getAttribute("aria-label") && !button.getAttribute("title")) {
            results.push({ kind: "icon-btn-no-name", detail: (button.textContent || "").slice(0, 30) });
          }
        }
        const content = document.querySelector(".mui-content");
        if (!content) results.push({ kind: "no-content-shell", detail: "missing .mui-content" });
        return results;
      });

      for (const issue of issues) findings.push({ area: area.name, size: size.tag, ...issue });

      await page.screenshot({
        path: path.join(screenshotDir, `${area.name}-${size.tag}-palette-dark.png`),
        animations: "disabled",
      });
    }
  }

  console.log("UX00_FINDINGS", JSON.stringify(findings));
  expect(findings.filter((f) => f.kind === "h-overflow" || f.kind === "no-content-shell")).toEqual([]);
});

test("light theme preserves readable contrast across every product area", async () => {
  for (let index = 0; index < 3 && await page.locator("html").getAttribute("data-muxi-theme") !== "light"; index += 1) {
    await page.getByTestId("theme-toggle").click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
  expect(
    await page.locator(".mui-app").evaluate((app) => getComputedStyle(app).getPropertyValue("--color-bg").trim()),
    "light canvas token",
  ).toBe("#f1f4f8");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));

  for (const area of AREAS) {
    await page.evaluate((hash) => { window.location.hash = hash; }, area.hash);
    await expect(page.getByRole("heading", { name: area.title })).toBeVisible();
    await page.waitForTimeout(150);
    const contrast = await page.evaluate(() => {
      const app = document.querySelector<HTMLElement>(".mui-app");
      if (!app) throw new Error("missing .mui-app theme root");
      const style = getComputedStyle(app);
      const parse = (value: string) => {
        const normalized = value.trim();
        const rgb = normalized.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
        if (rgb) return rgb.slice(1, 4).map(Number).map((channel) => channel / 255);
        const hex = normalized.replace("#", "");
        if (/^[\da-f]{3}$/i.test(hex)) return hex.split("").map((channel) => parseInt(channel + channel, 16) / 255);
        if (!/^[\da-f]{6}$/i.test(hex)) throw new Error(`unsupported theme color: ${normalized}`);
        return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
      };
      const luminance = (value: string) => parse(value).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
      const ratio = (foreground: string, background: string) => {
        const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05);
      };
      const surface = style.getPropertyValue("--color-surface").trim();
      return {
        text: ratio(style.getPropertyValue("--color-text").trim(), style.getPropertyValue("--color-bg").trim()),
        muted: ratio(style.getPropertyValue("--color-text-muted").trim(), surface),
        production: ratio(style.getPropertyValue("--color-primary-soft").trim(), surface),
        agent: ratio(style.getPropertyValue("--color-agent-soft").trim(), surface),
      };
    });
    for (const [role, value] of Object.entries(contrast)) expect(value, `${area.name} ${role} contrast`).toBeGreaterThanOrEqual(4.5);
    const surfaceSelector = LIGHT_CONTENT_SURFACES[area.name];
    if (surfaceSelector) {
      await expect.poll(
        () => page.locator(surfaceSelector).first().evaluate((element) => getComputedStyle(element).backgroundImage),
        { message: `${area.name} light content surface` },
      ).toContain("rgb(245, 247, 251)");
    }
    const nestedSelector = LIGHT_NESTED_SURFACES[area.name];
    if (nestedSelector) {
      await expect.poll(
        () => page.locator(nestedSelector).first().evaluate((element) => getComputedStyle(element).backgroundColor),
        { message: `${area.name} light nested surface` },
      ).toBe("rgba(241, 245, 250, 0.86)");
    }
    if (area.name === "candidates") {
      await expect.poll(
        () => page.locator(".mui-player-shade + div").evaluate((element) => getComputedStyle(element).color),
        { message: "candidate timecode remains readable on the dark media overlay" },
      ).toBe("rgb(180, 192, 204)");
    }
    await page.screenshot({ path: path.join(screenshotDir, `${area.name}-1440x900-palette-light.png`), animations: "disabled" });
  }
});
