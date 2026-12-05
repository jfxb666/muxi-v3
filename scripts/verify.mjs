/**
 * 收口自检：一条命令跑完「代码能编译 / 测试全绿 / 文档没过期」。
 *
 * 为什么要有它：这三件事以前靠人按顺序手跑，漏一步就会带着过期文档或红的测试去交付。
 * 每一步都打印 PASS/FAIL 与耗时；第一步失败就停（后面的结论没有意义）。
 *
 * --full 额外跑 npm run acceptance（真渲染，几秒），用于权威验收。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const full = process.argv.includes("--full");

const steps = [
  { name: "类型检查", command: ["node", ["node_modules/typescript/bin/tsc", "-b", "--noEmit"]], keep: () => "" },
  {
    name: "单元与集成测试",
    command: ["node", ["node_modules/vitest/vitest.mjs", "run", "--reporter=dot"]],
    keep: (output) => {
      const match = /Tests\s+(\d+) passed/.exec(output.replace(/\u001b\[[0-9;]*m/g, ""));
      return match ? `${match[1]} 个用例通过` : "（没解析到用例数，按退出码判定）";
    },
  },
  { name: "文档未过期", command: ["node", ["scripts/status.mjs", "--check"]], keep: (output) => output.trim() },
];
if (full) steps.push({ name: "主链路验收", command: ["node", ["scripts/acceptance.mjs"]], keep: () => "见 acceptance-table.md" });

const summary = [];
for (const step of steps) {
  const startedAt = Date.now();
  // 直接跑包内 JS 入口：Windows 上 spawn .cmd 需要 shell:true，而 shell:true 传参会触发
  // DEP0190（参数未转义），也更容易被路径里的空格坑到。
  const result = spawnSync(step.command[0], step.command[1], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, WORKBUDDY_AI_ELECTRON_BIN: undefined },
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const okExit = result.status === 0;
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  summary.push({ name: step.name, okExit, seconds, detail: okExit ? step.keep(output) : "" });
  console.log(`${okExit ? "PASS" : "FAIL"} ${step.name}（${seconds}s）${okExit ? "" : ""}`);
  if (!okExit) {
    // 失败时把最后 40 行打出来：用户不需要整份日志，但需要能定位的那几行。
    console.error(output.trimEnd().split("\n").slice(-40).join("\n"));
    console.error(`\n停在「${step.name}」：后面的结论不可信，先修这一步。`);
    process.exit(1);
  }
}

console.log("");
console.log(`全部通过：${summary.map((item) => `${item.name} ${item.seconds}s`).join(" · ")}`);
for (const item of summary) if (item.detail) console.log(`  ${item.name}：${item.detail}`);
