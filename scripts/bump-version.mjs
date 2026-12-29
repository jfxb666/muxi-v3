import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const packagePath = path.join(root, "package.json");
const lockPath = path.join(root, "package-lock.json");
const readmePath = path.join(root, "README.md");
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

// 先读完可选文件，避免锁文件损坏时只改了 package.json。
const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, "utf8")) : null;
const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8") : "";
// 只更新标题、当前版本说明和安装包示例，保留历史版本及归档链接。
const nextReadme = readme.replace(
  /(^# MUXI[^\r\n]*?\bv|^> 当前版本是[ \t]*`?v|MUXI-Setup-)(\d+\.\d+\.\d+)\b(?!-)/gm,
  (match, prefix, version) => version === current ? prefix + next : match,
);

pkg.version = next;
writeJson(packagePath, pkg);

if (lock) {
  if (lock.version) lock.version = next;
  if (lock.packages?.[""]?.version) lock.packages[""].version = next;
  writeJson(lockPath, lock);
}

if (nextReadme !== readme) fs.writeFileSync(readmePath, nextReadme);

process.stdout.write(`${next}\n`);
