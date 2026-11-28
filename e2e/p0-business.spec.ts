import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let exportDir = "";
let dbPath = "";
let providerServer: http.Server;
let providerBaseUrl = "";
let projectId = "";
let providerId = "";
let renderSource = "";

async function launch(): Promise<void> {
  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
}

async function stubDirectory(target: string): Promise<void> {
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
  }, target);
}

// node:sqlite does not export SQLInputValue, so bound parameters are typed locally.
type SqlParam = null | number | bigint | string | NodeJS.ArrayBufferView;

function queryDb<T>(sql: string, ...params: SqlParam[]): T[] {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p0-e2e-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project");
  exportDir = path.join(tempRoot, "export");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, "nested"), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });

  for (const [name, color] of [["clip-a.mp4", "0x1a1a2e"], ["clip-b.mp4", "0x533483"]] as const) {
    const created = spawnSync("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", `color=c=${color}:s=320x180:d=2:r=25`,
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(projectRoot, name),
    ], { windowsHide: true, encoding: "utf8" });
    if (created.status !== 0) throw new Error(`生成测试视频失败: ${created.stderr}`);
  }
  fs.copyFileSync(path.join(projectRoot, "clip-b.mp4"), path.join(projectRoot, "nested", "clip-c.mp4"));
  fs.copyFileSync(path.join(projectRoot, "clip-a.mp4"), path.join(projectRoot, ".git", "ignored.mp4"));
  fs.writeFileSync(path.join(projectRoot, "notes.txt"), "not a video");

  providerServer = http.createServer((req, res) => {
    const url = new URL(req.url || "/", providerBaseUrl || "http://localhost");
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-test-1" }, { id: "gpt-test-2" }, { id: "gpt-test-3" }] }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as { model?: string };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          choices: [{ message: { content: `MUXI inference ok via ${body.model}` } }],
          usage: { prompt_tokens: 9, completion_tokens: 5 },
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => providerServer.listen(0, "127.0.0.1", resolve));
  providerBaseUrl = `http://127.0.0.1:${(providerServer.address() as AddressInfo).port}/v1`;

  dbPath = path.join(userData, "data", "muxi.db");
  await launch();
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  await new Promise<void>((resolve) => providerServer.close(() => resolve()));
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("creates a project, auto-scans the directory and restores state after restart", async () => {
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await stubDirectory(projectRoot);
  await page.getByRole("button", { name: "打开项目目录" }).click();
  await expect(page.getByText("这个目录还没有关联项目。可以点击「新建项目」，把该目录设为项目工作目录。")).toBeVisible();
  await page.getByRole("button", { name: "新建项目" }).click();
  await page.getByTestId("project-name").fill("E2E 扫描项目");
  await stubDirectory(projectRoot);
  await page.getByTestId("project-browse").click();
  await expect(page.getByTestId("project-root")).toHaveValue(projectRoot);
  await page.getByTestId("project-rights").check();
  await page.getByTestId("project-create-submit").click();

  await expect(page).toHaveURL(/\/assets$/);
  await expect(page.getByText("扫描完成")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("clip-a.mp4")).toBeVisible();
  await expect(page.getByText("clip-b.mp4")).toBeVisible();
  await expect(page.getByText("clip-c.mp4")).toBeVisible();
  await expect(page.getByText("ignored.mp4")).toHaveCount(0);

  const projects = queryDb<{ id: string }>("SELECT id FROM projects WHERE name = 'E2E 扫描项目'");
  projectId = projects[0].id;
  const assets = queryDb<{ source_path: string }>("SELECT source_path FROM assets WHERE project_id = ?", projectId);
  expect(assets).toHaveLength(3);
  expect(assets.every((asset) => !asset.source_path.includes(".git"))).toBe(true);

  await app.close();
  await launch();
  await expect(page.getByTestId("project-card").filter({ hasText: "E2E 扫描项目" })).toBeVisible();
  await page.getByTestId("project-card").filter({ hasText: "E2E 扫描项目" }).click();
  await expect(page.getByText("扫描完成")).toBeVisible();
  await expect(page.getByText("clip-a.mp4")).toBeVisible();
});

test("discovers models, tests connection and runs real inference with the selected model", async () => {
  await page.getByRole("link", { name: "设置" }).click();
  await page.getByRole("button", { name: "AI 模型接入" }).click();
  await page.getByRole("button", { name: "添加" }).click();
  await page.getByTestId("provider-name").fill("E2E Provider");
  await page.getByTestId("provider-base-url").fill(providerBaseUrl);
  await page.getByTestId("provider-model-id").fill("gpt-test-1");
  await page.getByTestId("provider-api-key").fill("test-key-e2e");
  await page.getByTestId("provider-save").click();

  providerId = queryDb<{ id: string }>("SELECT id FROM providers WHERE display_name = 'E2E Provider'")[0].id;
  await expect(page.getByTestId(`provider-row-${providerId}`)).toBeVisible();
  await page.getByRole("button", { name: "获取模型" }).click();
  await expect(page.getByText("已获取 3 个模型")).toBeVisible();

  await page.getByTestId(`provider-model-select-${providerId}`).selectOption("gpt-test-2");
  await page.getByTestId(`provider-test-model-${providerId}`).click();
  const result = page.getByTestId(`provider-model-result-${providerId}`);
  await expect(result).toContainText("推理成功");
  await expect(result).toContainText("gpt-test-2");
  await expect(result).toContainText("MUXI inference ok");

  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByTestId(`provider-connection-result-${providerId}`)).toContainText("通过");

  await page.getByTestId("role-provider-story_analysis").selectOption(providerId);
  await expect.poll(async () => page.getByTestId("role-model-select-story_analysis").locator("option").count()).toBeGreaterThan(1);
  await page.getByTestId("role-model-select-story_analysis").selectOption("gpt-test-2");
  await page.getByTestId("role-save-story_analysis").click();
  await expect(page.getByText("剧情分析 角色已保存")).toBeVisible();
});

test("exports an approved render to a chosen directory with a real export record", async () => {
  const clipId = "88888888-8888-4888-8888-888888888888";
  const jobId = "99999999-9999-4999-8999-999999999999";
  renderSource = path.join(tempRoot, "render.mp4");
  fs.copyFileSync(path.join(projectRoot, "clip-a.mp4"), renderSource);

  await app.close();
  const scanned = queryDb<{ id: string }>(
    "SELECT id FROM assets WHERE project_id = ? AND source_path LIKE '%clip-a.mp4'",
    projectId,
  );
  expect(scanned).toHaveLength(1);
  const assetId = scanned[0].id;

  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE assets SET availability_status = 'available' WHERE id = ?").run(assetId);
  db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES (?, ?, ?, 0, 2000)")
    .run(clipId, assetId, projectId);
  db.prepare("INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, ?, 'completed', 'done', 100)")
    .run(jobId, clipId, projectId, renderSource);
  db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES ('qa-e2e', ?, 'passed', '[]')").run(jobId);
  db.prepare("INSERT INTO approvals (id, render_job_id, decision, reason, qa_report_id) VALUES ('ap-e2e', ?, 'approved', 'E2E', 'qa-e2e')").run(jobId);
  db.close();

  await launch();
  await expect(page.getByTestId("project-card").filter({ hasText: "E2E 扫描项目" })).toBeVisible();
  await page.getByTestId("project-card").filter({ hasText: "E2E 扫描项目" }).click();
  await page.getByTestId("mode-pro").click();
  await page.getByRole("link", { name: "交付导出" }).click();
  await stubDirectory(exportDir);
  await page.getByTestId("export-choose-dir").click();
  await page.getByTestId("export-file-name").fill("e2e-export.mp4");
  await page.getByTestId("export-submit").click();
  await expect(page.getByTestId("export-notice")).toContainText("导出完成");

  const target = path.join(exportDir, "e2e-export.mp4");
  expect(fs.existsSync(target)).toBe(true);
  expect(fs.statSync(target).size).toBeGreaterThan(0);
  const records = queryDb<{ status: string; content_hash: string }>("SELECT status, content_hash FROM export_records WHERE project_id = ?", projectId);
  expect(records).toHaveLength(1);
  expect(records[0].status).toBe("exported");
  expect(records[0].content_hash).toMatch(/^[a-f0-9]{64}$/);
});
