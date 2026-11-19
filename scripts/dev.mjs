import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const vite = spawn("npx", ["vite", "--port", "5173", "--strictPort"], {
  cwd: root,
  stdio: "inherit",
  shell: true,
});

const electronEnv = {
  ...process.env,
  VITE_DEV_SERVER_URL: "http://localhost:5173",
  NODE_ENV: "development",
};

function startElectron() {
  const electron = spawn("npx", ["electron", "--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist/main/index.js")], {
    cwd: root,
    stdio: "inherit",
    shell: true,
    env: electronEnv,
  });
  electron.on("close", () => {
    vite.kill();
    process.exit(0);
  });
}

async function buildMain() {
  const { execSync } = await import("node:child_process");
  execSync("npx tsc -p tsconfig.main.json", { cwd: root, stdio: "inherit", shell: true });
  execSync("npx tsc -p tsconfig.preload.json", { cwd: root, stdio: "inherit", shell: true });
}

buildMain()
  .then(startElectron)
  .catch((err) => {
    console.error(err);
    vite.kill();
    process.exit(1);
  });
