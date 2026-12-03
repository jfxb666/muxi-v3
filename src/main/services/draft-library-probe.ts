import { spawn } from "node:child_process";
import path from "node:path";

/**
 * 草稿库体检：把适配器启动时才会撞上的「草稿库守卫」提前问一次。
 *
 * 为什么要有这个模块：适配器在 `createNativeJianyingDrafts` 里会遍历整个草稿库，
 * 对每个工程跑 `capcut version`，只要有一个工程是剪映 11.x 加密/不可读，就整体停止
 * （「剪映草稿库包含加密或不可读取的工程…」）。等到那时候用户已经点了「开始交付」，
 * 拿到的是一个失败任务。预检里先问一次，才能把「环境要整理」这件事说在前面。
 *
 * 只读：不写草稿、不改库、不删任何东西。
 */

export type DraftCliOutcome = { status: number; stdout: string; stderr: string };

export type DraftCliRunner = (args: string[]) => Promise<DraftCliOutcome>;

export interface DraftLibraryProbeResult {
  /** 实际问过的工程数（受 maxProjects 限制）。 */
  scanned: number;
  /** 库里的工程总数（`capcut projects` 报的）。 */
  total: number;
  /** `capcut version` 非 0：加密或不可读。 */
  unreadable: string[];
  /** `app_source === "unknown"`：认不出编辑器来源。 */
  unknownSource: string[];
  /** `app_source` 不是 `lv`：混进别的工程。 */
  nonJianying: string[];
  /** 不是 5.9.x：适配器只接受 5.9.x 作模板。 */
  unsupportedVersion: string[];
  /** `write_guard === "refuse"`：CLI 自己拒绝写这个库。 */
  writeGuardRefused: string[];
  /** 可作为模板的工程数：剪映 5.9.x 且未被 refuse。为 0 时适配器一定写不了。 */
  compatibleSeeds: number;
  /** 四项都为空才为 true。 */
  ok: boolean;
}

export interface DraftLibraryProbeOptions {
  draftsDir: string;
  run: DraftCliRunner;
  /** 最多问几个工程；默认 20。库很大时不至于把预检拖成几十秒。 */
  maxProjects?: number;
}

interface ProjectsOutput {
  projects?: Array<{ path?: string; mtime?: string }>;
}

interface VersionOutput {
  app_source?: string;
  app_version?: string;
  support?: { write_guard?: string };
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function probeDraftLibrary(options: DraftLibraryProbeOptions): Promise<DraftLibraryProbeResult> {
  const maxProjects = options.maxProjects ?? 20;
  const empty: DraftLibraryProbeResult = {
    scanned: 0,
    total: 0,
    unreadable: [],
    unknownSource: [],
    nonJianying: [],
    unsupportedVersion: [],
    writeGuardRefused: [],
    compatibleSeeds: 0,
    ok: true,
  };

  const listing = await options.run(["projects", "--drafts", options.draftsDir]);
  if (listing.status !== 0) {
    // 连库都列不出来：这属于「读不到库」，不是「库里有坏工程」，交给上层当环境问题处理。
    return {
      ...empty,
      ok: false,
      unreadable: [],
      unknownSource: [],
      nonJianying: [],
      unsupportedVersion: [],
      writeGuardRefused: [],
    };
  }
  const store = parseJson<ProjectsOutput>(listing.stdout);
  const projects = (store?.projects ?? []).filter((project): project is { path: string } =>
    typeof project?.path === "string" && project.path.length > 0,
  );

  const result: DraftLibraryProbeResult = { ...empty, total: projects.length };
  for (const project of projects.slice(0, maxProjects)) {
    result.scanned += 1;
    const version = await options.run(["version", project.path]);
    if (version.status !== 0) {
      result.unreadable.push(project.path);
      continue;
    }
    const parsed = parseJson<VersionOutput>(version.stdout);
    if (!parsed) {
      result.unknownSource.push(project.path);
      continue;
    }
    if (parsed.app_source === "unknown") {
      result.unknownSource.push(project.path);
      continue;
    }
    if (parsed.app_source !== "lv") {
      result.nonJianying.push(project.path);
      continue;
    }
    const isFiveNine = parsed.app_version?.startsWith("5.9") === true;
    if (!isFiveNine) result.unsupportedVersion.push(project.path);
    const refused = parsed.support?.write_guard === "refuse";
    if (refused) result.writeGuardRefused.push(project.path);
    if (isFiveNine && !refused) result.compatibleSeeds += 1;
  }

  result.ok =
    result.compatibleSeeds > 0 &&
    result.unreadable.length === 0 &&
    result.unknownSource.length === 0 &&
    result.nonJianying.length === 0 &&
    result.unsupportedVersion.length === 0 &&
    result.writeGuardRefused.length === 0;
  return result;
}

/** 一句话说清「哪里不合格、该怎么修」，给预检和错误提示共用。 */
export function summarizeDraftLibrary(result: DraftLibraryProbeResult): string {
  if (result.ok) return `草稿库可用（检查了 ${result.scanned}/${result.total} 个工程）`;
  const parts: string[] = [];
  if (result.unreadable.length > 0) {
    parts.push(`${result.unreadable.length} 个工程加密或不可读（如 ${path.basename(result.unreadable[0])}）`);
  }
  if (result.unknownSource.length > 0) parts.push(`${result.unknownSource.length} 个工程认不出编辑器来源`);
  if (result.nonJianying.length > 0) parts.push(`${result.nonJianying.length} 个不是剪映工程`);
  if (result.unsupportedVersion.length > 0) parts.push(`${result.unsupportedVersion.length} 个不是 5.9.x`);
  if (result.writeGuardRefused.length > 0) parts.push("CLI 对这个库给出 refuse 写入保护");
  if (result.compatibleSeeds === 0) parts.push("库里没有 5.9.x 种子工程（适配器需要可读的 5.9.x 工程作模板）");
  return `草稿库不合格：${parts.join("；")}。先整理或换一个草稿库，再点「开始交付」`;
}

/**
 * 默认跑法：与适配器同源——用当前 Node/Electron 可执行文件拉起 capcut-cli 的 dist/index.js。
 * 单独抽出来是为了让预检不必依赖适配器内部实现，也让测试能整体替换。
 */
export function createDraftCliRunner(cliPath: string, environment: NodeJS.ProcessEnv = process.env): DraftCliRunner {
  return (args: string[]) =>
    new Promise<DraftCliOutcome>((resolve) => {
      const child = spawn(process.execPath, [cliPath, ...args], {
        windowsHide: true,
        env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        resolve({ status: 127, stdout, stderr: `${stderr}${error.message}` });
      });
      child.on("close", (code) => {
        resolve({ status: code ?? 1, stdout, stderr });
      });
    });
}

/** capcut-cli 的入口路径（与适配器 `resolveCapcutPackageRoot` 同一约定）。 */
export function defaultCapcutCliPath(): string {
  return path.join(process.cwd(), "node_modules", "capcut-cli", "dist", "index.js");
}
