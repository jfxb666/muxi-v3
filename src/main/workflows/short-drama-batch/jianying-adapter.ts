import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { resolveFfprobePath } from "../../media/ffmpeg";
import { computeWorkflowFingerprint } from "../artifact-store";

export const CAPCUT_CLI_VERSION = "0.36.0";
export const DEFAULT_MAX_NATIVE_COPY_BYTES = 15 * 1024 * 1024 * 1024;

export interface NativeTimelineCaption {
  startMs: number;
  endMs: number;
  text: string;
}

export interface NativeTimelineSegment {
  sourcePath: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  captions?: NativeTimelineCaption[];
}

export interface NativeTimelineOutro {
  sourcePath: string;
  kind: "video" | "image";
  durationMs: number;
}

export interface NativeTimelineTemplate {
  sourcePath: string;
  kind: "video" | "image";
  /** Natural length of a video asset; looped across the timeline. Unused for a still image. */
  durationMs?: number;
}

export interface NativeTimelineSpecInput {
  draftName: string;
  displayName: string;
  width: number;
  height: number;
  fps: number;
  segments: NativeTimelineSegment[];
  /** Appended after the last main segment on its own track; omitted when the assignment is not renderable. */
  outro?: NativeTimelineOutro;
  /** Persistent overlay spanning the whole timeline; omitted when no template is assigned. */
  template?: NativeTimelineTemplate;
}

export interface CapcutCompileSpec {
  name: string;
  width: number;
  height: number;
  fps: number;
  /** Left to capcut-cli: an explicit label is validated against its presets, and "original" is not one of them. */
  ratio?: string;
  tracks: Array<{
    type: "video";
    name: string;
    items: Array<{ path?: string; text?: string; start: number; duration: number; sourceStart?: number; type?: "video" | "photo" }>;
  }>;
}

export function buildCapcutTimelineSpec(input: NativeTimelineSpecInput): CapcutCompileSpec {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/.test(input.draftName)) {
    throw new Error("剪映草稿目录名必须是安全的 ASCII 名称");
  }
  if (!input.displayName.trim() || input.displayName.length > 120) {
    throw new Error("剪映草稿显示名称无效");
  }
  if (!Number.isSafeInteger(input.width) || input.width < 240 || input.width > 7680 ||
      !Number.isSafeInteger(input.height) || input.height < 240 || input.height > 7680 ||
      !Number.isFinite(input.fps) || input.fps <= 0 || input.fps > 120) {
    throw new Error("剪映画布尺寸或帧率无效");
  }
  if (input.segments.length === 0) throw new Error("没有可构建的剪映时间线片段");

  let cursorMs = 0;
  const videoItems: CapcutCompileSpec["tracks"][number]["items"] = [];
  for (const segment of input.segments) {
    if (!path.isAbsolute(segment.sourcePath) || !Number.isSafeInteger(segment.startMs) ||
        !Number.isSafeInteger(segment.endMs) || !Number.isSafeInteger(segment.durationMs) ||
        segment.startMs < 0 || segment.endMs <= segment.startMs ||
        segment.durationMs !== segment.endMs - segment.startMs) {
      throw new Error("剪映时间线包含无效素材路径或时间码");
    }
    videoItems.push({
      path: segment.sourcePath,
      start: cursorMs / 1000,
      duration: segment.durationMs / 1000,
      sourceStart: segment.startMs / 1000,
      type: "video",
    });
    // ASR/transcript evidence is retained for story analysis, but subtitles are
    // intentionally not emitted into Jianying drafts in the current product phase.
    cursorMs += segment.durationMs;
  }

  const tracks: CapcutCompileSpec["tracks"] = [
    { type: "video", name: `MUXI 主视频轨 · ${input.displayName}`, items: videoItems },
  ];
  if (input.outro) {
    const outro = input.outro;
    if (!path.isAbsolute(outro.sourcePath) || (outro.kind !== "video" && outro.kind !== "image") ||
        !Number.isSafeInteger(outro.durationMs) || outro.durationMs <= 0) {
      throw new Error("片尾素材路径、类型或时长无效");
    }
    // A separate track keeps the outro from being re-trimmed when a main segment changes.
    tracks.push({
      type: "video",
      name: `MUXI 片尾 · ${input.displayName}`,
      items: [{
        path: outro.sourcePath,
        start: cursorMs / 1000,
        duration: outro.durationMs / 1000,
        sourceStart: 0,
        type: outro.kind === "image" ? "photo" : "video",
      }],
    });
  }
  if (input.template) {
    const template = input.template;
    if (!path.isAbsolute(template.sourcePath) || (template.kind !== "video" && template.kind !== "image")) {
      throw new Error("模板素材路径或类型无效");
    }
    const totalMs = cursorMs + (input.outro?.durationMs ?? 0);
    const items: CapcutCompileSpec["tracks"][number]["items"] = [];
    if (template.kind === "image") {
      items.push({ path: template.sourcePath, start: 0, duration: totalMs / 1000, sourceStart: 0, type: "photo" });
    } else {
      const loopMs = template.durationMs;
      if (!Number.isSafeInteger(loopMs) || (loopMs ?? 0) <= 0) throw new Error("模板视频时长无效");
      // A video template shorter than the timeline is repeated; the last copy is clipped to fit.
      for (let startMs = 0; startMs < totalMs; startMs += loopMs as number) {
        items.push({
          path: template.sourcePath,
          start: startMs / 1000,
          duration: Math.min(loopMs as number, totalMs - startMs) / 1000,
          sourceStart: 0,
          type: "video",
        });
      }
    }
    // Last track = topmost overlay, so the template stays visible over the outro as well.
    tracks.push({ type: "video", name: `MUXI 模板 · ${input.displayName}`, items });
  }
  return {
    name: input.displayName,
    width: input.width,
    height: input.height,
    fps: input.fps,
    tracks,
  };
}

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface ExistingProject {
  folder: string;
  path: string;
  root: string;
  name?: string;
}

interface CliProjectsResult {
  ok: boolean;
  projects: ExistingProject[];
}

interface CompileResult {
  ok: boolean;
  name: string;
  draft_path: string;
  file_path: string;
  tracks: number;
  segments: number;
  duration_us: number;
  warnings: string[];
  template?: { source?: string; app_version?: string | null; warning?: string };
}

interface LintResult {
  ok?: boolean;
  issues?: unknown[];
  summary?: Record<string, unknown>;
  [key: string]: unknown;
}

interface VersionResult {
  app?: string;
  app_source?: string;
  app_version?: string | null;
  os?: string | null;
  support?: { status?: string; evidence?: string; write_guard?: string; notes?: string[] };
  schema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface NativeJianyingDraftResult {
  variantId: string;
  draftName: string;
  draftPath: string;
  timelineFile: string;
  capcutCliVersion: string;
  appVersion: string | null;
  appName: string;
  supportStatus: string;
  writeGuard: string;
  lintExitCode: number;
  lintSummary: Record<string, unknown> | null;
  estimatedMediaCopyBytes: number;
  reused: boolean;
  warnings: string[];
}

interface DraftSidecar {
  schemaVersion: 1;
  workflowRunId: string;
  variantId: string;
  sourceFingerprint: string;
  specFingerprint: string;
  draftName: string;
  capcutCliVersion: string;
  status: "created_pending_lint" | "ready" | "lint_failed";
  generatedAt: string;
  result?: NativeJianyingDraftResult;
  error?: string;
}

function resolveCapcutPackageRoot(): string {
  const appPath = app.getAppPath();
  const root = appPath.toLowerCase().endsWith(".asar")
    ? path.join(path.dirname(appPath), "app.asar.unpacked")
    : appPath;
  return path.join(root, "node_modules", "capcut-cli");
}

function resolveJianyingDraftsDir(): string {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(process.env.USERPROFILE ?? os.homedir(), "AppData", "Local");
    return path.join(local, "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Movies", "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
  }
  throw new Error("MUXI 原生剪映草稿目前仅支持 Windows/macOS 桌面剪映；不会写入 CapCut 或未知草稿库");
}

function parseJson<T>(stdout: string, command: string): T {
  try {
    return JSON.parse(stdout.trim()) as T;
  } catch {
    throw new Error(`capcut-cli ${command} 未返回有效 JSON：${stdout.slice(0, 500)}`);
  }
}

function runCapcutCli(cliPath: string, args: string[], signal: AbortSignal, timeoutMs = 20 * 60 * 1000): Promise<CliResult> {
  if (signal.aborted) return Promise.reject(new Error("剪映草稿生成已取消"));
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    const ffprobePath = resolveFfprobePath();
    if (path.isAbsolute(ffprobePath)) {
      env.PATH = `${path.dirname(ffprobePath)}${path.delimiter}${env.PATH || ""}`;
    }
    const child = spawn(process.execPath, [cliPath, ...args], {
      windowsHide: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const finish = (error?: Error, result?: CliResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result!);
    };
    const abort = () => {
      child.kill();
      finish(new Error("剪映草稿生成已取消"));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 4 * 1024 * 1024) {
        child.kill();
        finish(new Error("capcut-cli 输出超过安全上限"));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-64 * 1024);
    });
    child.on("error", (error) => finish(new Error(`无法启动 capcut-cli：${error.message}`)));
    child.on("close", (status) => {
      if (signal.aborted) finish(new Error("剪映草稿生成已取消"));
      else if (timedOut) finish(new Error("capcut-cli 执行超过 20 分钟，已停止"));
      else finish(undefined, { status, stdout, stderr });
    });
  });
}

/**
 * Removes a draft directory that this attempt created and failed to finish.
 * Callers only reach it when no matching draft was registered before the attempt,
 * so this can never delete a draft the user already had.
 */
export async function removeFailedDraftDirectory(draftsDir: string, draftName: string): Promise<string | null> {
  const target = path.join(draftsDir, draftName);
  if (!draftName || path.basename(target) !== draftName || path.dirname(path.resolve(target)) !== path.resolve(draftsDir)) {
    return `拒绝清理非预期路径：${target}`;
  }
  try {
    const stat = await fs.lstat(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    await fs.rm(target, { recursive: true, force: true });
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return (error as Error).message;
  }
}

async function loadSidecar(draftPath: string): Promise<DraftSidecar | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(draftPath, ".muxi-workflow.json"), "utf8")) as DraftSidecar;
  } catch {
    return null;
  }
}

async function verifyAndDescribeDraft(input: {
  cliPath: string;
  packageVersion: string;
  draftPath: string;
  draftName: string;
  variantId: string;
  workflowRunId: string;
  sourceFingerprint: string;
  specFingerprint: string;
  estimatedMediaCopyBytes: number;
  reused: boolean;
  warnings: string[];
  signal: AbortSignal;
}): Promise<NativeJianyingDraftResult> {
  const lintRun = await runCapcutCli(input.cliPath, ["lint", input.draftPath, "--no-probe"], input.signal);
  if (lintRun.status === null || lintRun.status >= 2) {
    await fs.writeFile(path.join(input.draftPath, ".muxi-workflow.json"), JSON.stringify({
      schemaVersion: 1,
      workflowRunId: input.workflowRunId,
      variantId: input.variantId,
      sourceFingerprint: input.sourceFingerprint,
      specFingerprint: input.specFingerprint,
      draftName: input.draftName,
      capcutCliVersion: input.packageVersion,
      status: "lint_failed",
      generatedAt: new Date().toISOString(),
      error: lintRun.stderr.slice(-1200),
    } satisfies DraftSidecar, null, 2), "utf8");
    throw new Error(`剪映草稿结构检查失败（退出码 ${String(lintRun.status)}）：${lintRun.stderr.slice(-1200)}`);
  }
  const lint = parseJson<LintResult>(lintRun.stdout, "lint");
  const versionRun = await runCapcutCli(input.cliPath, ["version", input.draftPath], input.signal);
  if (versionRun.status !== 0) {
    throw new Error(`无法读取剪映草稿版本信息：${versionRun.stderr.slice(-1000)}`);
  }
  const version = parseJson<VersionResult>(versionRun.stdout, "version");
  if (version.app_source !== "lv" || !version.app_version?.startsWith("5.9")) throw new Error("生成结果未继承可读取的剪映 5.9.x 工程模板；拒绝标记为剪映原生草稿");
  if (version.support?.write_guard === "refuse" || version.support?.status === "unsupported") throw new Error("capcut-cli 判定当前剪映版本/工程结构不支持安全写入；没有使用 --force-write 绕过保护");
  const files = await fs.readdir(input.draftPath);
  const timelineName = files.includes("draft_content.json") ? "draft_content.json" : files.includes("draft_info.json") ? "draft_info.json" : null;
  if (!timelineName) throw new Error("生成目录中没有剪映原生时间线文件");
  const timelineFile = path.join(input.draftPath, timelineName);
  const warnings = [...input.warnings, ...(Array.isArray(version.support?.notes) ? version.support!.notes! : [])];
  const result: NativeJianyingDraftResult = {
    variantId: input.variantId,
    draftName: input.draftName,
    draftPath: input.draftPath,
    timelineFile,
    capcutCliVersion: input.packageVersion,
    appVersion: version.app_version ?? null,
    appName: version.app || version.app_source || "unknown",
    supportStatus: version.support?.status || "unknown",
    writeGuard: version.support?.write_guard || "unknown",
    lintExitCode: lintRun.status,
    lintSummary: lint.summary || null,
    estimatedMediaCopyBytes: input.estimatedMediaCopyBytes,
    reused: input.reused,
    warnings,
  };
  const sidecar: DraftSidecar = {
    schemaVersion: 1,
    workflowRunId: input.workflowRunId,
    variantId: input.variantId,
    sourceFingerprint: input.sourceFingerprint,
    specFingerprint: input.specFingerprint,
    draftName: input.draftName,
    capcutCliVersion: input.packageVersion,
    status: "ready",
    generatedAt: new Date().toISOString(),
    result,
  };
  await fs.writeFile(path.join(input.draftPath, ".muxi-workflow.json"), JSON.stringify(sidecar, null, 2), { encoding: "utf8", flag: "w" });
  return result;
}

export async function createNativeJianyingDrafts(input: {
  projectId: string;
  projectName: string;
  workflowRunId: string;
  sourceFingerprint: string;
  variants: Array<{
    id: string;
    title: string;
    segments: Array<{
      sourcePath: string;
      startMs: number;
      endMs: number;
      durationMs: number;
      width: number | null;
      height: number | null;
      fps: number | null;
      fileSizeBytes: number | null;
      captions?: NativeTimelineCaption[];
    }>;
    outro?: NativeTimelineOutro;
    template?: NativeTimelineTemplate;
  }>;
  signal: AbortSignal;
  maxMediaCopyBytes?: number;
}): Promise<{ adapterVersion: string; estimatedMediaCopyBytes: number; drafts: NativeJianyingDraftResult[] }> {
  const packageRoot = resolveCapcutPackageRoot();
  const packageJsonPath = path.join(packageRoot, "package.json");
  const cliPath = path.join(packageRoot, "dist", "index.js");
  if (!await fs.stat(cliPath).then(() => true).catch(() => false)) {
    throw new Error("剪映原生草稿适配器未安装或未正确打包；请检查 capcut-cli 0.36.0 运行文件");
  }
  const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8")) as { version?: string; license?: string };
  if (packageJson.version !== CAPCUT_CLI_VERSION) {
    throw new Error(`剪映草稿适配器版本不匹配：需要 ${CAPCUT_CLI_VERSION}，当前 ${packageJson.version || "unknown"}`);
  }
  if (packageJson.license !== "MIT") throw new Error("剪映草稿适配器许可证与锁定版本不匹配");

  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), "muxi-capcut-"));
  const jianyingDraftsDir = resolveJianyingDraftsDir();
  const results: NativeJianyingDraftResult[] = [];
  try {
    // Check for the user's existing managed draft store before writing any projects.
    const projectsRun = await runCapcutCli(cliPath, ["projects", "--drafts", jianyingDraftsDir], input.signal);
    if (projectsRun.status !== 0) throw new Error(`无法定位剪映草稿库：${projectsRun.stderr.slice(-1000)}`);
    const store = parseJson<CliProjectsResult>(projectsRun.stdout, "projects");
    const compatibleSeeds: Array<{ path: string; appVersion: string }> = [];
    for (const project of store.projects || []) {
      const versionRun = await runCapcutCli(cliPath, ["version", project.path], input.signal);
      if (versionRun.status !== 0) throw new Error("剪映草稿库包含加密或不可读取的工程，无法可靠判断当前编辑器版本；为避免写入错误版本，本次原生导出已停止");
      const version = parseJson<VersionResult>(versionRun.stdout, "version");
      if (version.app_source === "unknown") throw new Error("剪映草稿库包含无法识别编辑器来源的工程；为避免模板选择歧义，本次原生导出已停止");
      if (version.app_source !== "lv") {
        throw new Error("剪映草稿库中混入了非剪映工程；为避免 CLI 选错模板，本次原生草稿生成已停止");
      }
      if (!version.app_version?.startsWith("5.9")) {
        throw new Error(`当前剪映草稿库可读取的版本为 ${version.app_version || "unknown"}，适配器当前只允许使用 5.9.x 工程作为模板；版本识别不等于桌面导入验收`);
      }
      if (version.support?.write_guard === "refuse") {
        throw new Error("capcut-cli 对当前剪映草稿库给出 refuse 写入保护；未创建任何原生工程");
      }
      compatibleSeeds.push({ path: project.path, appVersion: version.app_version });
    }
    if (compatibleSeeds.length === 0) {
      throw new Error("未找到可读取的剪映 5.9.x 模板工程。请先在本机剪映 5.9.x 中创建并保存一个空白草稿，再重试；不会使用 CapCut 模板冒充剪映工程");
    }

    const sourceAssetsByVariant = input.variants.map((variant) => {
      const assets = new Map<string, NativeTimelineSegment & { width: number | null; height: number | null; fps: number | null; fileSizeBytes: number | null }>();
      for (const segment of variant.segments) {
        if (!assets.has(segment.sourcePath)) assets.set(segment.sourcePath, segment);
      }
      return Array.from(assets.values());
    });
    const estimatedTotalBytes = sourceAssetsByVariant.reduce(
      (total, assets) => total + assets.reduce((sum, asset) => sum + (asset.fileSizeBytes ?? 0), 0),
      0,
    );
    const maxMediaCopyBytes = input.maxMediaCopyBytes ?? DEFAULT_MAX_NATIVE_COPY_BYTES;
    if (!Number.isSafeInteger(maxMediaCopyBytes) || maxMediaCopyBytes <= 0) throw new Error("原生剪映素材复制上限配置无效");
    if (estimatedTotalBytes > maxMediaCopyBytes) {
      throw new Error(`原生剪映草稿预计复制素材 ${(estimatedTotalBytes / (1024 ** 3)).toFixed(1)} GiB，超过本次工作流上限 ${(maxMediaCopyBytes / (1024 ** 3)).toFixed(1)} GiB；本次尚未创建任何草稿，请减少方案数量或调整阶段 maxNativeDraftCopyBytes 配置`);
    }

    for (const [index, variant] of input.variants.entries()) {
      if (input.signal.aborted) throw new Error("剪映草稿生成已取消");
      const estimatedMediaCopyBytes = sourceAssetsByVariant[index].reduce((sum, segment) => sum + (segment.fileSizeBytes ?? 0), 0);
      const first = variant.segments[0];
      if (!first) throw new Error(`方案没有时间线片段：${variant.id}`);
      const safeProjectName = input.projectName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 70) || "项目";
      const displayName = `MUXI ${safeProjectName} ${index + 1}`;
      const contentFingerprint = computeWorkflowFingerprint({
        sourceFingerprint: input.sourceFingerprint,
        displayName,
        segments: variant.segments,
        outro: variant.outro ?? null,
        template: variant.template ?? null,
      });
      const draftName = `MUXI-${input.projectId.slice(0, 8)}-${input.workflowRunId.slice(0, 8)}-${variant.id.slice(0, 8)}-${contentFingerprint.slice(0, 8)}`;
      const spec = buildCapcutTimelineSpec({
        draftName,
        displayName,
        width: first.width && first.width > 0 ? Math.round(first.width) : 1920,
        height: first.height && first.height > 0 ? Math.round(first.height) : 1080,
        fps: first.fps && first.fps > 0 ? first.fps : 30,
        segments: variant.segments,
        ...(variant.outro ? { outro: variant.outro } : {}),
        ...(variant.template ? { template: variant.template } : {}),
      });
      const specFingerprint = computeWorkflowFingerprint(spec);
      const existingProjects = parseJson<CliProjectsResult>(
        (await runCapcutCli(cliPath, ["projects", draftName, "--drafts", jianyingDraftsDir], input.signal)).stdout,
        "projects",
      );
      const matchingProjects = (existingProjects.projects || []).filter((project) => project.folder === draftName);
      if (matchingProjects.length > 1) throw new Error(`发现多个同名剪映草稿目录，拒绝自动选择：${draftName}`);
      let draftPath: string;
      let reused = false;
      let warnings: string[] = [];
      if (matchingProjects.length === 1) {
        const existingPath = path.dirname(matchingProjects[0].path);
        const sidecar = await loadSidecar(existingPath);
        if (!sidecar || sidecar.workflowRunId !== input.workflowRunId || sidecar.variantId !== variant.id ||
            sidecar.sourceFingerprint !== input.sourceFingerprint || sidecar.specFingerprint !== specFingerprint ||
            sidecar.capcutCliVersion !== CAPCUT_CLI_VERSION || !["ready", "created_pending_lint", "lint_failed"].includes(sidecar.status)) {
          throw new Error(`剪映草稿目录已存在但不是同一工作流的可验证产物，拒绝覆盖：${existingPath}`);
        }
        draftPath = existingPath;
        reused = true;
        warnings = sidecar.result?.warnings || [];
      } else {
        const specPath = path.join(stagingDir, `variant-${index + 1}.json`);
        await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");
        try {
          const compile = await runCapcutCli(cliPath, ["compile", specPath, "--out", path.join(jianyingDraftsDir, draftName), "--template", "auto", "--jianying"], input.signal);
          if (compile.status !== 0) {
            throw new Error(`剪映草稿生成失败（退出码 ${String(compile.status)}）：${compile.stderr.slice(-1500)}`);
          }
          const result = parseJson<CompileResult>(compile.stdout, "compile");
          if (!result.ok || !result.draft_path || path.basename(result.draft_path) !== draftName) {
            throw new Error("capcut-cli 返回的草稿路径或生成状态无效");
          }
          draftPath = path.resolve(result.draft_path);
          if (!path.isAbsolute(result.draft_path) || path.basename(draftPath) !== draftName) {
            throw new Error("capcut-cli 返回的草稿路径不符合预期");
          }
          const registered = parseJson<CliProjectsResult>(
            (await runCapcutCli(cliPath, ["projects", draftName, "--drafts", jianyingDraftsDir], input.signal)).stdout,
            "projects",
          );
          const registeredMatches = (registered.projects || []).filter(
            (project) => project.folder === draftName && path.resolve(path.dirname(project.path)) === draftPath,
          );
          if (registeredMatches.length !== 1) throw new Error("剪映草稿未能在本机草稿库中唯一定位，已停止后续处理");
          warnings = result.warnings || [];
          await fs.writeFile(path.join(draftPath, ".muxi-workflow.json"), JSON.stringify({
            schemaVersion: 1,
            workflowRunId: input.workflowRunId,
            variantId: variant.id,
            sourceFingerprint: input.sourceFingerprint,
            specFingerprint,
            draftName,
            capcutCliVersion: CAPCUT_CLI_VERSION,
            status: "created_pending_lint",
            generatedAt: new Date().toISOString(),
          } satisfies DraftSidecar, null, 2), "utf8");
        } catch (error) {
          // A half-written draft without a sidecar permanently blocks this draftName,
          // because the reuse check rejects any directory it cannot verify.
          const cleanupError = await removeFailedDraftDirectory(jianyingDraftsDir, draftName);
          const suffix = cleanupError
            ? `；本次未完成的草稿目录清理失败，请手动删除 ${path.join(jianyingDraftsDir, draftName)}：${cleanupError}`
            : "；已清理本次未完成的草稿目录，可直接重试同一方案";
          throw new Error(`${(error as Error).message}${suffix}`);
        }
      }
      results.push(await verifyAndDescribeDraft({
        cliPath,
        packageVersion: CAPCUT_CLI_VERSION,
        draftPath,
        draftName,
        variantId: variant.id,
        workflowRunId: input.workflowRunId,
        sourceFingerprint: input.sourceFingerprint,
        specFingerprint,
        estimatedMediaCopyBytes,
        reused,
        warnings,
        signal: input.signal,
      }));
    }
    return { adapterVersion: CAPCUT_CLI_VERSION, estimatedMediaCopyBytes: estimatedTotalBytes, drafts: results };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
