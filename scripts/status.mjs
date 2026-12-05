import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { acceptanceSummary, countChannels, extractPendingItems, extractStageRows, renderOnePager } from "./status-one-pager.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const exists = (relative) => fs.existsSync(path.join(root, relative));

const spec = read("docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md");
const registrations = read("src/main/ipc/register-ipc.ts");
const deliveryRegistrations = read("src/main/ipc/register-delivery-ipc.ts");
const tablePath = "docs/acceptance/2026-12-04-spec-10/evidence/acceptance-table.json";
const acceptance = exists(tablePath) ? acceptanceSummary(JSON.parse(read(tablePath))) : null;
const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

const text = renderOnePager({
  generatedAt: new Date().toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }) + " +0800",
  head,
  pending: extractPendingItems(spec),
  stages: extractStageRows(spec),
  channels: countChannels(deliveryRegistrations, registrations),
  acceptance,
  draftsDirVerdict: "未检查（跑 npm run env:check）",
});

fs.writeFileSync(path.join(root, "docs/STATUS_ONE_PAGER.md"), text);
console.log(text);
