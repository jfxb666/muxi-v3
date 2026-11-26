import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);

const PROJECT_A = "a1111111-1111-4111-8111-111111111111";
const PROJECT_B = "b2222222-2222-4222-8222-222222222222";
const RUN_A = "c3333333-3333-4333-8333-333333333333";
const RUN_B = "d4444444-4444-4444-8444-444444444444";
const STAGE_ROW_A = "e5555555-5555-4555-8555-555555555555";
const STAGE_ROW_B = "f6666666-6666-4666-8666-666666666666";
const ASSET_A = "a1aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ASSET_B = "b1aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIP_A = "a2aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIP_B = "b2aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEGACY_JOB_B = "b9aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let dbPath = "";

interface RenderResult {
  status: string;
  outputPath: string;
  qaStatus: string | null;
  clipStatus: string;
}

function readRenderResult(jobId: string): RenderResult | null {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(
      `SELECT r.status, r.output_path, q.overall_status AS qa_status, c.status AS clip_status
       FROM render_jobs r
       JOIN clips c ON c.id = r.clip_id
       LEFT JOIN qa_reports q ON q.render_job_id = r.id
       WHERE r.id = ?`
    ).get(jobId) as { status: string; output_path: string; qa_status: string | null; clip_status: string } | undefined;
    return row ? { status: row.status, outputPath: row.output_path, qaStatus: row.qa_status, clipStatus: row.clip_status } : null;
  } finally {
    db.close();
  }
}

async function waitForRenderResult(jobId: string): Promise<RenderResult> {
  const deadline = Date.now() + 30_000;
  let result = readRenderResult(jobId);
  while (Date.now() < deadline) {
    result = readRenderResult(jobId);
    if (result && ["completed", "qa_failed", "failed", "cancelled", "paused"].includes(result.status)) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`渲染任务未在期限内结束: ${JSON.stringify(result)}`);
}

function verifyDecodableOutput(outputPath: string): void {
  expect(fs.statSync(outputPath).size).toBeGreaterThan(0);
  const decoded = spawnSync("ffmpeg", ["-v", "error", "-i", outputPath, "-f", "null", "-"], {
    windowsHide: true,
    encoding: "utf8",
  });
  expect(decoded.status, decoded.stderr).toBe(0);
}

function seedDatabase(dbPath: string, projectRootA: string, projectRootB: string): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  const definition = JSON.stringify({ stages: [] });
  for (const [projectId, name, rootPath] of [
    [PROJECT_A, "项目A", projectRootA],
    [PROJECT_B, "项目B", projectRootB],
  ] as const) {
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope) VALUES (?, ?, ?, datetime('now'), '测试素材')"
    ).run(projectId, name, rootPath);
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio) VALUES (?, ?, ?, 4000, 320, 180, 25, 1)"
    ).run(projectId === PROJECT_A ? ASSET_A : ASSET_B, projectId, path.join(rootPath, "sample.mp4"));
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, ?, 200, 1200)"
    ).run(projectId === PROJECT_A ? CLIP_A : CLIP_B, projectId === PROJECT_A ? ASSET_A : ASSET_B, projectId, projectId === PROJECT_A ? "片段A" : "片段B");
  }
  for (const [runId, projectId, stageRowId, title] of [
    [RUN_A, PROJECT_A, STAGE_ROW_A, "运行A"],
    [RUN_B, PROJECT_B, STAGE_ROW_B, "运行B"],
  ] as const) {
    db.prepare(
      `INSERT INTO workflow_runs (id, project_id, workflow_id, workflow_version, title, status, definition_json, current_stage_id)
       VALUES (?, ?, 'short-drama.batch-edit', 'v0.3.0', ?, 'running', ?, NULL)`
    ).run(runId, projectId, title, definition);
    db.prepare(
      `INSERT INTO workflow_stages (id, run_id, stage_id, title, stage_order, status, definition_json, attempt)
       VALUES (?, ?, 'draft-build', '组合求解', 0, 'completed', '{}', 1)`
    ).run(stageRowId, runId);
  }
  // 项目B 的历史任务：没有任何 workflow 关联，应显示为"历史任务"。
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent)
     VALUES (?, ?, ?, 'C:/tmp/legacy-b.mp4', '{}', 'completed', 'done', 100)`
  ).run(LEGACY_JOB_B, CLIP_B, PROJECT_B);
  db.close();
}

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-link-e2e-"));
  const userData = path.join(tempRoot, "userData");
  const dbDir = path.join(userData, "data");
  const projectRootA = path.join(tempRoot, "project-a");
  const projectRootB = path.join(tempRoot, "project-b");
  fs.mkdirSync(projectRootA, { recursive: true });
  fs.mkdirSync(projectRootB, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });
  for (const projectRoot of [projectRootA, projectRootB]) {
    const generated = spawnSync("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc2=duration=4:size=320x180:rate=25",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(projectRoot, "sample.mp4"),
    ], { windowsHide: true, encoding: "utf8" });
    if (generated.status !== 0) throw new Error(`生成测试视频失败: ${generated.stderr}`);
  }
  dbPath = path.join(dbDir, "muxi.db");
  seedDatabase(dbPath, projectRootA, projectRootB);

  app = await electron.launch({
    args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("workflow stage links to real render jobs across IPC, task center and UI", async () => {
  test.setTimeout(60_000);
  const created = await page.evaluate(async ({ projectId, clipId, runId }) => {
    const api = (window as unknown as { muxi: {
      batches: { startRender: (input: unknown) => Promise<{ ok: boolean; data?: { id: string }; error?: string }> };
      render: { start: (input: unknown) => Promise<{ ok: boolean; data?: { id: string }; error?: string }> };
      clips: { list: (input: unknown) => Promise<{ ok: boolean; data?: Array<{ id: string; status: string }>; error?: string }> };
      workflows: { stageRenderJobs: (input: unknown) => Promise<{ ok: boolean; data?: unknown[]; error?: string }> };
      tasks: { detail: (input: unknown) => Promise<{ ok: boolean; data?: { workflowLink: { workflowRunId: string; stageKey: string; run: { title: string } } | null }; error?: string }> };
    } }).muxi;
    const first = await api.render.start({ clipId, workflow: { runId, stageId: "draft-build", idempotencyKey: "e2e-key-1" } });
    const duplicate = await api.render.start({ clipId, workflow: { runId, stageId: "draft-build", idempotencyKey: "e2e-key-1" } });
    const deadline = Date.now() + 15_000;
    let clipStatus = "";
    let clipFound = false;
    let clipListError: string | null = null;
    do {
      const current = await api.clips.list({ projectId });
      clipListError = current.error ?? null;
      const clip = current.data?.find((item) => item.id === clipId);
      clipFound = Boolean(clip);
      clipStatus = clip?.status ?? "";
      if (clipFound && clipStatus !== "rendering") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    const second = await api.render.start({ clipId, workflow: { runId, stageId: "draft-build", idempotencyKey: "e2e-key-2" } });
    const linked = await api.workflows.stageRenderJobs({ projectId, runId });
    const filtered = await api.workflows.stageRenderJobs({ projectId, runId, stageId: "draft-build" });
    const otherStage = await api.workflows.stageRenderJobs({ projectId, runId, stageId: "human-review" });
    const detail = await api.tasks.detail({ taskId: first.data?.id ?? "" });
    return {
      firstId: first.data?.id ?? null,
      firstError: first.error ?? null,
      duplicateId: duplicate.data?.id ?? null,
      duplicateError: duplicate.error ?? null,
      clipStatus,
      clipFound,
      clipListError,
      secondId: second.data?.id ?? null,
      secondError: second.error ?? null,
      linkedCount: linked.data?.length ?? -1,
      linkedError: linked.error ?? null,
      filteredCount: filtered.data?.length ?? -1,
      otherStageCount: otherStage.data?.length ?? -1,
      linkRunId: detail.data?.workflowLink?.workflowRunId ?? null,
      linkStageKey: detail.data?.workflowLink?.stageKey ?? null,
      linkRunTitle: detail.data?.workflowLink?.run.title ?? null,
    };
  }, { projectId: PROJECT_A, clipId: CLIP_A, runId: RUN_A });

  expect(created.firstError).toBeNull();
  expect(created.firstId).toBeTruthy();
  // 幂等重复提交：同 run+stage+幂等键返回同一任务，不重复创建。
  expect(created.duplicateError).toBeNull();
  expect(created.duplicateId).toBe(created.firstId);
  expect(created.clipListError).toBeNull();
  expect(created.clipFound).toBe(true);
  expect(created.clipStatus).not.toBe("rendering");
  // 不同幂等键是新任务。
  expect(created.secondError).toBeNull();
  expect(created.secondId).toBeTruthy();
  expect(created.secondId).not.toBe(created.firstId);
  await Promise.all([
    waitForRenderResult(created.firstId!),
    waitForRenderResult(created.secondId!),
  ]);
  const firstRender = readRenderResult(created.firstId!)!;
  const secondRender = readRenderResult(created.secondId!)!;
  expect(firstRender.status).toBe("completed");
  expect(firstRender.qaStatus).toBe("passed");
  expect(firstRender.clipStatus).toBe("rendered");
  expect(secondRender.status).toBe("completed");
  expect(secondRender.qaStatus).toBe("passed");
  expect(secondRender.clipStatus).toBe("rendered");
  verifyDecodableOutput(firstRender.outputPath);
  verifyDecodableOutput(secondRender.outputPath);
  // 双向查询：run → jobs；stage 过滤；无关节段为空。
  expect(created.linkedError).toBeNull();
  expect(created.linkedCount).toBe(2);
  expect(created.filteredCount).toBe(2);
  expect(created.otherStageCount).toBe(0);
  // Task Center 反查：job → 来源 run/stage。
  expect(created.linkRunId).toBe(RUN_A);
  expect(created.linkStageKey).toBe("draft-build");
  expect(created.linkRunTitle).toBe("运行A");

  // 项目隔离：B 的迟到/跨项目查询不能拿到 A 的任务。
  const isolated = await page.evaluate(async ({ projectIdB, runA, clipB }) => {
    const api = (window as unknown as { muxi: {
      render: { start: (input: unknown) => Promise<{ ok: boolean; data?: { id: string }; error?: string }> };
      workflows: { stageRenderJobs: (input: unknown) => Promise<{ ok: boolean; data?: unknown[]; error?: string }> };
      tasks: { detail: (input: unknown) => Promise<{ ok: boolean; data?: { workflowLink: unknown } | null; error?: string }> };
    } }).muxi;
    const crossProjectStart = await api.render.start({ clipId: clipB, workflow: { runId: runA, stageId: "draft-build", idempotencyKey: "e2e-key-1" } });
    const jobsFromB = await api.workflows.stageRenderJobs({ projectId: projectIdB, runId: runA });
    const legacyDetail = await api.tasks.detail({ taskId: "b9aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    return {
      startError: crossProjectStart.error ?? null,
      startOk: crossProjectStart.ok,
      jobsFromBCount: jobsFromB.data?.length ?? -1,
      legacyLink: legacyDetail.data ? legacyDetail.data.workflowLink : "missing",
      legacyError: legacyDetail.error ?? null,
    };
  }, { projectIdB: PROJECT_B, runA: RUN_A, clipB: CLIP_B });
  expect(isolated.startOk).toBe(false);
  expect(isolated.startError).toContain("工作流不属于当前项目");
  expect(isolated.jobsFromBCount).toBe(0);
  expect(isolated.legacyError).toBeNull();
  expect(isolated.legacyLink).toBeNull();

  // UI：工作流页阶段卡片显示真实关联渲染任务，且可跳转到任务中心。
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  await page.getByTestId("project-card").filter({ hasText: "项目A" }).click();
  await page.getByTestId("mode-pro").click();
  await expect(page).toHaveURL(new RegExp(`/project/${PROJECT_A}/assets`));
  await page.getByRole("link", { name: "生产工作流" }).click();
  await expect(page).toHaveURL(new RegExp(`/project/${PROJECT_A}/workflow`));
  const stageCard = page.locator(".mui-workflow-runs").getByText("关联渲染任务", { exact: false }).first();
  await expect(stageCard).toBeVisible();
  await expect(page.locator(".mui-workflow-runs").getByRole("button", { name: "查看任务" }).first()).toBeVisible();
  await page.locator(".mui-workflow-runs").getByRole("button", { name: "查看任务" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/project/${PROJECT_A}/tasks\\?task=${created.firstId}`));
  await expect(page.getByTestId("task-detail").getByText("来源工作流")).toBeVisible();
  await expect(page.getByTestId("task-detail").getByText("运行A")).toBeVisible();
  await expect(page.getByTestId("task-detail").getByText("阶段 draft-build")).toBeVisible();
});
