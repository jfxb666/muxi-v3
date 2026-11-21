import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const installerArgument = process.argv.slice(2).find((arg) => arg.toLowerCase().endsWith(".exe"));
const defaultInstaller = (() => {
  const outputDir = path.join(root, "out");
  const candidates = fs.readdirSync(outputDir)
    .filter((name) => /^MUXI-Setup-.+\.exe$/i.test(name))
    .map((name) => path.join(outputDir, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0];
})();
if (!installerArgument && !defaultInstaller) throw new Error("out 目录中没有找到 MUXI-Setup-*.exe，请先运行 npm run dist");
const installerPath = path.resolve(installerArgument || defaultInstaller);
const expectedSchemaVersion = 11;
const tempBase = path.resolve(os.tmpdir());
const tempRoot = fs.mkdtempSync(path.join(tempBase, "muxi-install-smoke-"));
const installDir = path.join(tempRoot, "app");
const userData = path.join(tempRoot, "userData");
const resolvedInstallDir = path.resolve(installDir);

if (!resolvedInstallDir.startsWith(tempBase + path.sep)) {
  throw new Error(`安装目录不在临时目录内: ${resolvedInstallDir}`);
}
if (!fs.existsSync(installerPath)) throw new Error(`找不到安装包: ${installerPath}`);
fs.mkdirSync(userData, { recursive: true });

let child;
let result;

function stopChild() {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, encoding: "utf8" });
  } else {
    child.kill("SIGTERM");
  }
}

function readSchema(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return {
      migrationCount: db.prepare("SELECT count(*) AS c FROM schema_migrations").get().c,
      schemaVersion: db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get().v,
      integrity: db.prepare("PRAGMA quick_check").get().quick_check,
    };
  } finally {
    db.close();
  }
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`等待超时: ${label}`);
}

try {
  const install = spawnSync(installerPath, ["/S", `/D=${installDir}`], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 120000,
  });
  if (install.status !== 0) throw new Error(`安装程序退出码 ${install.status}: ${(install.stderr || "").slice(0, 500)}`);

  const installedExe = path.join(installDir, "MUXI.exe");
  await waitFor(() => fs.existsSync(installedExe), 30000, "安装后的 MUXI.exe");
  const whisperBundled = fs.existsSync(path.join(installDir, "resources", "whisper", "bin", "Release", "whisper-cli.exe"))
    && fs.existsSync(path.join(installDir, "resources", "whisper", "ggml-base.bin"));
  if (!whisperBundled) throw new Error("安装版缺少本地 ASR 资源（whisper-cli.exe / ggml-base.bin）");

  const dbPath = path.join(userData, "data", "muxi.db");
  child = spawn(installedExe, ["--disable-gpu", "--disable-crashpad-reporter"], {
    cwd: installDir,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let schema;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`安装版应用提前退出，退出码 ${child.exitCode}`);
    if (fs.existsSync(dbPath)) {
      try {
        const current = readSchema(dbPath);
        if (current.schemaVersion >= expectedSchemaVersion) {
          schema = current;
          break;
        }
      } catch {
        // Migration holds a short write lock; retry.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!schema) throw new Error("安装版应用未在 30 秒内完成数据库迁移");
  if (schema.integrity !== "ok") throw new Error(`数据库完整性检查失败: ${schema.integrity}`);

  stopChild();
  await waitFor(() => child.exitCode !== null, 10000, "应用进程退出");

  const uninstaller = fs.readdirSync(installDir).find((name) => /^Uninstall.*\.exe$/i.test(name));
  if (!uninstaller) throw new Error("安装目录中未找到卸载程序");
  const uninstall = spawnSync(path.join(installDir, uninstaller), ["/S"], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 120000,
  });
  if (uninstall.status !== 0) throw new Error(`卸载程序退出码 ${uninstall.status}`);
  await waitFor(() => !fs.existsSync(installedExe), 30000, "卸载后 MUXI.exe 移除");

  result = {
    ok: true,
    installerPath,
    installDir,
    installedExe,
    userData,
    schemaVersion: schema.schemaVersion,
    migrationCount: schema.migrationCount,
    integrity: schema.integrity,
    whisperBundled,
    uninstaller,
    installerExitCode: install.status,
    uninstallerExitCode: uninstall.status,
  };
} catch (err) {
  result = {
    ok: false,
    installerPath,
    installDir,
    error: err instanceof Error ? err.message : String(err),
  };
} finally {
  stopChild();
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (resolvedInstallDir.startsWith(tempBase + path.sep)) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* keep locked files */ }
  }
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
