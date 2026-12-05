import fs from "node:fs";
import path from "node:path";
import { DeliveryError } from "../edit-plan/errors";
import { getDatabase } from "../database/connection";
import { resolveJianyingDraftsDir } from "../workflows/short-drama-batch/jianying-adapter";
import { getEditPlan, type EditPlanView } from "./edit-plan-service";
import type { DeliveryTarget } from "../edit-plan/schemas";
import {
  createDraftCliRunner,
  defaultCapcutCliPath,
  probeDraftLibrary,
  summarizeDraftLibrary,
  type DraftLibraryProbeResult,
} from "./draft-library-probe";

/**
 * 交付预检（SPEC-10 §25.16）。
 *
 * 目的：把「跑完才 failed」提前成「点之前就说清楚」。这里只做**能负得起责任**的检查：
 * 文件在不在、目录能不能写、二进制在不在、磁盘够不够。**不**在这里验素材哈希
 * （那是 L3 校验的事，重算一遍 3GB 素材会让预检变成第二个长任务）。
 */

export type PreflightStatus = "pass" | "warn" | "fail";

export interface PreflightCheck {
  id: string;
  label: string;
  status: PreflightStatus;
  message: string;
  evidence?: Record<string, unknown>;
}

export interface PreflightResult {
  editPlanId: string;
  /** 这份快照覆盖了哪些目标；startDelivery 会核对，避免拿只查过 MP4 的快照去放行剪映。 */
  targets: DeliveryTarget[];
  /** 快照对应的 CEP 内容指纹；计划被改过就必须重跑预检。 */
  specSha256: string;
  ready: boolean;
  estimatedBytes: number;
  checks: PreflightCheck[];
  checkedAt: string;
}

const PROBE_PREFIX = ".muxi-preflight-";

function probeWritable(dir: string): { ok: boolean; error?: string } {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `${PROBE_PREFIX}${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 只认「磁盘上真实存在」的证据：读 node_modules/capcut-cli/package.json。
 * 用文件读而不是 require 解析，是为了避开 CJS/ESM 两种运行时的 require 差异——
 * 预检本身不该因为模块系统不同而撒谎。
 */
function readCapcutCliVersion(): string | null {
  const manifest = path.join(process.cwd(), "node_modules", "capcut-cli", "package.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as { version?: string };
    return parsed.version ?? null;
  } catch {
    return null;
  }
}
function freeDiskBytes(dir: string): number | null {
  try {
    const stats = fs.statfsSync(dir);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

/** 粗估成片体积：视频按 8Mbps、音频按 profile，足够判断「会不会写到一半没空间」。 */
export function estimateMp4Bytes(plan: EditPlanView): number {
  const mp4 = plan.spec.delivery.mp4;
  const videoBps = 8_000_000;
  const audioBps = mp4.audioBitrateKbps * 1000;
  return Math.ceil(((plan.expectedDurationMs / 1000) * (videoBps + audioBps)) / 8);
}

export function sourcesPresent(plan: EditPlanView, projectRoot: string): PreflightCheck {
  const missing: string[] = [];
  // 片尾/模板是独立轨，素材不在 sources 里（§26.95）：不查它们，预检全绿而交付必败。
  const relPaths = plan.spec.sources.map((source) => source.relPath);
  for (const overlay of [plan.spec.outro, plan.spec.template]) {
    if (overlay?.relPath && !relPaths.includes(overlay.relPath)) relPaths.push(overlay.relPath);
  }
  for (const relPath of relPaths) {
    const absolute = path.join(projectRoot, relPath);
    try {
      fs.accessSync(absolute, fs.constants.R_OK);
    } catch {
      missing.push(relPath);
    }
  }
  return missing.length === 0
    ? {
        id: "sources_present",
        label: "素材可读",
        status: "pass",
        message: `${relPaths.length} 个素材（含片尾/模板）全部可读`,
        evidence: { count: relPaths.length },
      }
    : {
        id: "sources_present",
        label: "素材可读",
        status: "fail",
        message: `${missing.length} 个素材读不到：${missing.slice(0, 3).join("、")}${missing.length > 3 ? "…" : ""}`,
        evidence: { missing },
      };
}

function projectRootOf(plan: EditPlanView): string {
  const row = getDatabase()
    .prepare("SELECT root_path FROM projects WHERE id = ?")
    .get(plan.projectId) as { root_path: string } | undefined;
  if (!row) {
    throw new DeliveryError("project_missing", `找不到项目：${plan.projectId}`, {
      projectId: plan.projectId,
    });
  }
  return row.root_path;
}

/**
 * 异步：草稿库体检要真的去问 capcut-cli（每个工程一次 `version`）。
 * 同步版本会把主线程按在那儿几秒钟——预检的整套意义是「在点开始之前把话说清」，
 * 不能自己先把界面冻住。
 */
export async function preflightDelivery(input: {
  editPlanId: string;
  targets?: Array<"mp4" | "jianying">;
  /** 测试注入：跳过真实剪映草稿库（Windows/macOS 才有）。 */
  draftsDir?: string | null;
  /** 测试注入：覆盖 capcut-cli 版本探测结果。 */
  capcutCliVersion?: string | null;
  /** 测试注入：覆盖磁盘余量探测（默认 `statfsSync`，测试里不能依赖本机真实空间）。 */
  freeBytes?: () => number | null;
  /** 测试注入：替换草稿库体检（默认真的拉起 capcut-cli）。 */
  libraryProbe?: (draftsDir: string) => Promise<DraftLibraryProbeResult>;
  now?: string;
}): Promise<PreflightResult> {
  const plan = getEditPlan(input.editPlanId);
  const targets = input.targets ?? (["mp4", "jianying"] as const);
  const now = input.now ?? new Date().toISOString();
  const projectRoot = projectRootOf(plan);
  const checks: PreflightCheck[] = [];

  // 1) 计划状态：只有 validated / locked 能交付（与 startDelivery 的守卫同源）。
  checks.push(
    plan.status === "validated" || plan.status === "locked"
      ? { id: "plan_state", label: "计划可用", status: "pass", message: `计划状态：${plan.status}` }
      : {
          id: "plan_state",
          label: "计划可用",
          status: "fail",
          message:
            plan.status === "rejected"
              ? "计划校验未通过，先在面板上点「校验」看具体哪条不过"
              : `计划当前是 ${plan.status}，不能交付`,
          evidence: { planStatus: plan.status },
        }
  );

  // 2) 素材可读（不重算哈希）。
  checks.push(sourcesPresent(plan, projectRoot));

  const estimatedBytes = estimateMp4Bytes(plan);

  // 3) MP4 输出目录可写。
  if (targets.includes("mp4")) {
    const outputDir = path.join(projectRoot, "renders", "delivery", plan.id);
    const probe = probeWritable(outputDir);
    checks.push(
      probe.ok
        ? {
            id: "mp4_output_writable",
            label: "成片输出目录",
            status: "pass",
            message: "可写",
            evidence: { outputDir, estimatedBytes },
          }
        : {
            id: "mp4_output_writable",
            label: "成片输出目录",
            status: "fail",
            message: `不可写：${probe.error ?? "未知原因"}`,
            evidence: { outputDir },
          }
    );
    const free = input.freeBytes ? input.freeBytes() : freeDiskBytes(projectRoot);
    checks.push(
      free === null
        ? { id: "disk_space", label: "磁盘余量", status: "warn", message: "读不到磁盘余量（平台不支持 statfs）" }
        : free >= estimatedBytes * 2
          ? {
              id: "disk_space",
              label: "磁盘余量",
              status: "pass",
              message: `${(free / 1024 ** 3).toFixed(1)} GB 可用，预估需要 ${(estimatedBytes / 1024 ** 3).toFixed(2)} GB`,
              evidence: { free, estimatedBytes },
            }
          : {
              id: "disk_space",
              label: "磁盘余量",
              status: free >= estimatedBytes ? "warn" : "fail",
              message:
                free >= estimatedBytes
                  ? `只剩 ${(free / 1024 ** 3).toFixed(2)} GB，不足预估值的两倍`
                  : `只剩 ${(free / 1024 ** 3).toFixed(2)} GB，小于预估的 ${(estimatedBytes / 1024 ** 3).toFixed(2)} GB`,
              evidence: { free, estimatedBytes },
            }
    );
  }

  // 4) 剪映草稿库：解析 + 可写 + CLI 版本。
  if (targets.includes("jianying")) {
    let draftsDir: string | null = input.draftsDir ?? null;
    if (draftsDir === null) {
      try {
        draftsDir = resolveJianyingDraftsDir();
      } catch (error) {
        draftsDir = null;
        checks.push({
          id: "drafts_dir",
          label: "剪映草稿库",
          status: "fail",
          message: error instanceof Error ? error.message : "解析草稿库路径失败",
        });
      }
    }
    if (draftsDir) {
      const probe = probeWritable(draftsDir);
      checks.push(
        probe.ok
          ? { id: "drafts_dir", label: "剪映草稿库", status: "pass", message: "可写", evidence: { draftsDir } }
          : {
              id: "drafts_dir",
              label: "剪映草稿库",
              status: "fail",
              message: `不可写：${probe.error ?? "未知原因"}`,
              evidence: { draftsDir },
            }
      );
    }
    // 4b) 草稿库体检：适配器启动时才撞的「守卫」提前问一次。
    //     这一类拒绝（库里有 11.x 加密工程 / 种子不是 5.9.x / write_guard=refuse）不是重试能解决的，
    //     必须在点「开始交付」之前就说清，否则用户拿到的只是一个失败任务。
    if (draftsDir) {
      const probeLibrary = input.libraryProbe ?? ((dir: string) =>
        probeDraftLibrary({ draftsDir: dir, run: createDraftCliRunner(defaultCapcutCliPath()) }));
      try {
        const library = await probeLibrary(draftsDir);
        const summary = summarizeDraftLibrary(library);
        checks.push(
          library.ok
            ? {
                id: "draft_library",
                label: "草稿库体检",
                status: "pass",
                message: summary,
                evidence: { scanned: library.scanned, total: library.total },
              }
            : {
                id: "draft_library",
                label: "草稿库体检",
                status: "fail",
                message: summary,
                evidence: {
                  scanned: library.scanned,
                  total: library.total,
                  unreadable: library.unreadable.slice(0, 3),
                  unsupportedVersion: library.unsupportedVersion.slice(0, 3),
                  writeGuardRefused: library.writeGuardRefused.slice(0, 3),
                },
              }
        );
      } catch (error) {
        // 体检本身跑不起来（CLI 缺失/超时）不能当成「绝不可交付」，降为提醒，
        // 真正的拦截留给 capcut_cli 那一项和启动时的适配器守卫。
        checks.push({
          id: "draft_library",
          label: "草稿库体检",
          status: "warn",
          message: `无法体检草稿库：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    const version = input.capcutCliVersion === undefined ? readCapcutCliVersion() : input.capcutCliVersion;    checks.push(
      version
        ? { id: "capcut_cli", label: "capcut-cli", status: "pass", message: `已安装 ${version}`, evidence: { version } }
        : {
            id: "capcut_cli",
            label: "capcut-cli",
            status: "fail",
            message: "找不到 capcut-cli（验收环境里它通常是 devDependency）",
          }
    );
  }

  const ready = checks.every((check) => check.status !== "fail");
  return { editPlanId: plan.id, targets: [...targets], specSha256: plan.specSha256, ready, estimatedBytes, checks, checkedAt: now };
}
