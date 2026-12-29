import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");
const scanRoots = ["src/renderer/src", "src/main", "src/shared"];
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const jsonMode = process.argv.includes("--json");

function toRepoPath(filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile() && sourceExtensions.has(path.extname(entry.name).toLowerCase())) files.push(full);
  }
  return files;
}

const files = scanRoots.flatMap((relativeRoot) => walk(path.join(root, relativeRoot)));
const records = files.map((filePath) => {
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  return { filePath, path: toRepoPath(filePath), text, lines, lineCount: lines.length - (lines.at(-1) === "" ? 1 : 0) };
});
const byPath = [...records].sort((a, b) => a.path.localeCompare(b.path));
const renderer = records.filter((record) => record.path.startsWith("src/renderer/src/"));
const main = records.filter((record) => record.path.startsWith("src/main/"));
const shared = records.filter((record) => record.path.startsWith("src/shared/"));

function lineNumberAt(text, offset) {
  return text.slice(0, offset).split(/\r?\n/).length;
}

function snippetsForRegex(record, regex) {
  const hits = [];
  for (const match of record.text.matchAll(regex)) {
    const line = lineNumberAt(record.text, match.index ?? 0);
    hits.push({ path: record.path, line, text: record.lines[line - 1]?.trim() ?? "" });
  }
  return hits;
}

const scale = {
  over500: byPath.filter((record) => record.lineCount > 500).map(({ path, lineCount }) => ({ path, lines: lineCount })),
  over800: byPath.filter((record) => record.lineCount > 800).map(({ path, lineCount }) => ({ path, lines: lineCount })),
};
for (const key of Object.keys(scale)) scale[key].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));

const disabledHits = [];
for (const record of renderer) {
  for (let index = 0; index < record.lines.length; index += 1) {
    const line = record.lines[index];
    if (!/\bdisabled\s*=/.test(line)) continue;
    const context = record.lines.slice(Math.max(0, index - 3), Math.min(record.lines.length, index + 4)).join(" ");
    const hasReasonHint = /\b(title|aria-describedby|aria-label|disabledReason|disableReason|reason|tooltip|hint|why|prerequisite|explain|explanation)\s*=/i.test(context)
      || /\b(when|because|requires|missing|need|需要|缺少|原因|提示|前置|未就绪|不可用)\b/i.test(context);
    if (!hasReasonHint) disabledHits.push({ path: record.path, line: index + 1, text: line.trim() });
  }
}
const disabledTotal = renderer.reduce((count, record) => count + (record.text.match(/\bdisabled\s*=/g) ?? []).length, 0);
disabledHits.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

const nativeDialogHits = byPath.flatMap((record) => snippetsForRegex(record, /\b(?:window\s*\.\s*)?(?:alert|confirm|prompt)\s*\(/g));
const rendererErrorHits = renderer.flatMap((record) => snippetsForRegex(record, /\bString\s*\(\s*(?:err|error)\s*\)|\b(?:err|error)\.message\b/g));
const consoleLogHits = byPath.flatMap((record) => snippetsForRegex(record, /\bconsole\.log\s*\(/g));

function isIconOnlyBody(body) {
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const expressionText = [];
  const withoutExpressions = withoutComments.replace(/\{([\s\S]*?)\}/g, (_match, expression) => {
    // JSX expressions such as {action.label} render a text label. Expressions
    // containing an element or an Icon are visual-only and remain ignorable.
    if (!/(<[^>]+>|\bIcon\b|aria-hidden|\.icon\b)/.test(expression)
      && (/\b(label|text|name|title|description|children)\b/i.test(expression)
        || /["'`][^"'`]+["'`]/.test(expression))) {
      expressionText.push("x");
    }
    return " ";
  });
  const withoutTags = withoutExpressions.replace(/<[^>]*>/g, " ");
  const text = (withoutTags + expressionText.join(" ")).replace(/&(?:times|cross|#215|#10005);/gi, "×").trim();
  if (!text) return true;
  if (/^[×✕✖←→↑↓↗↘＋+−\-⋯…·•]$/.test(text)) return true;
  return false;
}

const iconButtonHits = [];
for (const record of renderer) {
  const buttonPattern = /<button\b([^>]*)>([\s\S]*?)<\/button\s*>/gi;
  for (const match of record.text.matchAll(buttonPattern)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (/\b(?:aria-label|title)\s*=/.test(attrs)) continue;
    if (!isIconOnlyBody(body)) continue;
    const line = lineNumberAt(record.text, match.index ?? 0);
    iconButtonHits.push({ path: record.path, line, text: record.lines[line - 1]?.trim() ?? "<button>" });
  }
}
iconButtonHits.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

const channelFile = records.find((record) => record.path === "src/shared/ipc-channels.ts");
const channels = [];
if (channelFile) {
  for (const match of channelFile.text.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:\s*["']([^"']+)["'],?/gm)) {
    channels.push({ key: match[1], channel: match[2], event: /Event$/.test(match[1]) });
  }
}
const ipcDistribution = [];
for (const record of main) {
  const trusted = [...record.text.matchAll(/\bhandleTrusted\s*\(\s*["']([^"']+)["']/g)].map((match) => match[1]);
  const direct = [...record.text.matchAll(/\bipcMain\.handle\s*\(/g)].length;
  if (trusted.length || direct) ipcDistribution.push({ path: record.path, handleTrusted: trusted.length, directIpcMainHandle: direct, keys: trusted });
}
ipcDistribution.sort((a, b) => b.handleTrusted - a.handleTrusted || b.directIpcMainHandle - a.directIpcMainHandle || a.path.localeCompare(b.path));
const ipcTrustedTotal = ipcDistribution.reduce((sum, item) => sum + item.handleTrusted, 0);
const ipcDirectTotal = ipcDistribution.reduce((sum, item) => sum + item.directIpcMainHandle, 0);

const result = {
  generatedAt: new Date().toISOString(),
  scanRoots,
  filesScanned: records.length,
  sourceLines: records.reduce((sum, record) => sum + record.lineCount, 0),
  fileScale: scale,
  disabledControls: { total: disabledTotal, suspectedDumb: disabledHits.length, suspectedDumbTop30: disabledHits.slice(0, 30) },
  nativeDialogs: { total: nativeDialogHits.length, hits: nativeDialogHits },
  iconOnlyButtons: { total: iconButtonHits.length, hits: iconButtonHits },
  rendererRawErrorPassThrough: { total: rendererErrorHits.length, hits: rendererErrorHits },
  consoleLog: { total: consoleLogHits.length, hits: consoleLogHits },
  ipc: { channelCount: channels.length, eventChannelCount: channels.filter((item) => item.event).length, channels, handleTrustedRegistrations: ipcTrustedTotal, directIpcMainHandleCalls: ipcDirectTotal, registrationDistribution: ipcDistribution },
};

function markdownList(items, formatter) {
  return items.length ? items.map((item) => `- ${formatter(item)}`).join("\n") : "- 无";
}
function markdownHit(hit) {
  const text = hit.text ? ` — ${hit.text.replace(/\|/g, "\\|")}` : "";
  return `\`${hit.path}:${hit.line}\`${text}`;
}
function renderMarkdown(data) {
  const lines = [
    "# MUXI 产品质量门禁审计摘要",
    "",
    `- 生成时间（UTC）: ${data.generatedAt}`,
    `- 扫描范围: ${data.scanRoots.join(", ")}`,
    `- 扫描文件: ${data.filesScanned} 个，源码行: ${data.sourceLines.toLocaleString()} 行`,
    "",
    "## 文件规模",
    "",
    `- 超过 500 行: ${data.fileScale.over500.length} 个`,
    markdownList(data.fileScale.over500, (item) => "`" + item.path + "` — " + item.lines + " 行"),
    `- 超过 800 行: ${data.fileScale.over800.length} 个`,
    markdownList(data.fileScale.over800, (item) => "`" + item.path + "` — " + item.lines + " 行"),
    "",
    "## 可访问性与错误提示",
    "",
    `- disabled= 控件: ${data.disabledControls.total} 个`,
    `- 疑似缺少原因提示: ${data.disabledControls.suspectedDumb} 个（以下最多展示 30 个）`,
    markdownList(data.disabledControls.suspectedDumbTop30, markdownHit),
    `- 仅图标或空文本且缺 title/aria-label 的 button: ${data.iconOnlyButtons.total} 个`,
    markdownList(data.iconOnlyButtons.hits.slice(0, 30), markdownHit),
    `- 渲染层 String(err)/err.message 命中: ${data.rendererRawErrorPassThrough.total} 个`,
    markdownList(data.rendererRawErrorPassThrough.hits.slice(0, 30), markdownHit),
    "",
    "## 原生弹窗与日志",
    "",
    `- 原生 alert/confirm/prompt 命中: ${data.nativeDialogs.total} 个`,
    markdownList(data.nativeDialogs.hits.slice(0, 30), markdownHit),
    `- console.log 命中（扫描范围已排除 scripts/）: ${data.consoleLog.total} 个`,
    markdownList(data.consoleLog.hits.slice(0, 30), markdownHit),
    "",
    "## IPC",
    "",
    `- IPC channel 常量: ${data.ipc.channelCount} 个，其中事件通道 ${data.ipc.eventChannelCount} 个`,
    `- handleTrusted 注册: ${data.ipc.handleTrustedRegistrations} 个，直接 ipcMain.handle 调用: ${data.ipc.directIpcMainHandleCalls} 个`,
    markdownList(data.ipc.registrationDistribution, (item) => "`" + item.path + "` — handleTrusted " + item.handleTrusted + " 个，直接 handle " + item.directIpcMainHandle + " 个"),
    "",
    "_说明: 这是只读的语法模式审计，不替代 ESLint、类型检查或人工验收。_",
  ];
  return lines.join("\n");
}

if (jsonMode) console.log(JSON.stringify(result, null, 2));
else console.log(renderMarkdown(result));
process.exitCode = 0;
