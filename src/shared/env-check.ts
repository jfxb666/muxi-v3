/**
 * 环境自检的判定（纯函数）。见 SPEC §26.40。
 *
 * 为什么抽出来：真机剪映交付能不能跑、卡在哪一项，一直靠人读验收文档 §2.0 的表格。
 * 表格会过期，判定不会。这里只做判定，不碰文件系统——探测在 scripts/env-check.ts。
 *
 * 结构化入参刻意不引 `src/main/services/draft-library-probe` 的类型：
 * 脚本、preload、renderer 的 tsconfig 各有 rootDir，跨目录 import 会撞 TS6059。
 * 因此这里只声明需要的字段，调用方传进来的是结构兼容的对象。
 */

/** 适配器钉死的 CLI 版本；与 jianying-adapter 的常量由守卫测试对齐。 */
export const EXPECTED_CAPCUT_CLI_VERSION = "0.36.0";

export type EnvCheckState = "ready" | "blocked" | "unknown";

export interface EnvCheckItem {
  id: string;
  label: string;
  state: EnvCheckState;
  /** 一句话结论（含数字）。 */
  detail: string;
  /** 不可用时的下一步动作；可用时为 null。 */
  action: string | null;
}

/** 与 `DraftLibraryProbeResult` 结构兼容的最小子集。 */
export interface LibraryFacts {
  scanned: number;
  total: number;
  ok: boolean;
  unreadable: number;
  unknownSource: number;
  nonJianying: number;
  unsupportedVersion: number;
  writeGuardRefused: number;
  compatibleSeeds: number;
}

export interface EnvCheckInput {
  /** capcut-cli 版本（读 package.json，不 spawn）；没装为 null。 */
  capcutVersion: string | null;
  /** 适配器钉死的 CLI 版本。 */
  expectedCapcutVersion: string;
  draftsDirExists: boolean;
  /** 草稿库体检结果；目录不存在或没跑成功为 null。 */
  library: LibraryFacts | null;
  /** ffmpeg 版本行；拿不到为 null。 */
  ffmpegVersion: string | null;
}

export interface EnvCheckReport {
  state: EnvCheckState;
  headline: string;
  items: EnvCheckItem[];
  canDeliverJianying: boolean;
}

/** CLI 版本必须与适配器钉死的一致：不一致时适配器启动即停。 */
export function cliState(version: string | null, expected: string): EnvCheckItem {
  const id = "capcut_cli";
  const label = "capcut-cli";
  if (version === null) {
    return { id, label, state: "blocked", detail: "没有装（找不到 node_modules/capcut-cli/package.json）", action: "装依赖：npm install；打包态请用官方安装包" };
  }
  if (version !== expected) {
    return { id, label, state: "blocked", detail: `版本 ${version}，适配器要求 ${expected}`, action: `把 capcut-cli 固定到 ${expected}，否则适配器启动即停` };
  }
  return { id, label, state: "ready", detail: `版本 ${version}`, action: null };
}

/** 草稿库：目录在不在、库里有没有可用的 5.9.x 种子。 */
export function libraryState(draftsDirExists: boolean, library: LibraryFacts | null): EnvCheckItem {
  const id = "draft_library";
  const label = "草稿库";
  if (!draftsDirExists) {
    return { id, label, state: "blocked", detail: "目录不存在：本机没装过剪映，或从未打开过草稿", action: "用剪映打开一次工程生成草稿库，再重跑本命令" };
  }
  if (library === null) {
    return { id, label, state: "unknown", detail: "目录在，但没有体检结果（CLI 调用失败）", action: "先解决 capcut-cli 那一项，再重跑本命令" };
  }
  if (library.ok) {
    return { id, label, state: "ready", detail: `可用，检查了 ${library.scanned}/${library.total} 个工程`, action: null };
  }
  // 原因逐条列：只说「不合格」用户没法动手。
  const parts: string[] = [];
  if (library.unreadable > 0) parts.push(`${library.unreadable} 个加密或不可读`);
  if (library.unknownSource > 0) parts.push(`${library.unknownSource} 个认不出来源`);
  if (library.nonJianying > 0) parts.push(`${library.nonJianying} 个不是剪映工程`);
  if (library.unsupportedVersion > 0) parts.push(`${library.unsupportedVersion} 个不是 5.9.x`);
  if (library.writeGuardRefused > 0) parts.push("CLI 拒绝写入这个库（write_guard=refuse）");
  if (library.compatibleSeeds === 0) parts.push("没有 5.9.x 种子");
  const action =
    library.compatibleSeeds === 0
      ? "用剪映 5.9.x 打开一个工程生成模板，或换一个只含 5.9.x 的草稿库"
      : "把不合格工程挪出这个库，只留 5.9.x 可读工程";
  return { id, label, state: "blocked", detail: `不可用：${parts.join("；")}`, action };
}

export function ffmpegState(version: string | null): EnvCheckItem {
  const id = "ffmpeg";
  const label = "FFmpeg";
  if (version === null) {
    return { id, label, state: "blocked", detail: "拿不到版本（渲染与 QA 都要它）", action: "确认 ffmpeg 在 PATH 里，或项目自带 ffmpeg 可用" };
  }
  const first = version.trim().split("\n")[0] ?? version;
  return { id, label, state: "ready", detail: first, action: null };
}

/**
 * 汇总：任一 blocked → blocked（真机交付一定跑不通）；否则任一 unknown → unknown
 * （不知道就别报好消息）；全 ready → ready。
 */
export function buildEnvCheckReport(input: EnvCheckInput): EnvCheckReport {
  const items: EnvCheckItem[] = [
    cliState(input.capcutVersion, input.expectedCapcutVersion),
    libraryState(input.draftsDirExists, input.library),
    ffmpegState(input.ffmpegVersion),
  ];
  const blocked = items.filter((item) => item.state === "blocked");
  const unknown = items.filter((item) => item.state === "unknown");
  const state: EnvCheckState = blocked.length > 0 ? "blocked" : unknown.length > 0 ? "unknown" : "ready";
  const headline =
    state === "blocked"
      ? `这台机器现在跑不了真机剪映交付：${blocked.map((item) => item.label).join("、")} 不合格`
      : state === "unknown"
        ? `还不能确定：${unknown.map((item) => item.label).join("、")} 没查到结果`
        : "这台机器可以跑真机剪映交付（三项都合格）";
  return { state, headline, items, canDeliverJianying: state === "ready" };
}

/** 终端输出：先结论，再逐项，最后动作；没有动作就不打印那一行。 */
export function renderEnvCheckReport(report: EnvCheckReport): string {
  const lines: string[] = [`结论：${report.headline}`, ""];
  for (const item of report.items) {
    const mark = item.state === "ready" ? "OK   " : item.state === "blocked" ? "BLOCK" : "?????";
    lines.push(`${mark} ${item.label}：${item.detail}`);
    if (item.action !== null) lines.push(`      下一步：${item.action}`);
  }
  return lines.join("\n");
}
