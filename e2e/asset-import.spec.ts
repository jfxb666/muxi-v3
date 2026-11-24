import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

const PROJECT_ID = "99999999-9999-4999-8999-999999999998";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let mediaPath = "";
let copyPath = "";
let brokenPath = "";
let movedPath = "";

function seedProject(dbPath: string, projectRoot: string): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, 'E2E 导入项目', ?, datetime('now'), '测试素材')"
  ).run(PROJECT_ID, projectRoot);
  db.close();
}

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-import-e2e-"));
  const userData = path.join(tempRoot, "userData");
  const dbDir = path.join(userData, "data");
  const projectRoot = path.join(tempRoot, "project");
  const mediaDir = path.join(tempRoot, "media");
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });

  mediaPath = path.join(mediaDir, "sample.mp4");
  const generated = spawnSync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=320x180:d=4:r=25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mediaPath,
  ], { windowsHide: true, encoding: "utf8" });
  if (generated.status !== 0) throw new Error(`生成测试视频失败: ${generated.stderr}`);

  copyPath = path.join(mediaDir, "sample-copy.mp4");
  fs.copyFileSync(mediaPath, copyPath);
  brokenPath = path.join(mediaDir, "broken.mp4");
  fs.writeFileSync(brokenPath, fs.readFileSync(mediaPath).subarray(0, 1024));
  movedPath = mediaPath + ".moved";

  fs.mkdirSync(dbDir, { recursive: true });
  seedProject(path.join(dbDir, "muxi.db"), projectRoot);

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

async function stubFileDialog(filePath: string): Promise<void> {
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
  }, filePath);
}

test("imports real media through the file picker, flags duplicates and missing files", async () => {
  await expect(page.getByText("MUXI").first()).toBeVisible();
  await page.getByTestId("project-card").filter({ hasText: "E2E 导入项目" }).click();
  await expect(page).toHaveURL(/\/project\/[^/]+\/assets/);
  await expect(page.getByText("素材库为空")).toBeVisible();
  await page.getByTitle("列表视图").click();

  await stubFileDialog(mediaPath);
  await page.getByRole("button", { name: "导入视频" }).click();

  const firstRow = page.getByRole("row", { name: /sample\.mp4/ });
  await expect(firstRow).toBeVisible();
  await expect(firstRow.getByText("0:04")).toBeVisible();
  await expect(firstRow.getByText("320×180")).toBeVisible();
  await expect(firstRow.getByText("25.0 fps")).toBeVisible();
  await expect(firstRow.getByText(/h264/)).toBeVisible();
  await expect(firstRow.getByText("可用")).toBeVisible();

  await stubFileDialog(copyPath);
  await page.getByRole("button", { name: "导入视频" }).click();
  await expect(page.getByText(/检测到 1 个内容相同的素材/)).toBeVisible();
  await expect(page.getByRole("row", { name: /sample-copy\.mp4/ })).toBeVisible();

  await stubFileDialog(brokenPath);
  await page.getByRole("button", { name: "导入视频" }).click();
  const brokenRow = page.getByRole("row", { name: /broken\.mp4/ });
  await expect(brokenRow.getByText("探测失败")).toBeVisible();

  fs.renameSync(mediaPath, movedPath);
  await firstRow.getByTitle("重新检查文件").click();
  await expect(firstRow.getByText("文件缺失")).toBeVisible();

  fs.renameSync(movedPath, mediaPath);
  await firstRow.getByTitle("重新检查文件").click();
  await expect(firstRow.getByText("可用")).toBeVisible();
});
