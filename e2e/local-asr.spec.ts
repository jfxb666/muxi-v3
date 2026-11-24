import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const PROJECT_ID = "99999999-9999-4999-8999-999999999997";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let dbPath = "";
let ready = false;

function seedProject(projectRoot: string, mediaPath: string): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, 'E2E 本地ASR项目', ?, datetime('now'), '测试素材')"
  ).run(PROJECT_ID, projectRoot);
  db.prepare(
    `INSERT INTO assets (
       id, project_id, source_path, content_hash, duration_ms, width, height, fps,
       video_codec, audio_codec, has_audio, file_size_bytes, availability_status
     ) VALUES (?, ?, ?, 'asr-hash', 10230, 320, 180, 25, 'h264', 'aac', 1, 0, 'available')`
  ).run(ASSET_ID, PROJECT_ID, mediaPath);
  db.close();
}

test.beforeAll(async () => {
  const whisperRoot = path.join(root, "resources", "whisper");
  const cli = path.join(whisperRoot, "bin", "Release", "whisper-cli.exe");
  const model = path.join(whisperRoot, "ggml-base.bin");
  if (!fs.existsSync(cli) || !fs.existsSync(model)) return;

  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-asr-e2e-"));
  const userData = path.join(tempRoot, "userData");
  const dataDir = path.join(userData, "data");
  const projectRoot = path.join(tempRoot, "project");
  const mediaDir = path.join(tempRoot, "media");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });

  const wavPath = path.join(mediaDir, "speech.wav");
  const ps1Path = path.join(tempRoot, "tts.ps1");
  fs.writeFileSync(ps1Path, "\uFEFF" + [
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$s.SelectVoice('Microsoft Huihui Desktop')",
    "$s.Rate = 0",
    `$s.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}')`,
    "$s.Speak('这是一个本地语音识别测试。今天下午三点，我们在咖啡馆见面，讨论新的短剧方案。')",
    "$s.Dispose()",
  ].join("\r\n"), "utf8");
  const tts = spawnSync("powershell.exe", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1Path,
  ], { windowsHide: true, encoding: "utf8" });
  if (tts.status !== 0) throw new Error(`生成中文 TTS 失败: ${tts.stderr || tts.stdout}`);

  const mediaPath = path.join(mediaDir, "speech.mp4");
  const generated = spawnSync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=320x180:d=10.3:r=25",
    "-i", wavPath,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mediaPath,
  ], { windowsHide: true, encoding: "utf8" });
  if (generated.status !== 0) throw new Error(`生成 ASR 测试视频失败: ${generated.stderr}`);

  dbPath = path.join(dataDir, "muxi.db");
  seedProject(projectRoot, mediaPath);

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  ready = true;
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("transcribes real Chinese speech locally and persists timed evidence", async () => {
  test.skip(!ready, "本机缺少 whisper.cpp、base 模型或中文 TTS，跳过真实 ASR E2E");

  await expect(page.getByText("MUXI").first()).toBeVisible();
  await page.getByTestId("project-card").filter({ hasText: "E2E 本地ASR项目" }).click();
  await page.getByTestId("mode-pro").click();
  await page.getByRole("link", { name: "内容理解" }).click();

  const transcribeButton = page.getByRole("button", { name: "本地转写" });
  await expect(transcribeButton).toBeEnabled({ timeout: 15_000 });
  await transcribeButton.click();

  await expect(page.getByText(/本地转写完成：/)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/这是一个本地语音识别测试/)).toBeVisible();

  const db = new DatabaseSync(dbPath);
  const rows = db.prepare(
    "SELECT kind, start_ms, end_ms, text, source FROM evidence WHERE asset_id = ? AND kind = 'transcript' ORDER BY start_ms"
  ).all(ASSET_ID) as Array<{ kind: string; start_ms: number; end_ms: number; text: string; source: string }>;
  db.close();

  expect(rows.length).toBeGreaterThan(0);
  expect(rows[0]).toMatchObject({ kind: "transcript", start_ms: 0, source: "whisper.cpp" });
  expect(rows.some((row) => row.text.includes("本地语音识别"))).toBe(true);
  expect(rows.every((row) => row.end_ms > row.start_ms)).toBe(true);
});
