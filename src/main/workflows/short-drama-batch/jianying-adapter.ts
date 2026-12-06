import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { resolveFfprobePath } from "../../media/ffmpeg";
import { computeWorkflowFingerprint } from "../artifact-store";
import { assembleMultiTimelineDraft, validateMultiTimelineDraft, type TimelineCheck } from "./multi-timeline-assembler";

/**
 * 草稿已经落盘、但后续检查没通过时的错误。带草稿路径，是因为失败现场的轨结构
 * 恰恰是排查依据——端口拿到它就能把 `capcut tracks` 的结果记进诊断里，
 * 而不是让用户自己去找那个目录。
 */
export class NativeDraftError extends Error {
  constructor(
    message: string,
    readonly draftPath: string,
    readonly stage: "lint" | "version" | "structure" | "content",
  ) {
    super(message);
    this.name = "NativeDraftError";
  }
}

export const CAPCUT_CLI_VERSION = "0.36.0";
export const DEFAULT_MAX_NATIVE_COPY_BYTES = 15 * 1024 * 1024 * 1024;

export interface NativeTimelineCaption {
  startMs: number;
  endMs: number;
  text: string;
}

/**
 * 素材帧率和画布帧率是否不一致（§26.118）。
 *
 * 剪映按素材自己的帧率解释 `startMs/endMs`：25fps 的素材放进 30fps 的画布，
 * 剪映会自动补帧或丢帧，草稿里的时长和 CEP 里写的时间码就不再逐帧一致。
 * 这里只负责**如实报告**，不做换算——我们的时间码是用户拍板过的，改它等于改内容。
 */
export function fpsDiffersFromCanvas(segmentFps: number, canvasFps: number): boolean {
  // 两个都是正数才比较：素材帧率未知（0/NaN）时不判。
  if (!Number.isFinite(segmentFps) || !Number.isFinite(canvasFps)) return false;
  if (segmentFps <= 0 || canvasFps <= 0) return false;
  // 容差 0.05：29.97/23.976 与整数帧率在剪映里是一回事（差 0.024–0.03），
  // 而 25 与 30 差 5，远在容差之外。
  return Math.abs(segmentFps - canvasFps) > 0.05;
}

export interface NativeTimelineSegment {
  sourcePath: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** 计划里这段是静音的（`audioMode: "mute"`）：草稿里要把音量按到 0，否则剪映会出声（§26.117）。 */
  muted?: boolean;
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
    items: Array<{ path?: string; text?: string; start: number; duration: number; sourceStart?: number; type?: "video" | "photo"; volume?: number }>;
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
      // 只有静音段才写 0：其它段不写，让 capcut-cli 用它的默认 1。
      ...(segment.muted ? { volume: 0 } : {}),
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
  mtime?: string;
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
  /** Timeline this variant lives on inside the shared draft; the editor shows one tab per timeline. */
  timelineId: string;
  timelineName: string;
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

export interface NativeMultiTimelineResult {
  draftName: string;
  draftPath: string;
  mainTimelineId: string;
  timelineCount: number;
}

interface DraftSidecar {
  schemaVersion: 2;
  workflowRunId: string;
  projectId: string;
  sourceFingerprint: string;
  batchSpecFingerprint: string;
  variantSpecFingerprints: Record<string, string>;
  timelines: Array<{ timelineId: string; name: string; variantId: string; durationUs: number }>;
  draftName: string;
  capcutCliVersion: string;
  status: "created_pending_lint" | "ready" | "lint_failed";
  generatedAt: string;
  mediaCopyBytes?: number;
  error?: string;
}

function resolveCapcutPackageRoot(): string {
  const appPath = app.getAppPath();
  const root = appPath.toLowerCase().endsWith(".asar")
    ? path.join(path.dirname(appPath), "app.asar.unpacked")
    : appPath;
  return path.join(root, "node_modules", "capcut-cli");
}

export function resolveJianyingDraftsDir(): string {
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

/** Every capcut-cli command prints one JSON document; measured runs stay far below this. */
export const DEFAULT_CAPCUT_STDOUT_LIMIT_BYTES = 4 * 1024 * 1024;
/** Media copies for a long batch dominate the runtime, so the wall clock is generous but bounded. */
export const DEFAULT_CAPCUT_TIMEOUT_MS = 20 * 60 * 1000;

function readPositiveIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * The CLI caps are a safety valve, not a product limit: a draft library large enough to truncate the
 * project listing, or a batch slow enough to hit the wall clock, must be adjustable without a rebuild.
 */
export function resolveCapcutCliLimits(env: NodeJS.ProcessEnv = process.env): { timeoutMs: number; stdoutLimitBytes: number } {
  return {
    timeoutMs: readPositiveIntEnv(env, "MUXI_CAPCUT_CLI_TIMEOUT_MS", DEFAULT_CAPCUT_TIMEOUT_MS),
    stdoutLimitBytes: readPositiveIntEnv(env, "MUXI_CAPCUT_CLI_STDOUT_LIMIT_BYTES", DEFAULT_CAPCUT_STDOUT_LIMIT_BYTES),
  };
}

function runCapcutCli(cliPath: string, args: string[], signal: AbortSignal): Promise<CliResult> {
  if (signal.aborted) return Promise.reject(new Error("剪映草稿生成已取消"));
  const { timeoutMs, stdoutLimitBytes } = resolveCapcutCliLimits();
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
      if (stdout.length > stdoutLimitBytes) {
        child.kill();
        finish(new Error("capcut-cli 输出超过安全上限 " + String(stdoutLimitBytes) + " 字节；如草稿库确实很大，可用 MUXI_CAPCUT_CLI_STDOUT_LIMIT_BYTES 调整后重试"));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-64 * 1024);
    });
    child.on("error", (error) => finish(new Error(`无法启动 capcut-cli：${error.message}`)));
    child.on("close", (status) => {
      if (signal.aborted) finish(new Error("剪映草稿生成已取消"));
      else if (timedOut) finish(new Error("capcut-cli 执行超过 " + String(Math.round(timeoutMs / 60000)) + " 分钟，已停止；如草稿很大，可用 MUXI_CAPCUT_CLI_TIMEOUT_MS 调整后重试"));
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

function timelineLabel(index: number, title: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 12).trim();
  return `${String(index + 1).padStart(2, "0")}-${cleaned || "成片"}`;
}

async function directorySize(target: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => null);
  if (!entries) return 0;
  for (const entry of entries) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) total += await directorySize(child);
    else if (entry.isFile()) total += (await fs.stat(child).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function writeSidecar(draftPath: string, sidecar: DraftSidecar, flag: string): Promise<void> {
  await fs.writeFile(path.join(draftPath, ".muxi-workflow.json"), JSON.stringify(sidecar, null, 2), { encoding: "utf8", flag });
}

async function verifyAndDescribeMultiTimelineDraft(input: {
  cliPath: string;
  packageVersion: string;
  draftPath: string;
  draftName: string;
  workflowRunId: string;
  projectId: string;
  sourceFingerprint: string;
  batchSpecFingerprint: string;
  variantSpecFingerprints: Record<string, string>;
  timelines: Array<{ timelineId: string; name: string; variantId: string; durationUs: number }>;
  mediaCopyBytes: number;
  mediaCopyBytesByVariant: Map<string, number>;
  reused: boolean;
  warnings: string[];
  signal: AbortSignal;
}): Promise<{ results: NativeJianyingDraftResult[]; checks: TimelineCheck[] }> {
  const baseSidecar = {
    schemaVersion: 2 as const,
    workflowRunId: input.workflowRunId,
    projectId: input.projectId,
    sourceFingerprint: input.sourceFingerprint,
    batchSpecFingerprint: input.batchSpecFingerprint,
    variantSpecFingerprints: input.variantSpecFingerprints,
    timelines: input.timelines,
    draftName: input.draftName,
    capcutCliVersion: input.packageVersion,
    mediaCopyBytes: input.mediaCopyBytes,
  };
  const lintRun = await runCapcutCli(input.cliPath, ["lint", input.draftPath, "--no-probe"], input.signal);
  if (lintRun.status === null || lintRun.status >= 2) {
    await writeSidecar(input.draftPath, {
      ...baseSidecar,
      status: "lint_failed",
      generatedAt: new Date().toISOString(),
      error: lintRun.stderr.slice(-1200),
    }, "w");
    throw new NativeDraftError(`剪映草稿结构检查失败（退出码 ${String(lintRun.status)}）：${lintRun.stderr.slice(-1200)}`, input.draftPath, "lint");
  }
  const lint = parseJson<LintResult>(lintRun.stdout, "lint");
  const versionRun = await runCapcutCli(input.cliPath, ["version", input.draftPath], input.signal);
  if (versionRun.status !== 0) {
    throw new NativeDraftError(`无法读取剪映草稿版本信息：${versionRun.stderr.slice(-1000)}`, input.draftPath, "version");
  }
  const version = parseJson<VersionResult>(versionRun.stdout, "version");
  if (version.app_source !== "lv" || !version.app_version?.startsWith("5.9")) throw new NativeDraftError("生成结果未继承可读取的剪映 5.9.x 工程模板；拒绝标记为剪映原生草稿", input.draftPath, "version");
  if (version.support?.write_guard === "refuse" || version.support?.status === "unsupported") throw new NativeDraftError("capcut-cli 判定当前剪映版本/工程结构不支持安全写入；没有使用 --force-write 绕过保护", input.draftPath, "version");

  // Re-read the assembled layout from disk: a draft that claims N timelines but holds one is
  // exactly the failure this check exists to catch, so the sidecar is never trusted here.
  const checks = await validateMultiTimelineDraft(input.draftPath);
  const failed = checks.filter((check) => !check.passed);
  if (failed.length > 0) {
    const detail = failed.map((check) => `${check.id}: ${check.detail}`).join("；");
    await writeSidecar(input.draftPath, {
      ...baseSidecar,
      status: "lint_failed",
      generatedAt: new Date().toISOString(),
      error: detail.slice(-1200),
    }, "w");
    throw new NativeDraftError(`多时间线结构自查未通过：${detail}`, input.draftPath, "structure");
  }
  const timelineFile = path.join(input.draftPath, "draft_content.json");
  if (!await fs.stat(timelineFile).then((stat) => stat.isFile()).catch(() => false)) throw new NativeDraftError("生成目录中没有剪映原生时间线文件", input.draftPath, "content");
  const warnings = [...input.warnings, ...(Array.isArray(version.support?.notes) ? version.support!.notes! : [])];
  const results: NativeJianyingDraftResult[] = input.timelines.map((timeline) => ({
    variantId: timeline.variantId,
    draftName: input.draftName,
    draftPath: input.draftPath,
    timelineFile,
    timelineId: timeline.timelineId,
    timelineName: timeline.name,
    capcutCliVersion: input.packageVersion,
    appVersion: version.app_version ?? null,
    appName: version.app || version.app_source || "unknown",
    supportStatus: version.support?.status || "unknown",
    writeGuard: version.support?.write_guard || "unknown",
    // status is non-null here: a spawn that never closed was rejected above.
    lintExitCode: lintRun.status ?? 1,
    lintSummary: lint.summary || null,
    estimatedMediaCopyBytes: input.mediaCopyBytesByVariant.get(timeline.variantId) ?? 0,
    reused: input.reused,
    warnings,
  }));
  await writeSidecar(input.draftPath, { ...baseSidecar, status: "ready", generatedAt: new Date().toISOString() }, "w");
  return { results, checks };
}

/**
 * 内置剪映 5.9.0 最小合法骨架（用于独立草稿包模式或无 5.9.x 种子的隔离目录）。
 * 经 capcut-cli 0.36.0 `version` 实测返回 app_source=lv, app_version=5.9.0, support.write_guard=ok。
 */
function buildBundledJianyingSeedContent(): Record<string, unknown> {
  return {
    id: "",
    name: "",
    duration: 0,
    fps: 30,
    canvas_config: { width: 1080, height: 1920, ratio: "9:16" },
    platform: {
      app_source: "lv",
      app_version: "5.9.0",
      os: process.platform === "darwin" ? "mac" : "windows",
    },
    tracks: [],
    materials: {
      videos: [],
      audios: [],
      texts: [],
      stickers: [],
      video_effects: [],
      transitions: [],
      masks: [],
      chromas: [],
      audio_fades: [],
      audio_effects: [],
      canvases: [],
      speeds: [],
      sound_channel_mappings: [],
      vocal_separations: [],
      placeholders: [],
      common_mask: [],
    },
    extra_info: { created_via: "capcut-cli" },
  };
}

/** 写入草稿库前备份 root_meta_info.json（AGENTS.md §6 硬要求）。 */
async function backupRootMetaInfo(draftsDir: string): Promise<void> {
  const metaPath = path.join(draftsDir, "root_meta_info.json");
  if (!await fs.stat(metaPath).then((stat) => stat.isFile()).catch(() => false)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(draftsDir, `root_meta_info.json.muxi-${stamp}.bak`);
  await fs.copyFile(metaPath, backupPath);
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
  /** 可选自定义输出草稿目录；省略时写入系统默认剪映草稿库。 */
  draftsDir?: string;
  /** 显式允许在目标库无 5.9.x 种子时使用内置剪映 5.9.0 最小骨架（默认 false，严守系统库守卫）。 */
  allowBundledSeed?: boolean;
}): Promise<{
  adapterVersion: string;
  estimatedMediaCopyBytes: number;
  drafts: NativeJianyingDraftResult[];
  multiTimeline: NativeMultiTimelineResult;
  checks: TimelineCheck[];
}> {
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
  const jianyingDraftsDir = input.draftsDir ? path.resolve(input.draftsDir) : resolveJianyingDraftsDir();
  const allowBundledSeed = input.allowBundledSeed === true;
  const seedWarnings: string[] = [];
  try {
    if (input.draftsDir) {
      await fs.mkdir(jianyingDraftsDir, { recursive: true });
    }
    await backupRootMetaInfo(jianyingDraftsDir);

    // Check for the user's existing managed draft store before writing any projects.
    const projectsRun = await runCapcutCli(cliPath, ["projects", "--drafts", jianyingDraftsDir], input.signal);
    if (projectsRun.status !== 0 && !allowBundledSeed) throw new Error(`无法定位剪映草稿库：${projectsRun.stderr.slice(-1000)}`);
    const store: CliProjectsResult = projectsRun.status === 0
      ? parseJson<CliProjectsResult>(projectsRun.stdout, "projects")
      : { ok: true, projects: [] };
    const compatibleSeeds: Array<{ path: string; appVersion: string; mtime: number; own: boolean }> = [];
    for (const project of store.projects || []) {
      const versionRun = await runCapcutCli(cliPath, ["version", project.path], input.signal);
      if (versionRun.status !== 0) {
        if (allowBundledSeed) continue;
        throw new Error("剪映草稿库包含加密或不可读取的工程，无法可靠判断当前编辑器版本；为避免写入错误版本，本次原生导出已停止");
      }
      const version = parseJson<VersionResult>(versionRun.stdout, "version");
      if (version.app_source === "unknown") {
        if (allowBundledSeed) continue;
        throw new Error("剪映草稿库包含无法识别编辑器来源的工程；为避免模板选择歧义，本次原生导出已停止");
      }
      if (version.app_source !== "lv") {
        if (allowBundledSeed) continue;
        throw new Error("剪映草稿库中混入了非剪映工程；为避免 CLI 选错模板，本次原生草稿生成已停止");
      }
      if (!version.app_version?.startsWith("5.9")) {
        if (allowBundledSeed) continue;
        throw new Error(`当前剪映草稿库可读取的版本为 ${version.app_version || "unknown"}，适配器当前只允许使用 5.9.x 工程作为模板；版本识别不等于桌面导入验收`);
      }
      if (version.support?.write_guard === "refuse") {
        if (allowBundledSeed) continue;
        throw new Error("capcut-cli 对当前剪映草稿库给出 refuse 写入保护；未创建任何原生工程");
      }
      compatibleSeeds.push({
        path: project.path,
        appVersion: version.app_version,
        mtime: Date.parse(project.mtime ?? "") || 0,
        // Never seed from a draft this adapter wrote unless it is the only option: a MUXI
        // output is derived, and stacking derivations hides schema drift.
        own: project.folder.startsWith(`MUXI-${input.projectId.slice(0, 8)}-`),
      });
    }
    let seedContent: Record<string, unknown>;
    if (compatibleSeeds.length === 0) {
      if (!allowBundledSeed) {
        throw new Error("未找到可读取的剪映 5.9.x 模板工程。请先在本机剪映 5.9.x 中创建并保存一个空白草稿，再重试；不会使用 CapCut 模板冒充剪映工程");
      }
      seedContent = buildBundledJianyingSeedContent();
      seedWarnings.push("目标目录未找到 5.9.x 种子工程，已使用内置剪映 5.9.0 兼容骨架生成草稿（未改动系统高版本加密草稿库）");
    } else {
      // --template auto resolves the seed from the store around --out, and --out is a scratch
      // directory, so auto silently falls back to capcut-cli's bundled CapCut 6.5.0 skeleton.
      // The seed is therefore chosen here and passed by path.
      const seedDraftPath = path.dirname(
        [...compatibleSeeds].sort((left, right) => (left.own === right.own ? right.mtime - left.mtime : left.own ? 1 : -1) || left.path.localeCompare(right.path))[0].path,
      );
      // --template <dir> copies the seed's content, so the seed is rebuilt as markers only:
      // version/settings survive, tracks and material references are dropped.
      seedContent = JSON.parse(await fs.readFile(path.join(seedDraftPath, "draft_content.json"), "utf8")) as Record<string, unknown>;
      seedContent.tracks = [];
      seedContent.duration = 0;
      const seedMaterials = seedContent.materials;
      if (seedMaterials && typeof seedMaterials === "object") {
        for (const value of Object.values(seedMaterials as Record<string, unknown>)) {
          if (Array.isArray(value)) value.length = 0;
        }
      }
    }
    const sanitizedSeedPath = path.join(stagingDir, "seed");
    await fs.mkdir(sanitizedSeedPath, { recursive: true });
    await fs.writeFile(path.join(sanitizedSeedPath, "draft_content.json"), JSON.stringify(seedContent), "utf8");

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

    const safeProjectName = input.projectName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 70) || "项目";
    const plans = input.variants.map((variant, index) => {
      const first = variant.segments[0];
      if (!first) throw new Error(`方案没有时间线片段：${variant.id}`);
      const displayName = `MUXI ${safeProjectName} ${index + 1}`;
      const spec = buildCapcutTimelineSpec({
        // Stage directory name only: the human-facing name goes in displayName, and the
        // assembled timeline name comes from timelineLabel().
        draftName: `MUXI-stage-${String(index + 1).padStart(2, "0")}`,
        displayName,
        width: first.width && first.width > 0 ? Math.round(first.width) : 1920,
        height: first.height && first.height > 0 ? Math.round(first.height) : 1080,
        fps: first.fps && first.fps > 0 ? first.fps : 30,
        segments: variant.segments,
        ...(variant.outro ? { outro: variant.outro } : {}),
        ...(variant.template ? { template: variant.template } : {}),
      });
      return {
        variant,
        spec,
        specFingerprint: computeWorkflowFingerprint(spec),
        timelineName: timelineLabel(index, variant.title),
      };
    });
    const variantSpecFingerprints: Record<string, string> = {};
    for (const plan of plans) variantSpecFingerprints[plan.variant.id] = plan.specFingerprint;
    const batchSpecFingerprint = computeWorkflowFingerprint({
      sourceFingerprint: input.sourceFingerprint,
      variants: plans.map((plan) => ({ variantId: plan.variant.id, specFingerprint: plan.specFingerprint })),
    });
    // One draft per run: every variant becomes a timeline inside it, which is the layout the
    // editor's tab bar reads.
    const draftName = `MUXI-${input.projectId.slice(0, 8)}-${input.workflowRunId.slice(0, 8)}-${batchSpecFingerprint.slice(0, 8)}`;

    const existingProjects = parseJson<CliProjectsResult>(
      (await runCapcutCli(cliPath, ["projects", draftName, "--drafts", jianyingDraftsDir], input.signal)).stdout,
      "projects",
    );
    const matchingProjects = (existingProjects.projects || []).filter((project) => project.folder === draftName);
    if (matchingProjects.length > 1) throw new Error(`发现多个同名剪映草稿目录，拒绝自动选择：${draftName}`);
    let draftPath = path.join(jianyingDraftsDir, draftName);
    let reused = false;
    const warnings: string[] = [...seedWarnings];
    let timelines = plans.map((plan) => ({ timelineId: "", name: plan.timelineName, variantId: plan.variant.id, durationUs: 0 }));
    let mainTimelineId = "";
    let mediaCopyBytes = 0;
    let structuralChecks: TimelineCheck[] = [];

    if (matchingProjects.length === 1) {
      const existingPath = path.dirname(matchingProjects[0].path);
      const sidecar = await loadSidecar(existingPath);
      const sameRun = sidecar !== null &&
        sidecar.schemaVersion === 2 &&
        sidecar.workflowRunId === input.workflowRunId &&
        sidecar.projectId === input.projectId &&
        sidecar.sourceFingerprint === input.sourceFingerprint &&
        sidecar.batchSpecFingerprint === batchSpecFingerprint &&
        sidecar.capcutCliVersion === CAPCUT_CLI_VERSION &&
        ["ready", "created_pending_lint", "lint_failed"].includes(sidecar.status) &&
        Object.keys(variantSpecFingerprints).length === Object.keys(sidecar.variantSpecFingerprints).length &&
        Object.entries(variantSpecFingerprints).every(([id, fingerprint]) => sidecar.variantSpecFingerprints[id] === fingerprint);
      if (!sameRun) throw new Error(`剪映草稿目录已存在但不是同一工作流的可验证产物，拒绝覆盖：${existingPath}`);
      draftPath = existingPath;
      reused = true;
      timelines = sidecar.timelines;
      mainTimelineId = sidecar.timelines[0]?.timelineId ?? "";
      mediaCopyBytes = sidecar.mediaCopyBytes ?? 0;
      const verified = await verifyAndDescribeMultiTimelineDraft({
        cliPath,
        packageVersion: CAPCUT_CLI_VERSION,
        draftPath,
        draftName,
        workflowRunId: input.workflowRunId,
        projectId: input.projectId,
        sourceFingerprint: input.sourceFingerprint,
        batchSpecFingerprint,
        variantSpecFingerprints,
        timelines,
        mediaCopyBytes,
        mediaCopyBytesByVariant: new Map(plans.map((plan) => [plan.variant.id, 0])),
        reused: true,
        warnings,
        signal: input.signal,
      });
      return {
        adapterVersion: CAPCUT_CLI_VERSION,
        estimatedMediaCopyBytes: mediaCopyBytes,
        drafts: verified.results,
        multiTimeline: { draftName, draftPath, mainTimelineId, timelineCount: timelines.length },
        checks: verified.checks,
      };
    }

    if (await fs.stat(draftPath).then(() => true).catch(() => false)) {
      throw new Error(`剪映草稿目录已存在但没有本工作流的校验记录，拒绝覆盖或删除：${draftPath}`);
    }
    const stageDirs: string[] = [];
    const mediaCopyBytesByVariant = new Map<string, number>();
    let assembly: Awaited<ReturnType<typeof assembleMultiTimelineDraft>>;
    try {
      for (const [index, plan] of plans.entries()) {
        if (input.signal.aborted) throw new Error("剪映草稿生成已取消");
        const stagePath = path.join(stagingDir, `variant-${index + 1}`);
        const specPath = path.join(stagingDir, `variant-${index + 1}.json`);
        await fs.writeFile(specPath, JSON.stringify(plan.spec, null, 2), "utf8");
        const compile = await runCapcutCli(
          cliPath,
          ["compile", specPath, "--out", stagePath, "--template", sanitizedSeedPath, "--jianying"],
          input.signal,
        );
        if (compile.status !== 0) {
          throw new Error(`剪映草稿生成失败（退出码 ${String(compile.status)}）：${compile.stderr.slice(-1500)}`);
        }
        const compiled = parseJson<CompileResult>(compile.stdout, "compile");
        if (!compiled.ok || !compiled.draft_path || path.resolve(compiled.draft_path) !== path.resolve(stagePath)) {
          throw new Error("capcut-cli 返回的草稿路径或生成状态无效");
        }
        if (compiled.warnings?.length) warnings.push(...compiled.warnings);
        const resolvedStage = path.resolve(compiled.draft_path);
        stageDirs.push(resolvedStage);
        mediaCopyBytesByVariant.set(plan.variant.id, await directorySize(path.join(resolvedStage, "assets")));
      }
      assembly = await assembleMultiTimelineDraft({
        stageDraftPaths: stageDirs,
        outDir: draftPath,
        names: plans.map((plan) => plan.timelineName),
        metaFromDraftPath: stageDirs[0],
        mediaRelocation: { sourceDirs: stageDirs },
      });
      timelines = assembly.timelines.map((timeline, index) => ({
        timelineId: timeline.timelineId,
        name: timeline.name,
        variantId: plans[index].variant.id,
        durationUs: timeline.durationUs,
      }));
      mainTimelineId = assembly.mainTimelineId;
      mediaCopyBytes = assembly.mediaCopyBytes;
      structuralChecks = assembly.checks;
      const registered = parseJson<CliProjectsResult>(
        (await runCapcutCli(cliPath, ["projects", draftName, "--drafts", jianyingDraftsDir], input.signal)).stdout,
        "projects",
      );
      const registeredMatches = (registered.projects || []).filter(
        (project) => project.folder === draftName && path.resolve(path.dirname(project.path)) === draftPath,
      );
      if (registeredMatches.length !== 1) throw new Error("剪映草稿未能在本机草稿库中唯一定位，已停止后续处理");
    } catch (error) {
      const cleanupError = await removeFailedDraftDirectory(jianyingDraftsDir, draftName);
      const suffix = cleanupError
        ? `；本次未完成的草稿目录清理失败，请手动删除 ${draftPath}：${cleanupError}`
        : "；已清理本次未完成的草稿目录，可直接重试同一批次";
      throw new Error(`${(error as Error).message}${suffix}`);
    }

    const verified = await verifyAndDescribeMultiTimelineDraft({
      cliPath,
      packageVersion: CAPCUT_CLI_VERSION,
      draftPath,
      draftName,
      workflowRunId: input.workflowRunId,
      projectId: input.projectId,
      sourceFingerprint: input.sourceFingerprint,
      batchSpecFingerprint,
      variantSpecFingerprints,
      timelines,
      mediaCopyBytes,
      mediaCopyBytesByVariant,
      reused: false,
      warnings,
      signal: input.signal,
    });
    return {
      adapterVersion: CAPCUT_CLI_VERSION,
      estimatedMediaCopyBytes: mediaCopyBytes,
      drafts: verified.results,
      multiTimeline: { draftName, draftPath, mainTimelineId, timelineCount: timelines.length },
      checks: structuralChecks.length > 0 ? structuralChecks : verified.checks,
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
