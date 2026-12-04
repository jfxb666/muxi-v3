import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
