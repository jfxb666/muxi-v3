/**
 * 环境自检：一条命令说清「这台机器现在能不能跑真机剪映交付、卡在哪一项」。
 *
 * 判定在 src/shared/env-check.ts（纯函数，有单测），探测在这里。
 * 复用 dist/ 里的编译产物，保证与主进程跑的是同一份逻辑——不另写一套探测。
 *
 * 退出码：0 = ready / unknown（信息不足不算失败），1 = blocked（真机交付一定跑不通）。
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "..");

function load(relative) {
  const target = path.join(root, "dist", relative);
  if (!fs.existsSync(target)) {
    console.error(`缺少 ${path.relative(root, target)}：先跑 npm run build`);
    process.exit(3);
  }
  return require(target);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function draftsDir() {
  const candidates =
    process.platform === "win32"
      ? [path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "JianyingPro", "User Data", "Projects", "com.lveditor.draft")]
      : [path.join(os.homedir(), "Movies", "JianyingPro", "User Data", "Projects", "com.lveditor.draft")];
  return candidates.find((dir) => fs.existsSync(dir)) ?? candidates[0];
}

function ffmpegVersion() {
  try {
    return execFileSync("ffmpeg", ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

function count(list) {
  return Array.isArray(list) ? list.length : 0;
}

const probe = load("main/services/draft-library-probe.js");
const shared = load("shared/env-check.js");

const cliPackage = readJson(path.join(root, "node_modules", "capcut-cli", "package.json"));
const expected = shared.EXPECTED_CAPCUT_CLI_VERSION;
const dir = draftsDir();
const exists = fs.existsSync(dir);

let library = null;
let probeError = null;
if (exists && cliPackage !== null) {
  try {
    const raw = await probe.probeDraftLibrary({
      draftsDir: dir,
      run: probe.createDraftCliRunner(probe.defaultCapcutCliPath()),
    });
    library = {
      scanned: raw.scanned,
      total: raw.total,
      ok: raw.ok,
      unreadable: count(raw.unreadable),
      unknownSource: count(raw.unknownSource),
      nonJianying: count(raw.nonJianying),
      unsupportedVersion: count(raw.unsupportedVersion),
      writeGuardRefused: count(raw.writeGuardRefused),
      compatibleSeeds: raw.compatibleSeeds,
    };
  } catch (error) {
    probeError = error instanceof Error ? error.message : String(error);
  }
}

const report = shared.buildEnvCheckReport({
  capcutVersion: typeof cliPackage?.version === "string" ? cliPackage.version : null,
  expectedCapcutVersion: expected,
  draftsDirExists: exists,
  library,
  ffmpegVersion: ffmpegVersion(),
});

console.log(`草稿库路径：${dir}${exists ? "" : "（不存在）"}`);
if (probeError !== null) console.log(`体检失败：${probeError}`);
console.log(shared.renderEnvCheckReport(report));
process.exit(report.state === "blocked" ? 1 : 0);
