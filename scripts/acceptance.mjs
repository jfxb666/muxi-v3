#!/usr/bin/env node
/**
 * 主路径验收脚本（npm run acceptance）。
 *
 * 与 tests/acceptance-run.test.ts 同一逻辑。vitest 以 --reporter=basic 只跑那一个
 * 文件：服务层依赖 Electron 的 app.getPath（连接层），在测试环境里由该文件自己
 * mock，独立进程反而做不到。这里要的是「不带 1760 个用例噪音、退出码透传」。
 *
 * 跑完写两样东西：
 * - `evidence/acceptance-table.md`：能翻的表格（含与上次的差异小节）；
 * - `evidence/acceptance-table.json`：本次快照，供下一次比对。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { buildAcceptanceTable, diffAcceptanceTables, renderAcceptanceDiff } from "./acceptance-report.mjs";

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

// 本地时间显式标 +0800：此前 toISOString() 写的是 UTC，17:26 会显示成 09:26。
const generatedAt = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ") + " +0800";

const built = buildAcceptanceTable(lines, { generatedAt, head, node: process.version, ffmpeg });
const { markdown, totals, rows } = built;

const outDir = resolve(root, "docs/acceptance/2026-12-04-spec-10/evidence");
mkdirSync(outDir, { recursive: true });
const mdFile = resolve(outDir, "acceptance-table.md");
const jsonFile = resolve(outDir, "acceptance-table.json");
const prevJsonFile = resolve(outDir, "acceptance-table.prev.json");

// 上一次快照先读出来再覆盖：差异只有和历史比才有意义。
const previous = existsSync(jsonFile) ? JSON.parse(readFileSync(jsonFile, "utf8")) : null;
const diffSection = previous
  ? `\n${renderAcceptanceDiff(diffAcceptanceTables(previous.rows, rows), {
      generatedAt: previous.generatedAt,
      head: previous.head,
      passed: previous.passed,
      total: previous.total,
    })}`
  : "\n## 与上次相比\n\n这是第一份快照，没有可比的基线。\n";

if (previous) renameSync(jsonFile, prevJsonFile);
writeFileSync(mdFile, markdown + diffSection);
writeFileSync(
  jsonFile,
  JSON.stringify({ generatedAt, head, node: process.version, ffmpeg, passed: totals.passed, total: totals.total, rows }, null, 2),
);

process.stderr.write(`\n表格：${totals.passed}/${totals.total} PASS → docs/acceptance/2026-12-04-spec-10/evidence/acceptance-table.md\n`);
process.exit(run.status === 0 && totals.failed === 0 ? 0 : 1);
