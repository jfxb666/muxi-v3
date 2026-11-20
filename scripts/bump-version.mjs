import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const packagePath = path.join(root, "package.json");
const lockPath = path.join(root, "package-lock.json");
const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));

function parseSemver(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) throw new Error(`版本号不是 x.y.z 格式: ${value}`);
  return match.slice(1).map(Number);
}

const args = process.argv.slice(2);
const flag = args.find((arg) => arg.startsWith("--"));
const explicit = args.find((arg) => !arg.startsWith("--"));
const current = pkg.version;

let next;
if (explicit) {
  parseSemver(explicit);
  next = explicit;
} else {
  const [major, minor, patch] = parseSemver(current);
  if (flag === "--major") next = `${major + 1}.0.0`;
  else if (flag === "--minor") next = `${major}.${minor + 1}.0`;
  else next = `${major}.${minor}.${patch + 1}`;
}

if (next === current) throw new Error(`新版本号与当前版本相同: ${current}`);

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function replaceOnce(relativePath, pattern, replacement) {
  const filePath = path.join(root, relativePath);
  const before = fs.readFileSync(filePath, "utf8");
  const after = before.replace(pattern, replacement);
  if (after === before) throw new Error(`未能在 ${relativePath} 中找到版本号 ${current}`);
  fs.writeFileSync(filePath, after);
}

pkg.version = next;
writeJson(packagePath, pkg);

if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  if (lock.version) lock.version = next;
  if (lock.packages?.[""]?.version) lock.packages[""].version = next;
  writeJson(lockPath, lock);
}

replaceOnce("src/preload/index.ts", `appVersion: "${current}"`, `appVersion: "${next}"`);
replaceOnce("src/shared/app-meta.ts", `APP_VERSION = "${current}"`, `APP_VERSION = "${next}"`);
replaceOnce("src/shared/constants.ts", `APP_VERSION = "${current}"`, `APP_VERSION = "${next}"`);
replaceOnce("src/renderer/src/components/AppShell.tsx", `MUXI v${current}`, `MUXI v${next}`);

console.log(next);
