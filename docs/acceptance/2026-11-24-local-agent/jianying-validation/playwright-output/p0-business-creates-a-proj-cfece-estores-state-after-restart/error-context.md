# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: p0-business.spec.ts >> creates a project, auto-scans the directory and restores state after restart
- Location: e2e\p0-business.spec.ts:115:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('heading', { name: '项目总览' })
Expected: visible
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('heading', { name: '项目总览' }) with timeout 15000ms
  - waiting for getByRole('heading', { name: '项目总览' })

```

```yaml
- link "跳到主要内容":
  - /url: "#mui-main-content"
- complementary:
  - text: MUXI 让创作更简单 工作空间
  - navigation:
    - link "首页":
      - /url: "#/"
  - text: 幕 选好项目后，我会把下一步告诉你。 本机运行 · 素材不出本机
  - link "帮助中心":
    - /url: "#/help"
  - link "设置":
    - /url: "#/settings"
- banner:
  - text: MUXI 工作台 本机模式
  - button "切换到浅色外观": 系统
  - group "工作模式":
    - button "快速生产" [pressed]
    - button "专业策划"
  - button "小幕"
  - button "选择项目"
- main "主要内容":
  - region "把创作流程， 变成可控的作品。":
    - text: MUXI LOCAL FILM STUDIO 本机创作环境
    - heading "把创作流程， 变成可控的作品。" [level=1]
    - paragraph: 从素材准备到成片交付，把每一步放进清晰的生产链路。 让 AI 负责理解与执行，让你始终掌握审核、决策和最终交付。
    - button "选择或创建项目"
    - button "项目管理"
    - text: 素材留在本机 关键节点由你确认 STUDIO / OVERVIEW LOCAL PROJECT IN FOCUS
    - strong: 等待选择项目
    - text: 创建项目，开始你的第一条创作链路
    - button "打开当前项目工作流"
    - text: PROJECTS
    - strong: "0"
    - text: 项目 ASSETS
    - strong: —
    - text: 当前项目素材 ANALYZED
    - strong: —
    - text: 已完成识别 DELIVERIES
    - strong: —
    - text: 导出记录 PRODUCTION MAP 05 STAGES 01 素材准备 02 内容理解 03 高光审核 04 组合编排 05 交付导出 LOCAL-FIRST WORKSPACE DESIGNED FOR CREATION
  - text: PICK UP WHERE YOU LEFT OFF
  - heading "继续上次创作" [level=2]
  - paragraph: 回到最近的项目，接着推进下一步。
  - button "刷新"
  - text: 还没有项目 创建一个项目并选择素材目录，MUXI 会在本机建立项目记录。
  - button "创建第一个项目"
  - button "01 / STRUCTURED PRODUCTION 生产工作流 按阶段推进，审核节点清晰可追溯。":
    - text: 01 / STRUCTURED PRODUCTION
    - strong: 生产工作流
    - text: 按阶段推进，审核节点清晰可追溯。
  - button "02 / AI COLLABORATION AI 智能体 · 小幕 理解目标、制定计划，在授权边界内执行。":
    - text: 02 / AI COLLABORATION
    - strong: AI 智能体 · 小幕
    - text: 理解目标、制定计划，在授权边界内执行。
  - text: 双引擎共用同一项目上下文，执行状态保持透明。 YOUR RECENT WORKSPACES
  - heading "最近项目" [level=2]
  - button "管理全部项目"
  - text: MUXI / SCREENING ROOM 本地优先。项目数据来自本机数据库；首页不会自动启动任务。
- contentinfo: 本地存储 MUXI v0.2.2 · Local-first
- button "小幕"
```

# Test source

```ts
  16  | let tempRoot = "";
  17  | let userData = "";
  18  | let projectRoot = "";
  19  | let exportDir = "";
  20  | let dbPath = "";
  21  | let providerServer: http.Server;
  22  | let providerBaseUrl = "";
  23  | let projectId = "";
  24  | let providerId = "";
  25  | let renderSource = "";
  26  | 
  27  | async function launch(): Promise<void> {
  28  |   app = await electron.launch({
  29  |     args: ["--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist", "main", "index.js")],
  30  |     cwd: root,
  31  |     env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  32  |   });
  33  |   page = await app.firstWindow();
  34  |   page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  35  |   await page.waitForLoadState("domcontentloaded");
  36  | }
  37  | 
  38  | async function stubDirectory(target: string): Promise<void> {
  39  |   await app.evaluate(({ dialog }, selectedPath) => {
  40  |     dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
  41  |   }, target);
  42  | }
  43  | 
  44  | function queryDb<T>(sql: string, ...params: unknown[]): T[] {
  45  |   const db = new DatabaseSync(dbPath);
  46  |   try {
  47  |     return db.prepare(sql).all(...params) as T[];
  48  |   } finally {
  49  |     db.close();
  50  |   }
  51  | }
  52  | 
  53  | test.describe.configure({ mode: "serial" });
  54  | 
  55  | test.beforeAll(async () => {
  56  |   tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p0-e2e-"));
  57  |   userData = path.join(tempRoot, "userData");
  58  |   projectRoot = path.join(tempRoot, "project");
  59  |   exportDir = path.join(tempRoot, "export");
  60  |   fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  61  |   fs.mkdirSync(path.join(projectRoot, "nested"), { recursive: true });
  62  |   fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
  63  |   fs.mkdirSync(exportDir, { recursive: true });
  64  | 
  65  |   for (const [name, color] of [["clip-a.mp4", "0x1a1a2e"], ["clip-b.mp4", "0x533483"]] as const) {
  66  |     const created = spawnSync("ffmpeg", [
  67  |       "-y", "-v", "error",
  68  |       "-f", "lavfi", "-i", `color=c=${color}:s=320x180:d=2:r=25`,
  69  |       "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
  70  |       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  71  |       path.join(projectRoot, name),
  72  |     ], { windowsHide: true, encoding: "utf8" });
  73  |     if (created.status !== 0) throw new Error(`生成测试视频失败: ${created.stderr}`);
  74  |   }
  75  |   fs.copyFileSync(path.join(projectRoot, "clip-b.mp4"), path.join(projectRoot, "nested", "clip-c.mp4"));
  76  |   fs.copyFileSync(path.join(projectRoot, "clip-a.mp4"), path.join(projectRoot, ".git", "ignored.mp4"));
  77  |   fs.writeFileSync(path.join(projectRoot, "notes.txt"), "not a video");
  78  | 
  79  |   providerServer = http.createServer((req, res) => {
  80  |     const url = new URL(req.url || "/", providerBaseUrl || "http://localhost");
  81  |     if (req.method === "GET" && url.pathname === "/v1/models") {
  82  |       res.writeHead(200, { "Content-Type": "application/json" });
  83  |       res.end(JSON.stringify({ data: [{ id: "gpt-test-1" }, { id: "gpt-test-2" }, { id: "gpt-test-3" }] }));
  84  |       return;
  85  |     }
  86  |     if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
  87  |       let raw = "";
  88  |       req.on("data", (chunk) => { raw += chunk; });
  89  |       req.on("end", () => {
  90  |         const body = JSON.parse(raw || "{}") as { model?: string };
  91  |         res.writeHead(200, { "Content-Type": "application/json" });
  92  |         res.end(JSON.stringify({
  93  |           choices: [{ message: { content: `MUXI inference ok via ${body.model}` } }],
  94  |           usage: { prompt_tokens: 9, completion_tokens: 5 },
  95  |         }));
  96  |       });
  97  |       return;
  98  |     }
  99  |     res.writeHead(404);
  100 |     res.end("not found");
  101 |   });
  102 |   await new Promise<void>((resolve) => providerServer.listen(0, "127.0.0.1", resolve));
  103 |   providerBaseUrl = `http://127.0.0.1:${(providerServer.address() as AddressInfo).port}/v1`;
  104 | 
  105 |   dbPath = path.join(userData, "data", "muxi.db");
  106 |   await launch();
  107 | });
  108 | 
  109 | test.afterAll(async () => {
  110 |   try { await app?.close(); } catch { /* already closed */ }
  111 |   await new Promise<void>((resolve) => providerServer.close(() => resolve()));
  112 |   if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  113 | });
  114 | 
  115 | test("creates a project, auto-scans the directory and restores state after restart", async () => {
> 116 |   await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
      |                                                             ^ Error: expect(locator).toBeVisible() failed
  117 |   await stubDirectory(projectRoot);
  118 |   await page.getByRole("button", { name: "打开项目目录" }).click();
  119 |   await expect(page.getByText("这个目录还没有关联项目。可以点击「新建项目」，把该目录设为项目工作目录。")).toBeVisible();
  120 |   await page.getByRole("button", { name: "新建项目" }).click();
  121 |   await page.getByTestId("project-name").fill("E2E 扫描项目");
  122 |   await stubDirectory(projectRoot);
  123 |   await page.getByTestId("project-browse").click();
  124 |   await expect(page.getByTestId("project-root")).toHaveValue(projectRoot);
  125 |   await page.getByTestId("project-rights").check();
  126 |   await page.getByTestId("project-create-submit").click();
  127 | 
  128 |   await expect(page).toHaveURL(/\/assets$/);
  129 |   await expect(page.getByText("扫描完成")).toBeVisible({ timeout: 60_000 });
  130 |   await expect(page.getByText("clip-a.mp4")).toBeVisible();
  131 |   await expect(page.getByText("clip-b.mp4")).toBeVisible();
  132 |   await expect(page.getByText("clip-c.mp4")).toBeVisible();
  133 |   await expect(page.getByText("ignored.mp4")).toHaveCount(0);
  134 | 
  135 |   const projects = queryDb<{ id: string }>("SELECT id FROM projects WHERE name = 'E2E 扫描项目'");
  136 |   projectId = projects[0].id;
  137 |   const assets = queryDb<{ source_path: string }>("SELECT source_path FROM assets WHERE project_id = ?", projectId);
  138 |   expect(assets).toHaveLength(3);
  139 |   expect(assets.every((asset) => !asset.source_path.includes(".git"))).toBe(true);
  140 | 
  141 |   await app.close();
  142 |   await launch();
  143 |   await expect(page.getByText("E2E 扫描项目")).toBeVisible();
  144 |   await page.getByText("E2E 扫描项目").click();
  145 |   await expect(page.getByText("扫描完成")).toBeVisible();
  146 |   await expect(page.getByText("clip-a.mp4")).toBeVisible();
  147 | });
  148 | 
  149 | test("discovers models, tests connection and runs real inference with the selected model", async () => {
  150 |   await page.getByRole("link", { name: "设置" }).click();
  151 |   await page.getByRole("button", { name: "AI 模型接入" }).click();
  152 |   await page.getByRole("button", { name: "添加" }).click();
  153 |   await page.getByTestId("provider-name").fill("E2E Provider");
  154 |   await page.getByTestId("provider-base-url").fill(providerBaseUrl);
  155 |   await page.getByTestId("provider-model-id").fill("gpt-test-1");
  156 |   await page.getByTestId("provider-api-key").fill("test-key-e2e");
  157 |   await page.getByTestId("provider-save").click();
  158 | 
  159 |   providerId = queryDb<{ id: string }>("SELECT id FROM providers WHERE display_name = 'E2E Provider'")[0].id;
  160 |   await expect(page.getByTestId(`provider-row-${providerId}`)).toBeVisible();
  161 |   await page.getByRole("button", { name: "获取模型" }).click();
  162 |   await expect(page.getByText("已获取 3 个模型")).toBeVisible();
  163 | 
  164 |   await page.getByTestId(`provider-model-select-${providerId}`).selectOption("gpt-test-2");
  165 |   await page.getByTestId(`provider-test-model-${providerId}`).click();
  166 |   const result = page.getByTestId(`provider-model-result-${providerId}`);
  167 |   await expect(result).toContainText("推理成功");
  168 |   await expect(result).toContainText("gpt-test-2");
  169 |   await expect(result).toContainText("MUXI inference ok");
  170 | 
  171 |   await page.getByRole("button", { name: "测试连接" }).click();
  172 |   await expect(page.getByTestId(`provider-connection-result-${providerId}`)).toContainText("通过");
  173 | 
  174 |   await page.getByTestId("role-provider-story_analysis").selectOption(providerId);
  175 |   await expect.poll(async () => page.getByTestId("role-model-select-story_analysis").locator("option").count()).toBeGreaterThan(1);
  176 |   await page.getByTestId("role-model-select-story_analysis").selectOption("gpt-test-2");
  177 |   await page.getByTestId("role-save-story_analysis").click();
  178 |   await expect(page.getByText("剧情分析 角色已保存")).toBeVisible();
  179 | });
  180 | 
  181 | test("exports an approved render to a chosen directory with a real export record", async () => {
  182 |   const clipId = "88888888-8888-4888-8888-888888888888";
  183 |   const jobId = "99999999-9999-4999-8999-999999999999";
  184 |   renderSource = path.join(tempRoot, "render.mp4");
  185 |   fs.copyFileSync(path.join(projectRoot, "clip-a.mp4"), renderSource);
  186 | 
  187 |   await app.close();
  188 |   const scanned = queryDb<{ id: string }>(
  189 |     "SELECT id FROM assets WHERE project_id = ? AND source_path LIKE '%clip-a.mp4'",
  190 |     projectId,
  191 |   );
  192 |   expect(scanned).toHaveLength(1);
  193 |   const assetId = scanned[0].id;
  194 | 
  195 |   const db = new DatabaseSync(dbPath);
  196 |   db.prepare("UPDATE assets SET availability_status = 'available' WHERE id = ?").run(assetId);
  197 |   db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES (?, ?, ?, 0, 2000)")
  198 |     .run(clipId, assetId, projectId);
  199 |   db.prepare("INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent) VALUES (?, ?, ?, ?, 'completed', 'done', 100)")
  200 |     .run(jobId, clipId, projectId, renderSource);
  201 |   db.prepare("INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES ('qa-e2e', ?, 'passed', '[]')").run(jobId);
  202 |   db.prepare("INSERT INTO approvals (id, render_job_id, decision, reason, qa_report_id) VALUES ('ap-e2e', ?, 'approved', 'E2E', 'qa-e2e')").run(jobId);
  203 |   db.close();
  204 | 
  205 |   await launch();
  206 |   await expect(page.getByText("E2E 扫描项目")).toBeVisible();
  207 |   await page.getByText("E2E 扫描项目").click();
  208 |   await page.getByRole("link", { name: "导出成片" }).click();
  209 |   await stubDirectory(exportDir);
  210 |   await page.getByTestId("export-choose-dir").click();
  211 |   await page.getByTestId("export-file-name").fill("e2e-export.mp4");
  212 |   await page.getByTestId("export-submit").click();
  213 |   await expect(page.getByTestId("export-notice")).toContainText("导出完成");
  214 | 
  215 |   const target = path.join(exportDir, "e2e-export.mp4");
  216 |   expect(fs.existsSync(target)).toBe(true);
```