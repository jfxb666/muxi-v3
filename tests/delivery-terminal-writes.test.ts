import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 状态写入必须带状态谓词。
 *
 * `delivery-service.ts` 里每一次改 `delivery_jobs.status` 都靠 `WHERE … AND status = '…'`
 * 做乐观并发：迟到的端口结果、用户取消、恢复扫描三者可能同时在场，少一个谓词就会把
 * 「已取消」改回「已完成」。`edit-plan-service.ts` 的 validate / lock 是同一类：
 * 判完状态到真正写入之间，计划可能刚被别人 lock 或 supersede。
 *
 * 这类遗漏不会让任何正向用例失败，所以单独盯住它。
 * 这是源码级断言，不是行为级：它只能用来说明「没有裸写状态的语句」，
 * 行为侧由 `delivery-state-transitions.test.ts` 与 `edit-plan-service.test.ts` 覆盖。
 */

const ROOT = join(__dirname, "..");

/** 递归收集 src/main 下的 .ts，供全仓扫描用。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}
const DELIVERY = readFileSync(join(ROOT, "src", "main", "services", "delivery-service.ts"), "utf8");
const EDIT_PLAN = readFileSync(join(ROOT, "src", "main", "services", "edit-plan-service.ts"), "utf8");

interface StatusWrite {
  status: string;
  hasStatusPredicate: boolean;
  snippet: string;
}

function statusWrites(text: string, table: string): StatusWrite[] {
  const writes: StatusWrite[] = [];
  // 抓「UPDATE <table> … SET status = 'x'」到该语句结束的分号。
  const pattern = new RegExp("UPDATE\\s+" + table + "[\\s\\S]*?SET[\\s\\S]*?status\\s*=\\s*'([a-z_]+)'[\\s\\S]*?;", "g");
  for (const match of text.matchAll(pattern)) {
    const statement = match[0];
    const whereIndex = statement.indexOf("WHERE");
    const where = whereIndex < 0 ? "" : statement.slice(whereIndex);
    writes.push({
      status: match[1]!,
      hasStatusPredicate: /status\s*(=|IN)\s*['(]/.test(where),
      snippet: statement.replace(/\s+/g, " ").slice(0, 160),
    });
  }
  return writes;
}

describe("交付任务的状态谓词", () => {
  it("扫描本身有效：至少能找出四条改状态的语句", () => {
    expect(statusWrites(DELIVERY, "delivery_jobs").length).toBeGreaterThanOrEqual(4);
  });

  it("每一条改 status 的 UPDATE 都在 WHERE 里再判一次 status", () => {
    const offenders = statusWrites(DELIVERY, "delivery_jobs")
      .filter((write) => !write.hasStatusPredicate)
      .map((write) => write.status + " → " + write.snippet);
    expect(offenders).toEqual([]);
  });

  it("终态写入都是显式枚举，没有拼出来的状态名", () => {
    for (const write of statusWrites(DELIVERY, "delivery_jobs")) {
      expect(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]).toContain(write.status);
    }
  });
});

describe("编辑计划的状态谓词", () => {
  it("锁与校验写回都必须条件化（锁定与取代会与它们竞争）", () => {
    const writes = statusWrites(EDIT_PLAN, "edit_plans");
    // 至少：superseded、locked、以及 validate 的参数化写回
    expect(writes.length).toBeGreaterThanOrEqual(2);

    const offenders = writes
      .filter((write) => !write.hasStatusPredicate)
      .map((write) => write.status + " → " + write.snippet);
    expect(offenders).toEqual([]);
  });

  it("校验写回用的是状态白名单，不是任意状态都能写", () => {
    const text = EDIT_PLAN;
    expect(text).toContain("WHERE id = ? AND status IN ('draft','validated','rejected')");
  });

  it("锁定只接受 draft / validated，且写不进去要如实报错", () => {
    expect(EDIT_PLAN).toContain("WHERE id = ? AND status IN ('draft','validated')");
    expect(EDIT_PLAN).toContain("不能锁定");
  });
});

/**
 * 全仓棘轮：状态写入缺谓词的数量只许减、不许增。
 *
 * 第一次扫描（2026-12-04）在 MUXI 现有代码里发现 44 处「SET status 但 WHERE 里不再判 status」，
 * 分布在渲染、扫描、工作流、Agent 等模块。它们不都等于 bug——有些写入的调用方自己做了互斥，
 * 有些表没有并发读者。但**没有一份清单的时候，新加的一处和旧的一处长得一模一样**，
 * 所以这里冻结基线：每文件每表的数量不得增加，新增组合直接失败并指出位置。
 *
 * 要改其中一个模块时，顺手把它那一行补上谓词，基线数字手动下调——
 * 这正是"只许减"的意思：数字只有在真的修好之后才允许变小。
 */
const UNGUARDED_STATUS_WRITES_BASELINE: Record<string, number> = {
  "src/main/ai/agent-action-journal.ts::agent_action_journal": 1,
  "src/main/ai/agent-run-store.ts::agent_runs": 2,
  "src/main/ai/analysis-service.ts::analysis_runs": 3,
  "src/main/services/batch-service.ts::batches": 1,
  "src/main/services/export-service.ts::export_records": 2,
  "src/main/services/recovery-service.ts::render_jobs": 1,
  "src/main/services/render-service.ts::render_jobs": 9,
  "src/main/services/render-service.ts::clips": 7,
  "src/main/services/scan-service.ts::project_scan_runs": 3,
  "src/main/services/story-batch-planner.ts::batches": 1,
  "src/main/workflows/maintenance.ts::workflow_stages": 1,
  "src/main/workflows/maintenance.ts::workflow_runs": 1,
  "src/main/workflows/workflow-service.ts::workflow_stages": 2,
  "src/main/workflows/workflow-service.ts::workflow_runs": 10,
};

function countUnguardedStatusWrites(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of walk(join(ROOT, "src", "main"))) {
    const text = readFileSync(file, "utf8");
    // SQL 在源码里是模板字符串：语句结束于下一个反引号或 `");`。断掉这两种终止符即可切出整段 SQL。
    for (const match of text.matchAll(/UPDATE\s+(\w+)\s+([\s\S]*?)(?=`|"\))/g)) {
      const body = match[2] ?? "";
      if (!/SET[\s\S]*?\bstatus\s*=/.test(body)) continue;
      const where = (body.match(/WHERE[\s\S]*$/i) ?? [""])[0] ?? "";
      if (/WHERE[\s\S]*\bstatus\b/i.test(where)) continue;
      const key = relative(ROOT, file).replace(/\\/g, "/") + "::" + match[1];
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

describe("全仓棘轮：缺状态谓词的写入不得增加", () => {
  it("每个文件与表的组合都不超过冻结基线", () => {
    const actual = countUnguardedStatusWrites();
    const grown: string[] = [];
    for (const [key, count] of Object.entries(actual)) {
      const allowed = UNGUARDED_STATUS_WRITES_BASELINE[key] ?? 0;
      if (count > allowed) grown.push(key + " 现有 " + count + " 处，基线 " + allowed + " 处");
    }
    expect(grown).toEqual([]);
  });

  it("基线里已经修掉的条目必须从基线删除，避免数字撒谎", () => {
    const actual = countUnguardedStatusWrites();
    const stale = Object.entries(UNGUARDED_STATUS_WRITES_BASELINE)
      .filter(([key, count]) => (actual[key] ?? 0) < count)
      .map(([key, count]) => key + " 基线 " + count + " 处，实际 " + (actual[key] ?? 0) + " 处");
    expect(stale).toEqual([]);
  });
});
