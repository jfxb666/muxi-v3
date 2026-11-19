import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const electron = spawn("npx", ["electron", "--disable-gpu", "--disable-crashpad-reporter", path.join(root, "dist/main/index.js")], {
  cwd: root,
  stdio: "inherit",
  shell: true,
});

electron.on("close", (code) => process.exit(code ?? 0));
