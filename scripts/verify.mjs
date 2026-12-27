import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

const steps = [
  {
    name: "TypeScript 类型检查",
    command: ["node", ["node_modules/typescript/bin/tsc", "-b", "--noEmit"]],
  },
  {
    name: "ESLint 静态检查",
    command: ["node", ["node_modules/eslint/bin/eslint.js", "src", "tests", "e2e", "--max-warnings", "0"]],
  },
  {
    name: "Vitest 单元与真实媒体集成测试",
    command: ["node", ["node_modules/vitest/vitest.mjs", "run"]],
  },
  {
    name: "Main 主进程编译",
    command: ["node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.main.json"]],
  },
  {
    name: "Preload 沙盒单文件打包校验",
    command: ["node", ["scripts/build-preload.mjs"]],
  },
  {
    name: "Renderer 界面生产构建",
    command: ["node", ["node_modules/vite/bin/vite.js", "build"]],
  },
];

for (const step of steps) {
  const started = Date.now();
  const res = spawnSync(step.command[0], step.command[1], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, WORKBUDDY_AI_ELECTRON_BIN: undefined },
  });
  const sec = ((Date.now() - started) / 1000).toFixed(1);
  if (res.status !== 0) {
    console.error(`FAIL ${step.name} (${sec}s)`);
    console.error(`${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim().split("\n").slice(-50).join("\n"));
    process.exit(1);
  }
  console.log(`PASS ${step.name} (${sec}s)`);
}

console.log("\n全部校验通过（PASS）。");
