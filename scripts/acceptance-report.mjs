/**
 * 把验收输出转成一张可翻阅的表格（验收时给人看的，不是给机器看的）。
 *
 * 为什么是独立模块：`npm run acceptance` 要写文件，测试要断言格式，两处共用同一份
 * 逻辑，就不会出现「报告里的表格和实跑输出不一致」这种最难查的偏差。
 */

/**
 * 解析 `npm run acceptance -- --only <子句>` 的参数（§26.125）。
 *
 * 子集运行是给人调试用的：只跑匹配的几条，**不覆盖全量快照**——
 * 否则一次 `--only 取消` 就会让下一份表格把其余结果全记成「消失」。
 *
 * @param {string[]} argv
 * @returns {{ only: string | null }}
 */
export function parseAcceptanceArgs(argv) {
  const flag = argv.find((item) => item.startsWith("--only="));
  if (flag) return { only: flag.slice("--only=".length) || null };
  const index = argv.indexOf("--only");
  if (index >= 0) return { only: argv[index + 1] ?? null };
  return { only: null };
}

/**
 * 按子句挑验收行（§26.125）。
 *
 * 验收的三条 it 各打印很多行，vitest 的 `-t` 只能筛「用例名」，筛不了「第 7 行」——
 * 所以子集只能在行这一层做：命中 `PASS | …` 整行里任意位置即可（阶段名与说明都算）。
 *
 * @param {string[]} lines
 * @param {string | null} only
 */
export function filterAcceptanceLines(lines, only) {
  if (!only) return lines;
  const needle = only.toLowerCase();
  return lines.filter((line) => line.toLowerCase().includes(needle));
}

/**
 * @param {string[]} lines 原始输出行（`PASS | 阶段 | 说明`）
 * @param {{ generatedAt: string, head: string, node: string, ffmpeg: string }} meta
 */
export function buildAcceptanceTable(lines, meta) {
  // 同一份结论会被 stdout 与 stderr 各写一次（vitest --silent 只吞 stdout），
  // 表格里必须去重，否则行数虚增一倍、第 1 名之后的序号全错。
  const seen = new Set();
  const rows = lines
    .map((line) => line.trim())
    .filter((line) => /^(PASS|FAIL) \| /.test(line))
    .filter((line) => (seen.has(line) ? false : (seen.add(line), true)))
    .map((line) => {
      const parts = line.split(" | ");
      return { status: parts[0], stage: parts[1] ?? "", detail: parts.slice(2).join(" | ") };
    });

  const passed = rows.filter((row) => row.status === "PASS").length;
  const failed = rows.length - passed;

  const header = [
    "# 主路径验收快照",
    "",
    `- 生成时间：${meta.generatedAt}`,
    `- HEAD：${meta.head}`,
    `- 环境：node ${meta.node} / ffmpeg ${meta.ffmpeg}`,
    `- 结论：**${failed === 0 ? `${passed}/${rows.length} PASS` : `${failed} 项 FAIL（共 ${rows.length} 项）`}**`,
    "",
    "| # | 阶段 | 结论 | 说明 |",
    "| --- | --- | --- | --- |",
  ];

  const body = rows.map(
    (row, index) => `| ${index + 1} | ${row.stage} | ${row.status === "PASS" ? "PASS" : "**FAIL**"} | ${row.detail.replace(/\|/g, "\\|")} |`,
  );

  return {
    markdown: [...header, ...body, ""].join("\n"),
    totals: { total: rows.length, passed, failed },
    rows,
  };
}

/**
 * 和上一次快照比：验收的人真正想知道的是「这版比上版好了还是坏了」，不是单次全绿。
 *
 * 按 `阶段` 配对（同一份脚本里阶段名唯一），新增/消失/由绿转红/由红转绿四类分开列。
 * 只报结论变化，不报说明文字的变化——说明本来就会随版本漂移，逐字比对会淹没真信号。
 *
 * @param {Array<{stage: string, status: string}>} previous
 * @param {Array<{stage: string, status: string}>} current
 */
export function diffAcceptanceTables(previous, current) {
  const before = new Map(previous.map((row) => [row.stage, row.status]));
  const after = new Map(current.map((row) => [row.stage, row.status]));
  const added = [];
  const removed = [];
  const turnedRed = [];
  const turnedGreen = [];
  for (const [stage, status] of after) {
    if (!before.has(stage)) {
      added.push({ stage, status });
      continue;
    }
    const was = before.get(stage);
    if (was === "PASS" && status !== "PASS") turnedRed.push({ stage, status });
    if (was !== "PASS" && status === "PASS") turnedGreen.push({ stage, status });
  }
  for (const [stage, status] of before) {
    if (!after.has(stage)) removed.push({ stage, status });
  }
  return { added, removed, turnedRed, turnedGreen };
}

/** 把差异渲染成 Markdown 小节；完全没有变化时明确写「与上次相同」。 */
export function renderAcceptanceDiff(diff, previousMeta) {
  const lines = ["## 与上次相比", ""];
  if (previousMeta) {
    lines.push(`上次：${previousMeta.generatedAt} · HEAD ${previousMeta.head}（${previousMeta.passed}/${previousMeta.total} PASS）`, "");
  }
  const parts = [
    ["由绿转红", diff.turnedRed],
    ["新增", diff.added],
    ["消失", diff.removed],
    ["由红转绿", diff.turnedGreen],
  ];
  const touched = parts.filter(([, rows]) => rows.length > 0);
  if (touched.length === 0) {
    lines.push("与上次相同：没有新增、消失或结论变化的检查项。", "");
    return lines.join("\n");
  }
  for (const [label, rows] of touched) {
    lines.push(`- **${label}**：${rows.map((row) => `${row.stage}（${row.status}）`).join("、")}`);
  }
  lines.push("");
  return lines.join("\n");
}
