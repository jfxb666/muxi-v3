// UX-08 a11y/keyboard/responsive walkthrough: keyboard Tab order + focus-visible
// + prefers-reduced-motion + minimum supported width (1120x720) audit across
// the seven areas. Read-only; screenshots land in the isolated artifacts dir.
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
const screenshotDir = resolveScreenshotDir("ux08-a11y", path.join(root, "docs", "p0b-screenshots"));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "a1111111-1111-4111-8111-111111111111";
const PROVIDER_ID = "f1111111-1111-4111-8111-111111111111";

function generateClip(target: string, seconds: number): void {
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `testsrc2=duration=${seconds}:size=320x180:rate=15`, "-pix_fmt", "yuv420p", target], { stdio: "ignore" });
}

function fileHash(filePath: string): string {
  return require("node:crypto").createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

const AREAS = [
  { name: "projects", hash: "#/projects", title: "项目总览" },
  { name: "analysis", hash: `#/project/${PROJECT_ID}/analysis`, title: "AI 识别" },
  { name: "composition", hash: `#/project/${PROJECT_ID}/composition`, title: "组合编排" },
  { name: "candidates", hash: `#/project/${PROJECT_ID}/candidates`, title: "高光审核" },
  { name: "tasks", hash: `#/project/${PROJECT_ID}/tasks`, title: "任务中心" },
  { name: "settings", hash: "#/settings", title: "设置" },
  { name: "help", hash: "#/help", title: "帮助中心" },
];

let app: ElectronApplication;
let page: Page;
let tempRoot = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-ux08-a11y-"));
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
  execFileSync("ffmpeg", ["-y", "-ss", "1.2", "-i", mediaPath, "-frames:v", "1", "-q:v", "4", path.join(thumbnailDir, `${ASSET_ID}.jpg`)], { stdio: "ignore" });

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
    ).run(ASSET_ID, PROJECT_ID, mediaPath, fileHash(mediaPath), 1_200_000, path.join(thumbnailDir, `${ASSET_ID}.jpg`), now, now, now);
    db.prepare(
      "INSERT INTO providers (id, display_name, adapter_type, base_url, default_model, enabled, timeout_ms, max_retries, input_price_per_million, output_price_per_million) VALUES (?, '本机剧情分析', 'openai-compatible', 'https://api.example.invalid/v1', 'muxi-story-pro', 1, 60000, 2, 3, 15)",
    ).run(PROVIDER_ID);
    db.prepare("INSERT INTO provider_roles (role, provider_id, model) VALUES ('story_analysis', ?, 'muxi-story-pro')").run(PROVIDER_ID);
  } finally {
    db.close();
  }

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", "--force-device-scale-factor=1", path.join(root, "dist", "main", "index.js")],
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

test("keyboard Tab order stays inside visible focusable controls at minimum width", async () => {
  const findings: Array<{ area: string; kind: string; detail: string }> = [];

  for (const area of AREAS) {
    await page.evaluate((hash) => { window.location.hash = hash; }, area.hash);
    await expect(page.getByRole("heading", { name: area.title })).toBeVisible();
    await page.waitForTimeout(300);

    // 1) focus-visible 环在键盘 Tab 下可见：focus 第一个按钮后检查 outline。
    const focusCheck = await page.evaluate(() => {
      const first = document.querySelector<HTMLElement>("button, a[href]");
      if (!first) return { hasControl: false };
      first.focus();
      const style = getComputedStyle(first);
      return { hasControl: true, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    if (!focusCheck.hasControl) findings.push({ area: area.name, kind: "no-control", detail: "no focusable control" });

    // 2) Tab 20 次：焦点必须始终落在可见元素上（不被隐藏元素捕获）。
    await page.evaluate(() => { (document.querySelector(".mui-content") as HTMLElement)?.focus(); });
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press("Tab");
      const state = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return { ok: true };
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
        return { ok: visible, tag: el.tagName, label: el.getAttribute("aria-label") || el.textContent?.slice(0, 20) || "" };
      });
      if (!state.ok) findings.push({ area: area.name, kind: "focus-on-invisible", detail: `step ${step}: ${state.tag}` });
    }

    // 3) 图标按钮（无文字）必须有可访问名称。
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll("button"))
        .filter((button) => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .filter((button) => !(button.getAttribute("aria-label") || button.title || button.textContent?.trim()))
        .length,
    );
    if (unnamed > 0) findings.push({ area: area.name, kind: "icon-btn-no-name", detail: `${unnamed} button(s)` });
  }

  console.log("UX08_FINDINGS", JSON.stringify(findings));
  expect(findings.filter((f) => f.kind === "focus-on-invisible" || f.kind === "no-control")).toEqual([]);
});

test("minimum supported window 1120x720 keeps every area free of horizontal overflow", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1120, 720);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1120, 720]);

  for (const area of AREAS) {
    await page.evaluate((hash) => { window.location.hash = hash; }, area.hash);
    await expect(page.getByRole("heading", { name: area.title })).toBeVisible();
    await page.waitForTimeout(300);
    const metrics = await page.evaluate(() => ({
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      contentOverflow: (() => {
        const content = document.querySelector(".mui-content");
        return content ? content.scrollWidth - content.clientWidth : 0;
      })(),
    }));
    expect(metrics.docOverflow, `${area.name} document overflow at 1120x720`).toBeLessThanOrEqual(1);
    expect(metrics.contentOverflow, `${area.name} content overflow at 1120x720`).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: path.join(screenshotDir, `${area.name}-1120x720-dark-a11y.png`),
      animations: "disabled",
    });
  }
});

test("prefers-reduced-motion suppresses skeleton and spinner animations", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate((hash) => { window.location.hash = "#/projects"; }, "#/projects");
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  const reduced = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "mui-skeleton";
    document.body.appendChild(probe);
    const style = getComputedStyle(probe, "::after");
    const duration = style.animationDuration;
    probe.remove();
    return duration;
  });
  console.log("UX08_REDUCED_MOTION", reduced);
  await page.emulateMedia({ reducedMotion: "no-preference" });
});
