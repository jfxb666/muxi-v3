import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const requireSignature = process.argv.includes("--require-signature");
// 从 migrations.ts 推导最新 schema 版本，避免硬编码随迁移演进而过期。
const migrationsSource = fs.readFileSync(path.join(root, "src", "main", "database", "migrations.ts"), "utf8");
const expectedSchemaVersion = Math.max(
  ...[...migrationsSource.matchAll(/version:\s*(\d+)/g)].map((match) => Number(match[1])),
);
const exeArgument = process.argv.slice(2).find((arg) => arg.toLowerCase().endsWith(".exe"));
const exePath = path.resolve(exeArgument || path.join(root, "out", "win-unpacked", "MUXI.exe"));

if (!fs.existsSync(exePath)) {
  console.error(`找不到可执行文件: ${exePath}`);
  process.exit(1);
}

const bundledWhisper = {
  cli: path.join(path.dirname(exePath), "resources", "whisper", "bin", "Release", "whisper-cli.exe"),
  model: path.join(path.dirname(exePath), "resources", "whisper", "ggml-base.bin"),
};
const whisperBundled = fs.existsSync(bundledWhisper.cli) && fs.existsSync(bundledWhisper.model);
if (!whisperBundled) {
  console.error(`发布包缺少本地 ASR 资源: ${bundledWhisper.cli} / ${bundledWhisper.model}`);
  console.error("先运行 npm run setup:whisper 再打包。");
  process.exit(1);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-release-smoke-"));
const userData = path.join(tempRoot, "userData");
fs.mkdirSync(userData, { recursive: true });
const dbPath = path.join(userData, "data", "muxi.db");
const startedAt = Date.now();
let child;
let stdout = "";
let stderr = "";
let result;

function signatureStatus(filePath) {
  if (process.platform !== "win32") return "not-applicable";
  const escaped = filePath.replace(/'/g, "''");
  const script = `(Get-AuthenticodeSignature -LiteralPath '${escaped}').Status.ToString()`;
  const errors = [];
  for (const shell of ["pwsh", "powershell"]) {
    const probe = spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true,
      encoding: "utf8",
      timeout: 20000,
    });
    if (probe.status === 0 && probe.stdout.trim()) return probe.stdout.trim();
    if (!probe.error || probe.error.code !== "ENOENT") {
      errors.push(`${shell}: ${(probe.stderr || probe.error?.message || "").trim().slice(0, 160)}`);
    }
  }
  return `unknown: ${errors.join(" | ")}`;
}

function readSchema() {
  const db = new DatabaseSync(dbPath);
  try {
    const migrationCount = db.prepare("SELECT count(*) AS c FROM schema_migrations").get().c;
    const schemaVersion = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get().v;
    const projects = db.prepare("SELECT count(*) AS c FROM projects").get().c;
    const integrity = db.prepare("PRAGMA quick_check").get().quick_check;
    return { migrationCount, schemaVersion, projects, integrity };
  } finally {
    db.close();
  }
}

function stopChild() {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, encoding: "utf8" });
  } else {
    child.kill("SIGTERM");
  }
}

try {
  // 自动化/托管环境可能注入 ELECTRON_RUN_AS_NODE=1，会让打包后的应用退化为 Node 模式并报 "bad option"。
  const childEnv = { ...process.env, MUXI_USER_DATA_DIR: userData };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  child = spawn(exePath, ["--disable-gpu", "--disable-crashpad-reporter"], {
    cwd: path.dirname(exePath),
    env: childEnv,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  const deadline = Date.now() + 30000;
  let schema;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`应用提前退出，退出码 ${child.exitCode}`);
    if (fs.existsSync(dbPath)) {
      try {
        const current = readSchema();
        if (current.schemaVersion >= expectedSchemaVersion) {
          schema = current;
          break;
        }
      } catch {
        // Migration holds a lock briefly; retry until the schema is ready.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!schema) throw new Error("应用启动后未在 30 秒内完成数据库迁移");

  const { migrationCount, schemaVersion, projects, integrity } = schema;

  const signature = signatureStatus(exePath);
  result = {
    ok: integrity === "ok" && migrationCount === expectedSchemaVersion && schemaVersion === expectedSchemaVersion && whisperBundled && child.exitCode === null,
    exePath,
    userData,
    dbPath,
    migrationCount,
    schemaVersion,
    projects,
    integrity,
    signature,
    whisperBundled,
    elapsedMs: Date.now() - startedAt,
    stdout: stdout.trim().slice(0, 1000),
    stderr: stderr.trim().slice(0, 2000),
  };
  if (requireSignature && signature !== "Valid") {
    result.ok = false;
    result.signatureError = `代码签名状态为 ${signature}，发布要求 Valid`;
  }
} catch (err) {
  result = {
    ok: false,
    exePath,
    userData,
    dbPath,
    error: err instanceof Error ? err.message : String(err),
    elapsedMs: Date.now() - startedAt,
    stdout: stdout.trim().slice(0, 1000),
    stderr: stderr.trim().slice(0, 2000),
  };
} finally {
  stopChild();
  await new Promise((resolve) => setTimeout(resolve, 750));
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* keep temp data if locked */ }
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
