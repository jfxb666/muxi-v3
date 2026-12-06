/**
 * 从责任源生成「一页纸现状」，避免再长出一份会过期的平行文档。见 SPEC §26.41。
 *
 * 只读：SPEC（§26.2 留空项、§26.6 阶段对照）、交付 channel 注册表、验收快照 JSON。
 * 抽不出内容就明说「没抽到」，不写「暂无」——两件事不一样。
 */
import fs from "node:fs";
import path from "node:path";

const BOLD = /\*\*([^*]+)\*\*/;

/** §26.2 的编号项：取每项加粗的标题，作为「待拍板问题」。 */
export function extractPendingItems(spec) {
  const start = spec.indexOf("### 26.2 留空项");
  if (start < 0) return [];
  const rest = spec.slice(start);
  const end = rest.search(/\n#{2,3} /);
  const section = end < 0 ? rest : rest.slice(0, end);
  const items = [];
  for (const line of section.split("\n")) {
    const match = /^(\d+)\.\s+(.*)$/.exec(line.trim());
    if (!match) continue;
    const bold = BOLD.exec(match[2]);
    items.push({ index: Number(match[1]), title: (bold?.[1] ?? match[2]).replace(/[。.]$/, "").trim() });
  }
  return items;
}

/** §26.6 的阶段对照表：旧版阶段 → 新状态。 */
export function extractStageRows(spec) {
  const start = spec.indexOf("### 26.6 ");
  if (start < 0) return [];
  const rest = spec.slice(start);
  const end = rest.search(/\n### /);
  const section = end < 0 ? rest : rest.slice(0, end);
  const rows = [];
  for (const line of section.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 3) continue;
    const stage = cells[0].replace(/`/g, "").replace(/（.*$/, "");
    const status = (BOLD.exec(cells[2])?.[1] ?? cells[2]).replace(/（.*$/, "").trim();
    rows.push({ stage, status });
  }
  return rows;
}

/** 注册了多少个 `muxi:` channel（读注册源，不读文档）。第一份源是交付面。 */
export function countChannels(deliverySource, ...otherSources) {
  const collect = (sources) => {
    const found = new Set();
    for (const source of sources) {
      for (const match of source.matchAll(/\"?(muxi:[a-zA-Z]+:[a-zA-Z]+)\"?/g)) found.add(match[1]);
    }
    return found;
  };
  const delivery = collect([deliverySource]);
  const total = collect([deliverySource, ...otherSources]);
  return { total: total.size, delivery: delivery.size };
}

/** 验收快照：passed/total 与生成时间。 */
export function acceptanceSummary(table) {
  if (!table || typeof table !== "object") return null;
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const passed = rows.filter((row) => row.status === "PASS").length;
  return { generatedAt: table.generatedAt ?? null, head: table.head ?? null, passed, total: rows.length };
}

/** 去掉只在生成时才变的那一行，剩下的才是「事实」。比对过期时用。 */
export function stripVolatile(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => !line.startsWith("生成于 "))
    .join("\n")
    .trimEnd();
}

/** 已提交的一页纸是否与责任源一致；不一致时说清是哪一类不一致。 */
export function compareStatus(committed, fresh) {
  const left = stripVolatile(committed);
  const right = stripVolatile(fresh);
  if (left === right) return { same: true, reason: null };
  const missing = right.split("\n").filter((line) => line.trim() !== "" && !left.includes(line));
  return {
    same: false,
    reason: missing.length > 0 ? `有 ${missing.length} 行在已提交文件里找不到，例如：${missing[0].trim().slice(0, 80)}` : "内容顺序或措辞不同",
  };
}

export function renderOnePager(input) {
  const { generatedAt, head, pending, stages, channels, acceptance, draftsDirVerdict } = input;
  const lines = [];
  lines.push("# MUXI 现状一页纸（自动生成，勿手改）");
  lines.push("");
  lines.push(`生成于 ${generatedAt} · HEAD ${head} · 由 \`scripts/status-one-pager.mjs\` 从 SPEC 与验收快照抽取。`);
  lines.push("改事实请改责任源，然后重跑 `npm run status`。");
  lines.push("");
  lines.push("## 怎么跑");
  lines.push("");
  lines.push("| 想知道 | 命令 |");
  lines.push("| --- | --- |");
  lines.push("| 这台机器能不能跑真机剪映 | `npm run env:check`（blocked 时退出码 1） |");
  lines.push("| 主链路还通不通 | `npm run acceptance`（`$?` 非 0 即失败） |");
  lines.push("| 失败怎么查 | 导出页「诊断包」；错误码表见验收清单 §4 |");
  lines.push("");
  lines.push("## 当前规模");
  lines.push("");
  lines.push(`- 交付面（CEP + 双交付）注册 channel：**${channels.delivery}** 个`);
  lines.push(`- 整个应用的 IPC channel：**${channels.total}** 个`);
  if (acceptance === null) {
    lines.push("- 验收快照：没读到（先跑 `npm run acceptance`）");
  } else {
    lines.push(`- 验收快照：**${acceptance.passed}/${acceptance.total} PASS**（${acceptance.generatedAt ?? "时间未知"}，HEAD ${acceptance.head ?? "未知"}）`);
  }
  lines.push(`- 真机剪映交付：${draftsDirVerdict ?? "未检查（跑 npm run env:check）"}`);
  lines.push("");
  lines.push("## 旧版十个阶段");
  lines.push("");
  if (stages.length === 0) {
    lines.push("没从 SPEC §26.6 抽到对照表——先去检查那一节还在不在。");
  } else {
    const lacking = stages.filter((row) => !row.status.includes("已有"));
    lines.push(`${stages.length} 项，其中「已有」${stages.length - lacking.length} 项${lacking.length > 0 ? `，非「已有」：${lacking.map((row) => `${row.stage}（${row.status}）`).join("、")}` : ""}。`);
  }
  lines.push("");
  lines.push("## 等你拍板");
  lines.push("");
  if (pending.length === 0) {
    lines.push("没从 SPEC §26.2 抽到留空项——先去检查那一节还在不在。");
  } else {
    for (const item of pending) lines.push(`${item.index}. ${item.title}`);
  }
  lines.push("");
  return lines.join("\n");
}
