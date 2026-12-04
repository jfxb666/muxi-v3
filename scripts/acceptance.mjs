#!/usr/bin/env node
/**
 * 主路径验收脚本（npm run acceptance）。
 *
 * 与 tests/acceptance-run.test.ts 同一逻辑。vitest 以 --reporter=basic 只跑那一个
 * 文件：服务层依赖 Electron 的 app.getPath（连接层），在测试环境里由该文件自己
 * mock，独立进程反而做不到。这里要的是「不带 786 个用例噪音、退出码透传」。
 */

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  execFileSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["vitest", "run", "tests/acceptance-run.test.ts", "--reporter=basic", "--silent"],
    { cwd: root, stdio: "inherit", shell: true },
  );
  process.exit(0);
} catch {
  process.exit(1);
}
