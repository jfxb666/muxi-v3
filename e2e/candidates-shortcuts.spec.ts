import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("candidates-shortcuts", path.join(root, "docs", "b02-screenshots"));

const PROJECT_ID = "dddddddd-4444-4444-8444-444444444444";
const ASSET_A = "eeeeeeee-1111-4111-8111-111111111111";
const ASSET_B = "eeeeeeee-2222-4222-8222-222222222222";
const CANDIDATE_ONE = "ffffffff-1111-4111-8111-111111111111";
const CANDIDATE_TWO = "ffffffff-2222-4222-8222-222222222222";
const CANDIDATE_THREE = "ffffffff-3333-4333-8333-333333333333";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let dbPath = "";

const pageErrors: string[] = [];

function runFfmpeg(args: string[]): void {
  const result = spawnSync("ffmpeg", args, { windowsHide: true, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`FFmpeg 生成样片失败: ${result.stderr}`);
}

function generateClip(outputPath: string, label: string): void {
  runFfmpeg([
    "-y", "-v", "error",
    "-f", "lavfi", "-i", `mandelbrot=s=640x360:r=25:start_scale=1.4:end_scale=0.1:maxiter=120`,
    "-f", "lavfi", "-i", "sine=frequency=220:duration=8:sample_rate=48000",
    "-t", "8",
    "-vf", `drawtext=fontfile='C\\:/Windows/Fonts/msyhbd.ttc':text='${label}':fontcolor=white:fontsize=36:x=(w-text_w)/2:y=h*0.7:box=1:boxcolor=black@0.38:boxborderw=16`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", outputPath,
  ]);
}

function seedDatabase(): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(PROJECT_ID, "快捷键验收项目", projectRoot);

    const mediaA = path.join(projectRoot, "快捷键-A.mp4");
    const mediaB = path.join(projectRoot, "快捷键-B.mp4");
    generateClip(mediaA, "A");
    generateClip(mediaB, "B");

    const insertAsset = db.prepare(
      `INSERT INTO assets (
         id, project_id, source_path, content_hash, duration_ms, width, height, fps,
         video_codec, audio_codec, has_audio, file_size_bytes, availability_status,
         thumbnail_path, last_scanned_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 8000, 640, 360, 25, 'h264', 'aac', 1, ?, 'available', NULL, datetime('now'), datetime('now'), datetime('now'))`
    );
    insertAsset.run(ASSET_A, PROJECT_ID, mediaA, "", fs.statSync(mediaA).size);
    insertAsset.run(ASSET_B, PROJECT_ID, mediaB, "", fs.statSync(mediaB).size);

    const insertCandidate = db.prepare(
      `INSERT INTO candidates (
         id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
         confidence, source, review_status, evidence_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', 'high', 'ai', 'pending', 'verified', datetime('now'), datetime('now'))`
    );
    insertCandidate.run(CANDIDATE_ONE, ASSET_A, PROJECT_ID, 200, 3200, "候选一：开场停顿");
    insertCandidate.run(CANDIDATE_TWO, ASSET_B, PROJECT_ID, 800, 4200, "候选二：告白前的沉默");
    insertCandidate.run(CANDIDATE_THREE, ASSET_A, PROJECT_ID, 3400, 6000, "候选三：回头情绪钩子");
  } finally {
    db.close();
  }
}

async function videoState(): Promise<{ paused: boolean; found: boolean }> {
  return page.evaluate(() => {
    const video = document.querySelector(".mui-player video");
    if (!video) return { paused: true, found: false };
    return { paused: (video as HTMLVideoElement).paused, found: true };
  });
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-candidate-shortcuts-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project-root");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(projectRoot);
  dbPath = path.join(userData, "data", "muxi.db");
  seedDatabase();
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => { window.location.hash = `#/project/${"dddddddd-4444-4444-8444-444444444444"}/candidates`; });
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  await expect(page.getByText("1/3", { exact: true })).toBeVisible();
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("arrow keys move through candidates within bounds", async () => {
  // 默认选中第一条；→ 到第二条、第三条，再按 → 停留在最后一条（不越界）。
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("2/3", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("3/3", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("3/3", { exact: true })).toBeVisible();

  // ← 回退到第一条；再按 ← 停留在第一条。
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("2/3", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("1/3", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("1/3", { exact: true })).toBeVisible();
  await expect(page.getByTestId("candidate-shortcut-hint")).toBeVisible();
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "01-candidates-default-1440x900.png"), animations: "disabled" });
});

test("space toggles playback of the real video element", async () => {
  // 切换候选后加载即暂停。
  await expect.poll(videoState).toEqual({ paused: true, found: true });
  await page.keyboard.press(" ");
  await expect.poll(videoState).toEqual({ paused: false, found: true });
  await page.keyboard.press(" ");
  await expect.poll(videoState).toEqual({ paused: true, found: true });
});

test("typing spaces in inputs is not intercepted", async () => {
  // 打开区间编辑（包含数字输入框），聚焦输入框后输入含空格内容，播放状态不变。
  await expect.poll(videoState).toEqual({ paused: true, found: true });
  await page.getByRole("button", { name: /修改入点 \/ 出点/ }).click();
  const numberInput = page.locator('input[type="number"]').first();
  await numberInput.focus();
  await expect(numberInput).toBeFocused();
  const before = await videoState();
  await page.keyboard.type("123.4 567.8");
  await expect.poll(videoState).toEqual(before);
  await expect(numberInput).toBeFocused();
  // 清理焦点到中性位置（编辑态随下一次候选切换自动复位）。
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
});

test("space on a focused button keeps native activation instead of toggling play", async () => {
  await expect.poll(videoState).toEqual({ paused: true, found: true });
  // 聚焦"下一条候选"按钮并按 Space：应触发按钮（导航到 2/3），而不是切换播放。
  await page.getByRole("button", { name: "下一条候选" }).focus();
  await page.keyboard.press(" ");
  await expect(page.getByText("2/3", { exact: true })).toBeVisible();
  await expect.poll(videoState).toEqual({ paused: true, found: true });
});

test("shortcuts stop working after leaving the candidates page", async () => {
  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  const projectsHeadingCount = await page.getByRole("heading", { name: "项目总览" }).count();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press(" ");
  // 无监听：页面保持项目总览，不产生渲染错误。
  await expect(page.getByRole("heading", { name: "项目总览" })).toHaveCount(projectsHeadingCount);
  expect(pageErrors).toEqual([]);
});

test("candidates page stays usable at 640x800 with the shortcut hint", async () => {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/project/${PROJECT_ID}/candidates`);
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  await expect(page.getByText("1/3", { exact: true })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(640, 800);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([640, 800]);
  await page.screenshot({ path: path.join(screenshotDir, "02-candidates-640x800.png"), animations: "disabled" });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(0, 0);
    win?.setContentSize(1440, 900);
  });
});
