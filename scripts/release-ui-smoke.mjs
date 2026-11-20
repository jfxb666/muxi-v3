import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { _electron: electron } = require("@playwright/test");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const exePath = path.resolve(process.argv.slice(2).find((arg) => arg.toLowerCase().endsWith(".exe")) || path.join(root, "out", "win-unpacked", "MUXI.exe"));

if (!fs.existsSync(exePath)) {
  console.error(`找不到可执行文件: ${exePath}`);
  process.exit(1);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-release-ui-smoke-"));
const userData = path.join(tempRoot, "userData");
let app;
const pageErrors = [];

try {
  app = await electron.launch({
    executablePath: exePath,
    args: ["--disable-gpu", "--disable-crashpad-reporter"],
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.waitForFunction(() => document.body.innerText.includes("MUXI"), null, { timeout: 20_000 });
  await page.waitForFunction(
    () => {
      const main = document.querySelector("main");
      return !!main && main.innerText.trim().length > 0;
    },
    null,
    { timeout: 20_000 }
  );
  await page.waitForFunction(
    () => {
      const main = document.querySelector("main");
      return !!main && !main.innerText.includes("检测中");
    },
    null,
    { timeout: 20_000 }
  );

  const mainText = await page.locator("main").innerText();
  const url = page.url();
  const ok = mainText.includes("项目总览") && mainText.includes("本地 ASR") && pageErrors.length === 0;
  console.log(JSON.stringify({
    ok,
    exePath,
    url,
    mainText: mainText.slice(0, 200),
    pageErrors,
  }, null, 2));
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
