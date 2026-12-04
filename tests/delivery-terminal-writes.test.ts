import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 终态写入必须带状态谓词。
 *
 * `delivery-service.ts` 里每一次改 `delivery_jobs.status` 都靠 `WHERE … AND status = '…'`
 * 做乐观并发：迟到的端口结果、用户取消、恢复扫描三者可能同时在场，少一个谓词就会把
 * 「已取消」改回「已完成」。这类遗漏不会让任何正向用例失败，所以单独盯住它。
 *
 * 这是源码级断言，不是行为级：它只能用来说明「没有裸写终态的语句」，
 * 行为侧由 `delivery-state-transitions.test.ts` 的并发取消用例覆盖。
 */

const SOURCE = readFileSync(join(__dirname, "..", "src", "main", "services", "delivery-service.ts"), "utf8");

interface StatusWrite {
  status: string;
  hasStatusPredicate: boolean;
  snippet: string;
}

function statusWrites(text: string): StatusWrite[] {
  const writes: StatusWrite[] = [];
  // 抓「UPDATE delivery_jobs … SET status = 'x'」到该语句结束的分号。
  const pattern = /UPDATE\s+delivery_jobs[\s\S]*?SET[\s\S]*?status\s*=\s*'([a-z_]+)'[\s\S]*?;/g;
  for (const match of text.matchAll(pattern)) {
    const statement = match[0];
    const where = statement.slice(statement.indexOf("WHERE"));
    writes.push({
      status: match[1]!,
      hasStatusPredicate: /status\s*(=|IN)\s*['(]/.test(where),
      snippet: statement.replace(/\s+/g, " ").slice(0, 160),
    });
  }
  return writes;
}

describe("终态写入的状态谓词", () => {
  it("扫描本身有效：至少能找出四条改状态的语句", () => {
    const writes = statusWrites(SOURCE);
    expect(writes.length).toBeGreaterThanOrEqual(4);
  });

  it("每一条改 status 的 UPDATE 都在 WHERE 里再判一次 status", () => {
    const offenders = statusWrites(SOURCE)
      .filter((write) => !write.hasStatusPredicate)
      .map((write) => write.status + " → " + write.snippet);
    expect(offenders).toEqual([]);
  });

  it("终态写入都是显式枚举，没有拼出来的状态名", () => {
    const writes = statusWrites(SOURCE);
    for (const write of writes) {
      expect(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]).toContain(write.status);
    }
  });
});
