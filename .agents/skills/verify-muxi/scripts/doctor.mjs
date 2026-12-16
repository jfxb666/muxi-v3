import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const packagedRoot = path.join(repoRoot, process.env.MUXI_PACKAGED_DIR || "out-ci", "win-unpacked");
const exePath = path.join(packagedRoot, "MUXI.exe");

const checks = [];

function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

check("packaged-exe", fs.existsSync(exePath), exePath);

const requiredResources = [
  ["ffmpeg.exe", path.join(packagedRoot, "resources", "ffmpeg", "ffmpeg.exe")],
  ["ffprobe.exe", path.join(packagedRoot, "resources", "ffmpeg", "ffprobe.exe")],
  ["win-ocr-batch.ps1", path.join(packagedRoot, "resources", "ocr", "win-ocr-batch.ps1")],
];
for (const [label, filePath] of requiredResources) {
  check(`resource:${label}`, fs.existsSync(filePath), filePath);
}

const preloadBundle = path.join(repoRoot, "dist", "preload", "index.js");
if (fs.existsSync(preloadBundle)) {
  const code = fs.readFileSync(preloadBundle, "utf8");
  const hasRelativeReq = /require\(["']\.\.?\//.test(code);
  check(
    "preload-sandbox-bundle",
    !hasRelativeReq,
    hasRelativeReq ? "Found forbidden relative require() in dist/preload/index.js" : "Single-file bundle clean",
  );
} else {
  check("preload-sandbox-bundle", false, `Missing ${preloadBundle}`);
}

const mainDist = path.join(repoRoot, "dist", "main", "index.js");
if (fs.existsSync(exePath) && fs.existsSync(mainDist)) {
  const exeMtime = fs.statSync(exePath).mtimeMs;
  const distMtime = fs.statSync(mainDist).mtimeMs;
  check(
    "package-freshness",
    exeMtime >= distMtime - 2000,
    exeMtime >= distMtime - 2000
      ? "MUXI.exe matches or is newer than dist/main/index.js"
      : "MUXI.exe is older than dist/main/index.js — re-run electron-builder",
  );
}

const leakedEnv = Boolean(process.env.ELECTRON_RUN_AS_NODE || process.env.WORKBUDDY_AI_ELECTRON_BIN);
check(
  "env-hygiene",
  !leakedEnv,
  leakedEnv
    ? "ELECTRON_RUN_AS_NODE or WORKBUDDY_AI_ELECTRON_BIN is set; unset before launching Electron"
    : "Clean shell environment",
);

const allOk = checks.every((c) => c.ok);
process.exit(allOk ? 0 : 1);
