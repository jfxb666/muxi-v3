import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const skipDist = args.includes("--skip-dist");
const skipSmoke = args.includes("--skip-smoke");
const dryRun = args.includes("--dry-run");
const notesArgIndex = args.indexOf("--notes-file");
const notesArg = notesArgIndex >= 0 ? args[notesArgIndex + 1] : null;

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;
const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish[0] : null;
if (!publish || publish.provider !== "github") throw new Error("package.json 缺少 GitHub publish 配置");
const repo = `${publish.owner}/${publish.repo}`;
const outputDir = path.join(root, "out");
const installerName = `MUXI-Setup-${version}.exe`;
const installerPath = path.join(outputDir, installerName);
const blockmapPath = `${installerPath}.blockmap`;
const latestPath = path.join(outputDir, "latest.yml");
const npmExecPath = process.env.npm_execpath;
const notesPath = notesArg
  ? path.resolve(root, notesArg)
  : path.join(root, "docs", `release-notes-${tag}.md`);

function run(command, commandArgs, options = {}) {
  console.log(`\n> ${command} ${commandArgs.join(" ")}`);
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`命令失败（退出码 ${result.status}）: ${command}`);
  return result;
}

function runNpm(commandArgs) {
  if (!npmExecPath) {
    throw new Error("请通过 npm run release:new 运行发布脚本");
  }
  run(process.execPath, [npmExecPath, ...commandArgs]);
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").toUpperCase();
}

function assertArtifacts() {
  for (const filePath of [installerPath, blockmapPath, latestPath]) {
    if (!fs.existsSync(filePath)) throw new Error(`缺少发布产物: ${filePath}`);
  }
  const latest = fs.readFileSync(latestPath, "utf8");
  if (!latest.includes(`version: ${version}`)) throw new Error(`latest.yml 版本不是 ${version}`);
  if (!latest.includes(installerName)) throw new Error(`latest.yml 未指向 ${installerName}`);
}

if (!skipDist) {
  runNpm(["run", "dist"]);
}
assertArtifacts();

if (!skipSmoke) {
  runNpm(["run", "release:smoke"]);
  runNpm(["run", "release:install-smoke", "--", installerPath]);
}

const digest = sha256(installerPath);
const size = fs.statSync(installerPath).size;
console.log(`\n版本 ${version} / ${tag}`);
console.log(`安装包: ${installerPath}`);
console.log(`大小: ${size.toLocaleString("en-US")} bytes`);
console.log(`SHA-256: ${digest}`);

if (!fs.existsSync(notesPath)) {
  throw new Error(`找不到发行说明: ${notesPath}\n请先创建 docs/release-notes-${tag}.md，或用 --notes-file 指定。`);
}

if (dryRun) {
  console.log("\n--dry-run：跳过 GitHub 发布。");
  process.exit(0);
}

const auth = spawnSync("gh", ["auth", "status"], { cwd: root, encoding: "utf8", windowsHide: true });
if (auth.status !== 0) throw new Error("gh 未登录，请先运行 gh auth login");

const existing = spawnSync("gh", ["release", "view", tag, "--repo", repo], { cwd: root, encoding: "utf8", windowsHide: true });
if (existing.status === 0) {
  throw new Error(`Release ${tag} 已存在。请先 bump 到新版本，不要覆盖旧版本。`);
}

run("gh", [
  "release", "create", tag,
  "--repo", repo,
  "--title", `MUXI ${tag}`,
  "--notes-file", notesPath,
  installerPath,
  latestPath,
  blockmapPath,
]);

run("gh", ["release", "view", tag, "--repo", repo, "--json", "url,tagName,assets"]);
console.log(`\n发布完成: https://github.com/${repo}/releases/tag/${tag}`);
