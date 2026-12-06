import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const outputDir = process.env.MUXI_PACKAGED_DIR ? path.resolve(root, process.env.MUXI_PACKAGED_DIR) : path.join(root, "out");
const exe = path.join(outputDir, "win-unpacked", "MUXI.exe");
const asar = path.join(outputDir, "win-unpacked", "resources", "app.asar");
const builtMain = path.join(root, "dist", "main", "index.js");

test.describe("packaged Windows build", () => {
  test.skip(!fs.existsSync(exe), "run `npm run pack` first to produce the packaged MUXI.exe");

  let app: ElectronApplication | null = null;
  let tempRoot = "";
  let userData = "";

  test.beforeAll(() => {
    if (!fs.existsSync(exe)) return;
    if (!fs.existsSync(asar) || !fs.existsSync(builtMain)) {
      throw new Error("缺少打包产物，请运行 `npm run pack` 并设置 MUXI_PACKAGED_DIR（如使用自定义输出目录）");
    }
    if (fs.statSync(asar).mtimeMs + 1000 < fs.statSync(builtMain).mtimeMs) {
      throw new Error("打包产物早于 dist/main，请重新运行 `npm run pack`");
    }
  });

  test.beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-packaged-"));
    userData = path.join(tempRoot, "userData");
  });

  test.afterEach(async () => {
    await app?.close();
    app = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  async function launch(): Promise<{ application: ElectronApplication; page: Page }> {
    const application = await electron.launch({
      executablePath: exe,
      args: ["--disable-gpu", "--disable-crashpad-reporter"],
      env: { ...process.env, MUXI_USER_DATA_DIR: userData },
    });
    app = application;
    const page = await application.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    return { application, page };
  }

  test("opens the independent Agent Workbench and its production/developer roles", async () => {
    const { page } = await launch();
    await page.getByRole("link", { name: "Agent 工作台" }).click();
    await expect(page.getByRole("heading", { name: "生产助手", exact: true })).toBeVisible();
    await expect(page.getByText("跨项目剧情知识 · 本机检索")).toBeVisible();
    // 状态条统计当前 tab 的角色数（生产 3 / 开发 3），不是六类合计。
    await expect(page.getByText("0/3 个角色")).toBeVisible();

    await page.getByRole("tab", { name: "开发工程师" }).click();
    await expect(page.getByRole("heading", { name: "开发工程师", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "本地开发工程师", exact: true })).toBeVisible();
    await expect(page.getByText("0/3 个角色")).toBeVisible();

    await page.getByRole("tab", { name: "生产助手" }).click();
    await expect(page.getByRole("heading", { name: "生产助手", exact: true })).toBeVisible();
  });

  test("agent workbench exposes tool metrics in the detail drawer", async () => {
    const { page } = await launch();
    await page.getByRole("link", { name: "Agent 工作台" }).click();
    await expect(page.getByRole("heading", { name: "生产助手", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "查看活动与用量" }).click();
    await expect(page.getByRole("heading", { name: "工具调用指标 · 近 30 天" })).toBeVisible();
    // 空库也必须给出可解释的空状态，而不是一直显示"正在读取"。
    await expect(page.getByText("还没有工具调用记录", { exact: false })).toBeVisible();
  });

  test("trusts the packaged renderer and rejects foreign pages", async () => {
    const { page } = await launch();
    const foreignHtml = path.join(tempRoot, "foreign.html");
    fs.writeFileSync(foreignHtml, "<!doctype html><html><body>foreign</body></html>", "utf8");

    const runtime = await app!.evaluate(async ({ app, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const frame = win.webContents.mainFrame;
      return {
        appPath: app.getAppPath(),
        url: win.webContents.getURL(),
        parentIsNull: frame.parent === null,
        isPackaged: app.isPackaged,
      };
    });
    expect(runtime.isPackaged).toBe(true);
    expect(runtime.url).toContain("app.asar");
    expect(runtime.url).toContain("/dist/renderer/index.html");
    expect(runtime.parentIsNull).toBe(true);

    const health = await page.evaluate(async () => (window as any).muxi.system.health());
    expect(health.ok).toBe(true);
    const dbPath = await page.evaluate(async () => (window as any).muxi.system.dbPath());
    expect(dbPath.ok).toBe(true);
    expect(String(dbPath.data)).toContain(userData);
    const providers = await page.evaluate(async () => (window as any).muxi.providers.list());
    expect(providers.ok).toBe(true);
    await expect(page.getByRole("button", { name: "选择或创建项目", exact: true })).toBeEnabled({ timeout: 30_000 });

    const rejected = await app!.evaluate(async ({ BrowserWindow }, payload) => {
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: payload.preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      try {
        await win.loadFile(payload.htmlPath);
        await win.webContents.executeJavaScript("window.muxi.system.health()");
        return { rejected: false, message: "" };
      } catch (error) {
        return { rejected: true, message: String(error) };
      } finally {
        win.destroy();
      }
    }, {
      preload: path.join(runtime.appPath, "dist", "preload", "index.js"),
      htmlPath: foreignHtml,
    });
    expect(rejected.rejected).toBe(true);
    expect(rejected.message).toMatch(/非受信任页面|非主 Frame|非应用窗口/);
  });

  test("blocks main-window navigation to an untrusted URL", async () => {
    const { page } = await launch();

    await page.evaluate(() => {
      window.location.href = "https://example.invalid/foreign";
    }).catch(() => undefined);
    await page.waitForTimeout(1000);

    expect(page.url()).toContain("app.asar");
    expect(page.url()).not.toContain("example.invalid");
    const health = await page.evaluate(async () => (window as any).muxi.system.health());
    expect(health.ok).toBe(true);
  });

  test("persists encrypted provider keys and model roles across restarts", async () => {
    const keyA = "sk-test-alpha-0001";
    const keyB = "sk-test-bravo-0002";
    const rotatedKeyA = "sk-test-alpha-rotated-0003";
    let { application, page } = await launch();

    const createdA = await page.evaluate(async () => (window as any).muxi.providers.create({
      displayName: "Alpha",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-alpha-0001",
      defaultModel: "gpt-a",
    }));
    expect(createdA.ok).toBe(true);
    const providerA = createdA.data.id as string;

    const createdB = await page.evaluate(async () => (window as any).muxi.providers.create({
      displayName: "Bravo",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-bravo-0002",
      defaultModel: "gpt-b",
    }));
    expect(createdB.ok).toBe(true);
    const providerB = createdB.data.id as string;

    const firstList = await page.evaluate(async () => (window as any).muxi.providers.list());
    expect(firstList.ok).toBe(true);
    expect(firstList.data).toHaveLength(2);
    expect(firstList.data.every((item: any) => item.hasKey === true)).toBe(true);
    const serialized = JSON.stringify(firstList.data);
    expect(serialized).not.toContain(keyA);
    expect(serialized).not.toContain(keyB);
    for (const item of firstList.data) {
      expect(item).not.toHaveProperty("api_key");
      expect(item).not.toHaveProperty("apiKey");
      expect(item).not.toHaveProperty("key");
    }

    const roleSet = await page.evaluate(async ({ providerId }) =>
      (window as any).muxi.providers.setRole({ role: "story_analysis", providerId, model: "gpt-a" }), { providerId: providerA });
    expect(roleSet.ok).toBe(true);

    await application.close();
    app = null;
    ({ application, page } = await launch());

    const afterRestart = await page.evaluate(async () => (window as any).muxi.providers.list());
    expect(afterRestart.ok).toBe(true);
    expect(afterRestart.data).toHaveLength(2);
    expect(afterRestart.data.every((item: any) => item.hasKey === true)).toBe(true);
    const role = await page.evaluate(async () => (window as any).muxi.providers.getRole({ role: "story_analysis" }));
    expect(role.ok).toBe(true);
    expect(role.data).toMatchObject({
      providerId: providerA,
      model: "gpt-a",
      enabled: true,
      hasApiKey: true,
      ready: true,
      reason: null,
    });

    const secretsFile = path.join(userData, "secrets.enc");
    expect(fs.existsSync(secretsFile)).toBe(true);
    const rawSecrets = fs.readFileSync(secretsFile);
    expect(rawSecrets.includes(keyA)).toBe(false);
    expect(rawSecrets.includes(keyB)).toBe(false);

    const deletedB = await page.evaluate(async ({ providerId }) =>
      (window as any).muxi.providers.delete({ providerId }), { providerId: providerB });
    expect(deletedB.ok).toBe(true);
    const afterDelete = await page.evaluate(async () => (window as any).muxi.providers.list());
    expect(afterDelete.data).toHaveLength(1);
    expect(afterDelete.data[0].id).toBe(providerA);
    expect(afterDelete.data[0].hasKey).toBe(true);

    const rotated = await page.evaluate(async ({ providerId, apiKey }) =>
      (window as any).muxi.providers.update({ providerId, apiKey }), { providerId: providerA, apiKey: rotatedKeyA });
    expect(rotated.ok).toBe(true);
    expect(fs.readFileSync(secretsFile).includes(rotatedKeyA)).toBe(false);

    await application.close();
    app = null;
    ({ page } = await launch());
    const afterRotateRestart = await page.evaluate(async () => (window as any).muxi.providers.list());
    expect(afterRotateRestart.data).toHaveLength(1);
    expect(afterRotateRestart.data[0].hasKey).toBe(true);
    const roleAfterRotate = await page.evaluate(async () => (window as any).muxi.providers.getRole({ role: "story_analysis" }));
    expect(roleAfterRotate.data).toMatchObject({
      providerId: providerA,
      model: "gpt-a",
      enabled: true,
      hasApiKey: true,
      ready: true,
      reason: null,
    });
  });

  test("runs the packaged MVP delivery IPC pipeline (project -> CEP -> MP4 & batch Jianying draft)", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-packaged-mvp-"));
    const mediaDir = path.join(projectDir, "media");
    fs.mkdirSync(mediaDir, { recursive: true });
    const ep1 = path.join(mediaDir, "ep01.mp4");
    const ep2 = path.join(mediaDir, "ep02.mp4");
    for (const [target, color] of [[ep1, "red"], [ep2, "green"]] as const) {
      execFileSync(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error",
          "-f", "lavfi", "-i", `color=c=${color}:size=320x240:rate=25:duration=4`,
          "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
          "-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", target,
        ],
        { stdio: "ignore" },
      );
    }

    try {
      const { page } = await launch();

      // 1) 通过打包态 preload 创建项目（自动触发后台扫描探测 media/ 下两集真实素材）
      const createdProject = await page.evaluate(
        async (rootPath) => (window as any).muxi.projects.create({ name: "打包态MVP验收", rootPath, rightsConfirmed: true }),
        projectDir,
      );
      expect(createdProject.ok, JSON.stringify(createdProject)).toBe(true);
      const projectId = createdProject.data.id as string;

      // 等待新建项目自动触发的目录扫描探测完成
      let listedAssets: { ok: boolean; data: Array<{ id: string; content_hash: string; duration_ms: number; width: number; height: number; source_path: string }> } = { ok: false, data: [] };
      for (let i = 0; i < 40; i += 1) {
        const res = await page.evaluate(async (pid) => (window as any).muxi.assets.list({ projectId: pid }), projectId);
        if (res.ok && Array.isArray(res.data) && res.data.length === 2 && res.data.every((a: { content_hash?: string }) => Boolean(a.content_hash))) {
          listedAssets = res;
          break;
        }
        await page.waitForTimeout(250);
      }
      expect(listedAssets.ok).toBe(true);
      expect(listedAssets.data.length).toBe(2);
      const [asset1, asset2] = listedAssets.data as Array<{ id: string; content_hash: string; duration_ms: number; width: number; height: number; source_path: string }>;
      const ep1Asset = listedAssets.data.find((a: { source_path: string }) => a.source_path.endsWith("ep01.mp4")) ?? asset1;
      const ep2Asset = listedAssets.data.find((a: { source_path: string }) => a.source_path.endsWith("ep02.mp4")) ?? asset2;

      // 2) 创建批次 + 直接构建并验证跨集拼接 CEP 计划（总长 6000ms 落在 [5, 30]s 窗口内）
      const batchRes = await page.evaluate(
        async (pid) => (window as any).muxi.batches.create({
          projectId: pid,
          name: "打包态测试批次",
          targetCount: 2,
          minCount: 1,
          maxCount: 5,
          durationMinSec: 5,
          durationMaxSec: 30,
          qualityThreshold: "medium",
          dedupeThreshold: 0.8,
          strategy: "standard",
        }),
        projectId,
      );
      expect(batchRes.ok, JSON.stringify(batchRes)).toBe(true);
      const batchId = batchRes.data.id as string;

      const spec = {
        sources: [
          {
            assetId: ep1Asset.id,
            assetSha256: ep1Asset.content_hash,
            relPath: "media/ep01.mp4",
            durationMs: ep1Asset.duration_ms || 4000,
            width: ep1Asset.width || 320,
            height: ep1Asset.height || 240,
            fpsNum: 25,
            fpsDen: 1,
            hasAudio: true,
          },
          {
            assetId: ep2Asset.id,
            assetSha256: ep2Asset.content_hash,
            relPath: "media/ep02.mp4",
            durationMs: ep2Asset.duration_ms || 4000,
            width: ep2Asset.width || 320,
            height: ep2Asset.height || 240,
            fpsNum: 25,
            fpsDen: 1,
            hasAudio: true,
          },
        ],
        segments: [
          {
            index: 0,
            role: "hook",
            assetId: ep1Asset.id,
            srcInMs: 0,
            srcOutMs: 3000,
            continuity: "hard_cut",
            audioMode: "source",
          },
          {
            index: 1,
            role: "ending",
            assetId: ep2Asset.id,
            srcInMs: 0,
            srcOutMs: 3000,
            continuity: "hard_cut",
            audioMode: "source",
          },
        ],
        style: { canvas: { width: 320, height: 240, fpsNum: 25, fpsDen: 1 }, fill: "fit", tracks: { main: 0, outro: 1, template: 2 } },
        audio: { mode: "source", sampleRate: 48000, channels: 2, gapToleranceMs: 0 },
        captions: { mode: "none", source: "manual", segments: [] },
        outro: null,
        template: null,
        delivery: {
          profileVersion: 1,
          mp4: { container: "mp4", videoCodec: "h264", crf: 23, preset: "ultrafast", pixFmt: "yuv420p", audioCodec: "aac", audioBitrateKbps: 128, movflags: "+faststart" },
          jianying: { draftNameTemplate: "muxi_${variantId}_v${planVersion}", displayName: "打包方案A", forceWrite: false },
        },
      };

      const plan1 = await page.evaluate(
        async (payload) => (window as any).muxi.editPlans.create(payload),
        { projectId, batchId, spec, createdBy: "packaged-e2e" },
      );
      expect(plan1.ok, JSON.stringify(plan1)).toBe(true);
      const plan1Id = plan1.data.id as string;

      const validated = await page.evaluate(
        async (id) => (window as any).muxi.editPlans.validate({ editPlanId: id }),
        plan1Id,
      );
      expect(validated.ok, JSON.stringify(validated)).toBe(true);
      expect(validated.data.status, JSON.stringify(validated.data)).toBe("validated");

      // 3) 预检 + 触发打包态真实 MP4 交付并轮询到 succeeded
      const preflight = await page.evaluate(
        async (id) => (window as any).muxi.delivery.preflight({ editPlanId: id, targets: ["mp4"] }),
        plan1Id,
      );
      expect(preflight.ok, JSON.stringify(preflight)).toBe(true);
      expect(preflight.data.ready).toBe(true);

      const started = await page.evaluate(
        async (id) => (window as any).muxi.delivery.start({ editPlanId: id, targets: ["mp4"] }),
        plan1Id,
      );
      expect(started.ok, JSON.stringify(started)).toBe(true);
      const mp4JobId = started.data.jobs[0].id as string;

      let finalJob: { status: string; facts?: { outputPath?: string } | null; error?: unknown } = { status: "queued" };
      for (let i = 0; i < 60; i += 1) {
        const res = await page.evaluate(async (id) => (window as any).muxi.delivery.get({ jobId: id }), mp4JobId);
        expect(res.ok).toBe(true);
        finalJob = res.data;
        if (finalJob.status === "succeeded" || finalJob.status === "failed") break;
        await page.waitForTimeout(500);
      }
      expect(finalJob.status, JSON.stringify(finalJob)).toBe("succeeded");
      const mp4Path = finalJob.facts?.outputPath;
      expect(typeof mp4Path === "string" && fs.existsSync(mp4Path)).toBe(true);

      // 4) 打包态执行批次级「一草稿多时间线」剪映交付（使用 asarUnpack 的真 capcut-cli）
      const draftExport = await page.evaluate(
        async (payload) => (window as any).muxi.delivery.exportBatchDraft(payload),
        { projectId, batchId, editPlanIds: [plan1Id], preferPortableBundle: true },
      );
      expect(draftExport.ok, JSON.stringify(draftExport)).toBe(true);
      expect(draftExport.data.deliveryMode).toBe("portable_bundle");
      expect(draftExport.data.timelineCount).toBe(1);
      expect(draftExport.data.lintExitCode).toBe(0);
      expect(fs.existsSync(draftExport.data.draftPath)).toBe(true);
    } finally {
      await app?.close().catch(() => undefined);
      app = null;
      try {
        fs.rmSync(projectDir, { recursive: true, force: true });
      } catch {
        // Windows 偶发释放延迟时不掩盖主测试结果
      }
    }
  });
});
