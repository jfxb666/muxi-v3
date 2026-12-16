import { _electron as electron } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const outIdx = process.argv.indexOf("--out");
const outDir = path.resolve(
  repoRoot,
  outIdx !== -1 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : "tmp-verify-proof",
);
fs.mkdirSync(outDir, { recursive: true });

const packagedDir = process.env.MUXI_PACKAGED_DIR || "out-ci";
const exePath = path.resolve(repoRoot, packagedDir, "win-unpacked", "MUXI.exe");
if (!fs.existsSync(exePath)) {
  console.error(`Missing packaged app: ${exePath}`);
  process.exit(1);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-verify-proof-"));
const userDataDir = path.join(tempDir, "userData");
const draftsRoot = path.join(tempDir, "JianyingPro Drafts");
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(draftsRoot, { recursive: true });

const cleanEnv = {
  SystemRoot: process.env.SystemRoot || "C:\\Windows",
  WINDIR: process.env.WINDIR || "C:\\Windows",
  TEMP: tempDir,
  TMP: tempDir,
  USERPROFILE: tempDir,
  LOCALAPPDATA: path.join(tempDir, "LocalAppData"),
  APPDATA: path.join(tempDir, "AppData"),
  PATH: "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
  MUXI_USER_DATA_DIR: userDataDir,
};

const captured = [];
const app = await electron.launch({
  executablePath: exePath,
  args: ["--disable-gpu", "--disable-crashpad-reporter"],
  env: cleanEnv,
});

try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1320, height: 880 });
  await page.getByText("内置媒体引擎就绪").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);

  const snap = async (fileName, featureId) => {
    const p = path.join(outDir, fileName);
    await page.screenshot({ path: p });
    captured.push({ file: fileName, featureId, sizeBytes: fs.statSync(p).size });
  };

  await snap("01-step1-empty-light.png", "step1-inputs-and-switches");

  await page.getByRole("button", { name: /一键填入演示短剧素材/ }).click();
  await page.getByText(/已识别 4 集/).waitFor({ timeout: 45_000 });
  await page.getByText(/外圈 10px 透明度 = 0（零黑边）/).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await snap("02-step1-ready-light.png", "step1-inputs-and-switches");

  await page.getByRole("button", { name: /^设置$/ }).click();
  await page.waitForTimeout(350);
  await snap("03-settings-sheet-light.png", "settings-ai-model-probe");
  await page.getByRole("button", { name: "关闭弹窗" }).click();
  await page.waitForTimeout(250);

  await page.getByRole("button", { name: /一键智能排片/ }).click();
  await page.getByText(/《演示短剧_婚礼换新娘》· 4 条排片方案/).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(450);
  await snap("04-step2-review-light.png", "step2-review-audio-and-variants");

  await page.getByRole("button", { name: "深色外观" }).click();
  await page.waitForTimeout(350);
  await snap("05-step2-review-dark.png", "step2-review-audio-and-variants");

  await page.getByRole("button", { name: "二次元黄昏星海主题" }).click();
  await page.waitForTimeout(400);
  await snap("08-step2-review-anime.png", "step2-review-audio-and-variants");

  await page.getByRole("button", { name: "浅色外观" }).click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: /下一步：导入剪映草稿/ }).click();
  await page.locator("input.font-mono").first().fill(draftsRoot);
  await page.getByRole("button", { name: /立即写入剪映草稿/ }).click();
  await page.getByText(/草稿生成成功！4 条时间线/).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(350);
  await snap("06-step3-deliver-light.png", "step3-jianying-draft-delivery");

  await page.getByRole("tab", { name: /1\. 放入素材/ }).click();
  await page.getByRole("button", { name: "深色外观" }).click();
  await page.waitForTimeout(350);
  await snap("07-step1-ready-dark.png", "step1-inputs-and-switches");

  await page.getByRole("button", { name: "二次元黄昏星海主题" }).click();
  await page.waitForTimeout(400);
  await snap("09-step1-ready-anime.png", "step1-inputs-and-switches");

  const summary = {
    verifiedAt: new Date().toISOString(),
    executablePath: exePath,
    isolatedDraftsCreated: fs.readdirSync(draftsRoot),
    captured,
  };
  fs.writeFileSync(path.join(outDir, "proof-summary.json"), JSON.stringify(summary, null, 2));
  console.log(`VERIFY_MUXI_PROOF_OK: ${outDir} (${captured.length} screenshots)`);
} finally {
  await app.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore Windows file lock lag
  }
}
