#!/usr/bin/env node
/**
 * 主路径验收脚本（npm run acceptance）。
 *
 * 与 tests/acceptance-run.test.ts 同一逻辑。vitest 以 --reporter=basic 只跑那一个
 * 文件：服务层依赖 Electron 的 app.getPath（连接层），在测试环境里由该文件自己
 * mock，独立进程反而做不到。这里要的是「不带 1755 个用例噪音、退出码透传」。
 *
 * 本轮起额外写一张 Markdown 快照：27 行结论贴进对话还行，验收时人需要的是能翻的
 * 表格。表格由同一份输出生成，不是另写一份摘要——两份各自维护必然对不上。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildAcceptanceTable } from "./acceptance-report.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const run = spawnSync(npx, ["vitest", "run", "tests/acceptance-run.test.ts", "--reporter=basic", "--silent"], {
  cwd: root,
  encoding: "utf8",
  shell: true,
});

const stdout = run.stdout ?? "";
const stderr = run.stderr ?? "";
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);

const lines = `${stdout}\n${stderr}`.split(/\r?\n/);
const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const ffmpeg = (() => {
  try {
    return execFileSync("ffmpeg", ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")[0]
      .replace(/^ffmpeg version /, "")
      .slice(0, 40);
  } catch {
    return "ffmpeg 不可用";
  }
})();

const { markdown, totals } = buildAcceptanceTable(lines, {
  generatedAt: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ") + " +0800",
  head,
  node: process.version,
  ffmpeg,
});

const outDir = resolve(root, "docs/acceptance/2026-12-04-spec-10/evidence");
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, "acceptance-table.md");
writeFileSync(outFile, markdown);

process.stderr.write(`\n表格：${totals.passed}/${totals.total} PASS → docs/acceptance/2026-12-04-spec-10/evidence/acceptance-table.md\n`);
process.exit(run.status === 0 && totals.failed === 0 ? 0 : 1);
