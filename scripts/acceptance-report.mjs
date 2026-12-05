/**
 * 把验收输出转成一张可翻阅的表格（验收时给人看的，不是给机器看的）。
 *
 * 为什么是独立模块：`npm run acceptance` 要写文件，测试要断言格式，两处共用同一份
 * 逻辑，就不会出现「报告里的表格和实跑输出不一致」这种最难查的偏差。
 */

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
