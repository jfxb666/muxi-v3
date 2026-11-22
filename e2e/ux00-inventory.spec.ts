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
  { name: "projects", hash: "#/projects", title: "项目总览" },
  { name: "analysis", hash: `#/project/${PROJECT_ID}/analysis`, title: "AI 识别" },
  { name: "composition", hash: `#/project/${PROJECT_ID}/composition`, title: "组合编排" },
  { name: "candidates", hash: `#/project/${PROJECT_ID}/candidates`, title: "高光审核" },
  { name: "tasks", hash: `#/project/${PROJECT_ID}/tasks`, title: "任务中心" },
  { name: "settings", hash: "#/settings", title: "设置" },
  { name: "help", hash: "#/help", title: "帮助中心" },
];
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

test("captures 7 areas x 2 desktop sizes as the UX-00 visual baseline", async () => {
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
          if (!button.getAttribute("aria-label") && !button.title) {
            results.push({ kind: "icon-btn-no-name", detail: (button.textContent || "").slice(0, 30) });
          }
        }
        const content = document.querySelector(".mui-content");
        if (!content) results.push({ kind: "no-content-shell", detail: "missing .mui-content" });
        return results;
      });

      for (const issue of issues) findings.push({ area: area.name, size: size.tag, ...issue });

      await page.screenshot({
        path: path.join(screenshotDir, `${area.name}-${size.tag}-dark-before.png`),
        animations: "disabled",
      });
    }
  }

  console.log("UX00_FINDINGS", JSON.stringify(findings));
  expect(findings.filter((f) => f.kind === "h-overflow" || f.kind === "no-content-shell")).toEqual([]);
});
