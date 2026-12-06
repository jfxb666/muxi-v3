/**
 * 生成 docs/STATUS_ONE_PAGER.md（npm run status），或校验它是否过期（--check）。
 *
 * 两种模式共用同一条渲染路径：校验模式拿「刚渲染的文本」与「已提交的文件」比，
 * 只忽略「生成于 …」那一行——否则每次都会因为时间戳不同而报过期。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { acceptanceSummary, compareStatus, countChannels, extractPendingItems, extractStageRows, renderOnePager } from "./status-one-pager.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const exists = (relative) => fs.existsSync(path.join(root, relative));
const TARGET = "docs/STATUS_ONE_PAGER.md";

const spec = read("docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md");
const ipcDir = path.join(root, "src/main/ipc");
const deliveryRegistrations = read("src/main/ipc/register-delivery-ipc.ts");
const otherRegistrations = fs
  .readdirSync(ipcDir)
  .filter((name) => name.startsWith("register-") && name.endsWith(".ts") && name !== "register-delivery-ipc.ts")
  .sort()
  .map((name) => read(`src/main/ipc/${name}`));
const tablePath = "docs/acceptance/2026-12-04-spec-10/evidence/acceptance-table.json";
const acceptance = exists(tablePath) ? acceptanceSummary(JSON.parse(read(tablePath))) : null;
const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

function render(generatedAt) {
  return renderOnePager({
    generatedAt,
    head,
    pending: extractPendingItems(spec),
    stages: extractStageRows(spec),
    channels: countChannels(deliveryRegistrations, ...otherRegistrations),
    acceptance,
    draftsDirVerdict: null,
  });
}

if (process.argv.includes("--check")) {
  if (!exists(TARGET)) {
    console.error(`${TARGET} 不存在：先跑 npm run status`);
    process.exit(1);
  }
  const result = compareStatus(read(TARGET), render("CHECK"));
  if (result.same) {
    console.log(`PASS 一页纸与责任源一致（HEAD ${head}）`);
    process.exit(0);
  }
  console.error(`FAIL 一页纸已过期：${result.reason}`);
  console.error("     改事实请改责任源，然后跑 npm run status 重新生成（不要手改这个文件）");
  process.exit(1);
}

const text = render(new Date().toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }) + " +0800");
fs.writeFileSync(path.join(root, TARGET), text);
console.log(text);
