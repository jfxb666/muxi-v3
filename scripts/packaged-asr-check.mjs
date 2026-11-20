import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { _electron: electron } = require("playwright");
const { DatabaseSync } = require("node:sqlite");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exePath = path.join(root, "out", "win-unpacked", "MUXI.exe");
const PROJECT_ID = "99999999-9999-4999-8999-999999999998";
const ASSET_ID = "22222222-2222-4222-8222-222222222223";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-packaged-asr-"));
const userData = path.join(tempRoot, "userData");
const dataDir = path.join(userData, "data");
const projectRoot = path.join(tempRoot, "project");
const mediaDir = path.join(tempRoot, "media");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(projectRoot, { recursive: true });
fs.mkdirSync(mediaDir, { recursive: true });

let app;
let result;

try {
  if (!fs.existsSync(exePath)) throw new Error(`找不到打包版: ${exePath}`);

  const wavPath = path.join(mediaDir, "speech.wav");
  const ps1Path = path.join(tempRoot, "tts.ps1");
  fs.writeFileSync(ps1Path, "\uFEFF" + [
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$s.SelectVoice('Microsoft Huihui Desktop')",
    "$s.Rate = 0",
    `$s.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}')`,
    "$s.Speak('这是打包版本的本地语音识别测试。')",
    "$s.Dispose()",
  ].join("\r\n"), "utf8");
  const tts = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1Path], {
    windowsHide: true,
    encoding: "utf8",
  });
  if (tts.status !== 0) throw new Error(`TTS 失败: ${tts.stderr || tts.stdout}`);

  const mediaPath = path.join(mediaDir, "speech.mp4");
  const generated = spawnSync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=320x180:d=6:r=25",
    "-i", wavPath,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mediaPath,
  ], { windowsHide: true, encoding: "utf8" });
  if (generated.status !== 0) throw new Error(`生成视频失败: ${generated.stderr}`);

  const dbPath = path.join(dataDir, "muxi.db");
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, '打包版 ASR 校验', ?, datetime('now'), '测试素材')"
  ).run(PROJECT_ID, projectRoot);
  db.prepare(
    `INSERT INTO assets (
       id, project_id, source_path, content_hash, duration_ms, width, height, fps,
       video_codec, audio_codec, has_audio, file_size_bytes, availability_status
     ) VALUES (?, ?, ?, 'packaged-asr-hash', 6100, 320, 180, 25, 'h264', 'aac', 1, 0, 'available')`
  ).run(ASSET_ID, PROJECT_ID, mediaPath);
  db.close();

  app = await electron.launch({
    executablePath: exePath,
    args: ["--disable-gpu", "--disable-crashpad-reporter"],
    cwd: path.dirname(exePath),
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.getByText("打包版 ASR 校验").click();
  await page.getByRole("link", { name: "AI 识别" }).click();

  const button = page.getByRole("button", { name: "本地转写" });
  await button.waitFor({ state: "visible", timeout: 20000 });
  await button.click();
  await page.getByText(/本地转写完成：/).waitFor({ state: "visible", timeout: 120000 });
  const pageText = await page.locator("main").innerText();

  const checkDb = new DatabaseSync(dbPath);
  const rows = checkDb.prepare(
    "SELECT kind, text, source FROM evidence WHERE asset_id = ? AND kind = 'transcript'"
  ).all(ASSET_ID);
  checkDb.close();

  result = {
    ok: rows.length > 0 && rows.some((row) => row.text.includes("打包版本")),
    transcriptCount: rows.length,
    uiShowsTranscript: pageText.includes("打包版本"),
    source: rows[0]?.source ?? null,
    sample: rows.map((row) => row.text).join(" ").slice(0, 120),
  };
} catch (err) {
  result = { ok: false, error: err instanceof Error ? err.message : String(err) };
} finally {
  await app?.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* keep locked files */ }
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
