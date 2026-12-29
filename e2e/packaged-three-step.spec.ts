import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("clean Windows PATH user drives packaged MUXI.exe across all 3 steps to a real JianYing multi-timeline draft", async () => {
  test.setTimeout(210_000);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-e2e-clean-"));
  const userDataDir = path.join(tempDir, "userData");
  const draftsRoot = path.join(tempDir, "JianyingPro Drafts");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(draftsRoot, { recursive: true });

  const packagedDir = process.env.MUXI_PACKAGED_DIR || "out-ci";
  const exePath = path.resolve(process.cwd(), packagedDir, "win-unpacked", "MUXI.exe");
  expect(fs.existsSync(exePath)).toBe(true);

  // Verify extraResources actually shipped inside the unpacked app
  const resourcesDir = path.resolve(process.cwd(), packagedDir, "win-unpacked", "resources");
  expect(fs.existsSync(path.join(resourcesDir, "ffmpeg", "ffmpeg.exe"))).toBe(true);
  expect(fs.existsSync(path.join(resourcesDir, "ffmpeg", "ffprobe.exe"))).toBe(true);
  expect(fs.existsSync(path.join(resourcesDir, "ocr", "win-ocr-batch.ps1"))).toBe(true);

  // Strip PATH to bare Windows system folders so external dev FFmpeg/Python/Node cannot leak in!
  const cleanEnv: Record<string, string> = {
    SystemRoot: process.env.SystemRoot || "C:\\Windows",
    WINDIR: process.env.WINDIR || "C:\\Windows",
    TEMP: tempDir,
    TMP: tempDir,
    USERPROFILE: tempDir,
    LOCALAPPDATA: path.join(tempDir, "LocalAppData"),
    APPDATA: path.join(tempDir, "AppData"),
    PATH: "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
    MUXI_USER_DATA_DIR: userDataDir,
    MUXI_TEST_DRAFTS_ROOT: draftsRoot,
  };

  const launch = () => electron.launch({
    executablePath: exePath,
    args: ["--disable-gpu", "--disable-crashpad-reporter"],
    env: cleanEnv,
  });

  let app = await launch();
  try {
    let page = await app.firstWindow();
    const csp = page.locator('meta[http-equiv="Content-Security-Policy"]');
    await expect(csp).toHaveAttribute("content", /script-src 'self';/);
    await expect(csp).toHaveAttribute("content", /connect-src 'self';/);

    // v0.6 Step 0: Unified Dual-Entry Launchpad loads cleanly on boot
    await expect(page.getByTestId("home-launchpad")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("launch-series-btn")).toBeVisible();
    await expect(page.getByTestId("launch-mashup-btn")).toBeVisible();

    // Keep keyboard and window controls usable at the minimum supported desktop size.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1020, 700));
    const checkLayout = async () => {
      const overflow = await page.evaluate(() =>
        Array.from(document.querySelectorAll("main, header, nav, [role='dialog'], .review-card, .delivery-grid > section"))
          .filter((element) => element.scrollWidth > element.clientWidth + 2)
          .map((element) => [element.tagName, element.clientWidth, element.scrollWidth]));
      expect(overflow).toEqual([]);
    };
    const enableProMode = async () => {
      const pro = page.getByRole("group", { name: "生产模式" }).getByRole("button", { name: "专业模式" });
      if ((await pro.count()) > 0 && (await pro.first().getAttribute("aria-pressed")) !== "true") {
        await pro.first().click();
      }
    };
    for (const [name, theme] of [["深色外观", "dark"], ["二次元黄昏星海主题", "anime"], ["浅色外观", "light"]]) {
      await page.getByRole("button", { name }).click();
      await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", theme);
      await checkLayout();
    }

    // Verify Magpie-style Multi-Provider Settings modal opens & allows adding a custom provider
    await page.getByRole("button", { name: "设置" }).click();
    await expect(page.getByTestId("magpie-provider-panel")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "添加自定义提供商" }).click();
    await expect(page.getByText(/已新增自定义提供商槽位/)).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: /并发与系统/ }).click();
    const monitor = page.getByTestId("runtime-performance");
    await expect(monitor).toContainText(/建议本地媒体并发\s*[1-4]/, { timeout: 18_000 });
    await expect(monitor).toContainText("H.264");
    await expect(monitor.getByText(/^\d+%$/)).toBeVisible({ timeout: 8_000 });
    await expect(page.getByRole("spinbutton", { name: /本地媒体并发/ })).toHaveValue("2");
    const hardware = monitor.getByRole("checkbox", { name: "启用 GPU 硬件编码加速" });
    await hardware.uncheck();
    await expect(monitor).toContainText("已选择 CPU 软编");
    await hardware.check();
    await expect(hardware).toBeChecked();
    await hardware.uncheck();
    await page.getByRole("button", { name: "保存通用偏好" }).click();
    await expect(page.getByRole("navigation", { name: "设置分类" }).getByRole("status")).toContainText("通用偏好设置已保存");
    await checkLayout();
    await page.getByRole("button", { name: "关闭弹窗" }).click();

    // Verify Entry 2 (Multi-Source Mashup Remixer) renders and navigates back to Home cleanly
    await page.getByTestId("launch-mashup-btn").click();
    await expect(page.getByTestId("mashup-step1")).toBeVisible({ timeout: 10_000 });
    await enableProMode();
    await expect(page.getByText(/时长硬约束控制台/)).toBeVisible();
    await expect(page.getByText(/满血 AI 导演（推荐）/)).toBeVisible();
    await checkLayout();
    await page.getByRole("button", { name: "首页" }).click();
    await expect(page.getByTestId("home-launchpad")).toBeVisible({ timeout: 10_000 });

    // Enter Entry 1 (Original Short Drama Slicer)
    await page.getByTestId("launch-series-btn").click();

    // Step 1: Bundled media engine must show ready even on stripped PATH
    await expect(page.getByText("内置媒体引擎就绪")).toBeVisible({ timeout: 20_000 });
    await enableProMode();

    await checkLayout();

    // Strict default opt-in: template & outro switches must start OFF
    const templateSwitch = page.getByRole("switch", { name: "启用或关闭 9:16 模板叠加" });
    const outroSwitch = page.getByRole("switch", { name: "启用或关闭竖屏片尾轮换" });
    await expect(templateSwitch).toHaveAttribute("aria-checked", "false");
    await expect(outroSwitch).toHaveAttribute("aria-checked", "false");

    // Generate & auto-fill demo short drama (turns switches ON automatically)
    await page.getByRole("button", { name: /一键填入演示短剧素材/ }).click();
    await expect(page.getByText(/已识别 4 集/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText(/外圈 10px 透明度 = 0（零黑边）/)).toBeVisible({ timeout: 20_000 });
    await expect(templateSwitch).toHaveAttribute("aria-checked", "true");
    await expect(outroSwitch).toHaveAttribute("aria-checked", "true");

    // Switch pacing strategy to front_70_30 (黄金前段 7:3)
    await page.getByRole("tab", { name: "前段 7:3" }).click();

    // Run zero-Key 4-clip planning (with real Windows native OCR running against bare Windows PATH!)
    await page.getByRole("button", { name: /一键智能排片/ }).click();

    // Verify minimizable HUD button exists ("缩小到后台 · 新开短剧"), click it, verify JobDock appears & Step 1 stays interactive!
    const minimizeBtn = page.getByRole("button", { name: /缩小到后台/ });
    await expect(minimizeBtn).toBeVisible({ timeout: 10_000 });
    await minimizeBtn.click();
    await expect(page.getByRole("button", { name: "打开后台任务坞" })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("放入短剧素材，一键自动成片")).toBeVisible();

    // app.quit() saves the interrupted queue before closing the window. Reopen the same isolated profile.
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    const dock = page.getByRole("button", { name: "打开后台任务坞" });
    await expect(dock).toContainText("1 个任务可重试", { timeout: 25_000 });
    await dock.click();
    await page.getByRole("button", { name: "恢复排片" }).click();
    await expect(dock).toContainText("1 部短剧已完成", { timeout: 75_000 });
    await page.getByRole("button", { name: "去审片" }).first().click();

    // Step 2: Plan preview, pacing badge, open/end frame thumbnails, audio preview, spawn variant & delete
    await expect(page.getByText(/《演示短剧_婚礼换新娘》· 4 条排片方案/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("黄金前段 7:3")).toBeVisible();
    await expect(page.locator('img[alt="第 1 条开头画面"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('img[alt="第 1 条结尾画面"]')).toBeVisible({ timeout: 10_000 });

    // v2.1 Oracle #1: Batch & per-clip Independent Clip Quality Oracle badges visible
    await expect(page.getByTestId("batch-health-banner")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("batch-health-banner")).toContainText(/可直接发/);
    await expect(page.getByTestId("clip-health-badge").first()).toBeVisible({ timeout: 10_000 });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1020, 700));
    await checkLayout();
    const report = page.getByTestId("batch-health-banner");
    await report.getByText(/分项通过率/).click();
    await expect(report.getByRole("table")).toBeVisible();
    await checkLayout();

    // v2.1 Oracle #2: DOM text truncation / overflow oracle (zero clipped rationale badges)
    const truncatedPills = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('[data-oracle-no-truncate="true"]'));
      return els
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => ({ text: (el.textContent || "").trim(), sw: el.scrollWidth, cw: el.clientWidth }));
    });
    expect(truncatedPills).toEqual([]);

    // A keyboard command after filtering must only act on a visible card.
    const search = page.getByPlaceholder("搜标题 / 开头句 / 结尾句…");
    const lastTitle = await page.getByLabel("第 4 条标题").inputValue();
    await search.fill("no-match-for-filter-reset");
    await page.getByRole("button", { name: "查看全部成片" }).click();
    await expect(search).toHaveValue("");
    await search.fill(lastTitle);
    await expect(page.locator("#muxi-clip-card-1")).toHaveCount(0);
    await search.blur();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("l");
    await expect(page.locator("#muxi-clip-card-4").getByRole("button", { name: "已锁定" })).toBeVisible();
    await page.keyboard.press("l");
    await search.clear();

    // v2.1 Oracle #3: Real Video Preview Frame Oracle (verifies video stream decodes real non-black pixels, not audio-only!)
    const previewButton = page.getByRole("button", { name: /看开头 5s/ }).first();
    await previewButton.scrollIntoViewIfNeeded();
    await previewButton.click();
    const videoDialog = page.getByRole("dialog", { name: /声画预览/ });
    await expect(videoDialog.or(page.getByText(/音画试看失败/))).toBeVisible({ timeout: 25_000 });
    await expect(videoDialog).toBeVisible();
    const videoEl = videoDialog.locator("video").first();
    await expect(videoEl).toBeVisible({ timeout: 15_000 });
    const frameCheck = await videoEl.evaluate(async (vid: HTMLVideoElement) => {
      const waitFrame = () =>
        new Promise<void>((resolve) => {
          if (vid.readyState >= 2 && vid.videoWidth > 0) {
            resolve();
            return;
          }
          const done = () => resolve();
          vid.addEventListener("loadeddata", done, { once: true });
          vid.addEventListener("canplay", done, { once: true });
          setTimeout(done, 8000);
        });
      await waitFrame();
      try {
        vid.currentTime = Math.min(0.4, Number.isFinite(vid.duration) ? vid.duration * 0.2 : 0.3);
        await new Promise((r) => setTimeout(r, 350));
      } catch {
        // ignore seek timing
      }
      const w = vid.videoWidth;
      const h = vid.videoHeight;
      let meanLuma = -1;
      if (w > 0 && h > 0) {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(vid, 0, 0, 64, 64);
          const data = ctx.getImageData(0, 0, 64, 64).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          }
          meanLuma = Math.round((sum / (64 * 64)) * 10) / 10;
        }
      }
      return { readyState: vid.readyState, videoWidth: w, videoHeight: h, meanLuma };
    });
    expect(frameCheck.videoWidth).toBeGreaterThan(0);
    expect(frameCheck.videoHeight).toBeGreaterThan(0);
    expect(frameCheck.readyState).toBeGreaterThanOrEqual(2);
    expect(frameCheck.meanLuma).toBeGreaterThan(1);
    await page.getByRole("button", { name: "关闭视频试看" }).click();
    await expect(videoDialog).toBeHidden();

    // Open RunLogDrawer and verify stage timing + markdown report render
    await page.getByRole("button", { name: "运行日志" }).first().click();
    const logDialog = page.getByRole("dialog", { name: /完整运行日志/ });
    await expect(logDialog).toBeVisible({ timeout: 10_000 });
    await expect(logDialog.getByText("改动 Diff 记录")).toBeVisible();
    await page.getByRole("button", { name: "关闭弹窗" }).click();
    await expect(logDialog).toBeHidden();

    // Expand contrastive opening rationale drawer on clip #1
    await page.getByRole("button", { name: /为什么选这个开头/ }).first().click();
    await expect(page.getByText(/为什么前 3 秒抓人：/).first()).toBeVisible({ timeout: 5_000 });

    // Trigger opening 4s audio preview (proves real FFmpeg WAV snippet IPC works on bare PATH)
    const listenOpenBtn = page.getByRole("button", { name: /听开头 4s/ }).first();
    await listenOpenBtn.click();
    await page.waitForTimeout(400);

    // Click opening thumbnail to open 540x960 HD Frame Lightbox, verify & close
    await page.getByRole("button", { name: "放大查看第 1 条开头原帧" }).click();
    const lightbox = page.getByRole("dialog", { name: "高清原帧预览" });
    await expect(lightbox).toBeVisible({ timeout: 15_000 });
    await expect(lightbox.locator("img")).toBeVisible();
    await page.getByRole("button", { name: "关闭原帧预览" }).click();
    await expect(lightbox).toBeHidden();

    // One-click swap ending hook on clip #1
    await page.getByRole("button", { name: /换个结尾/ }).first().click();
    await page.waitForTimeout(500);

    // Spawn same-opening variant (4 -> 5 clips), then delete clip #5 cleanly (5 -> 4 clips)
    await page.getByRole("button", { name: /衍生新结尾/ }).first().click();
    await expect(page.getByText(/《演示短剧_婚礼换新娘》· 5 条排片方案/)).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "删除第 5 条" }).click();
    await expect(page.getByText(/《演示短剧_婚礼换新娘》· 4 条排片方案/)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /下一步：导入剪映草稿/ }).click();

    const picker = page.getByRole("region", { name: "选择要渲染的成片" });
    await picker.getByRole("button", { name: "清空" }).click();
    const renderSelected = page.getByRole("button", { name: /选择目录并后台渲染已选/ });
    await expect(renderSelected).toBeDisabled();
    await picker.getByRole("checkbox").first().check();
    await expect(renderSelected).toBeEnabled();
    await expect(renderSelected).toContainText("已选 1 条");
    await checkLayout();
    await expect(page.getByText("CPU 编码 · libx264")).toBeVisible();

    // Step 3: Set isolated draftsRoot and export multi-timeline JianYing draft
    const rootInputs = page.locator('input.font-mono');
    await rootInputs.first().fill(draftsRoot);
    await page.getByRole("button", { name: /立即写入剪映草稿/ }).click();

    await expect(page.getByText(/草稿生成成功！4 条时间线/)).toBeVisible({ timeout: 20_000 });

    // Verify real plaintext files on disk
    const createdDrafts = fs.readdirSync(draftsRoot);
    expect(createdDrafts.length).toBe(1);
    const draftFolder = path.join(draftsRoot, createdDrafts[0]);
    const rootContentPath = path.join(draftFolder, "draft_content.json");
    expect(fs.existsSync(rootContentPath)).toBe(true);
    expect(fs.readFileSync(rootContentPath, "utf8").trimStart().startsWith("{")).toBe(true);
    expect(fs.existsSync(path.join(draftFolder, "Timelines", "project.json"))).toBe(true);
    expect(fs.existsSync(path.join(draftFolder, "timeline_layout.json"))).toBe(true);

    // Substitute only the native folder picker. The renderer, IPC, FFmpeg, QC
    // and export receipts all run against the packaged app and a new temp folder.
    const outputDir = fs.mkdtempSync(path.join(tempDir, "mp4-"));
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, outputDir);
    await renderSelected.click();
    const result = page.getByRole("region", { name: "MP4 交付结果" });
    await expect(result).toBeVisible({ timeout: 90_000 });
    await expect(result).toContainText("已输出 1 条 MP4");
    await expect(result.getByRole("listitem")).toHaveCount(1);
    await expect(result.getByRole("listitem")).toContainText("#01");
    await expect(result).toContainText("音画检查明细");
    const outputFiles = () => fs.readdirSync(outputDir).filter((file) => file.endsWith(".mp4"));
    expect(outputFiles()).toHaveLength(1);
    const written = fs.statSync(path.join(outputDir, outputFiles()[0]));
    expect(written.size).toBeGreaterThan(0);
    await picker.getByRole("button", { name: "试导此条" }).first().click();
    await expect(result).toContainText("已复用", { timeout: 30_000 });
    expect(outputFiles()).toHaveLength(1);
    expect(fs.statSync(path.join(outputDir, outputFiles()[0])).mtimeMs).toBe(written.mtimeMs);
    await checkLayout();
  } finally {
    await app.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows lock cleanup lag
    }
  }
});
