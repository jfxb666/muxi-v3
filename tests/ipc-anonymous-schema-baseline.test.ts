import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 匿名 schema 的棘轮（SPEC-10 §25.162）。
 *
 * `validate(z.object({ ... }), raw)` 里的形状没有名字，界面只能另写一份，
 * 两边不一致时没有编译器说话（§25.159–§25.161 三类漂移都出自这里）。
 *
 * 这里把数量冻结在基线，只许减少：每命名一个 schema 就把数字往下调一格。
 * 期望值是精确数而不是上限——降了却不更新，说明有人绕过了这条记录。
 */

const SOURCE = readFileSync(join(__dirname, "..", "src", "main", "ipc", "register-ipc.ts"), "utf8");
const ANONYMOUS_SCHEMA_BASELINE = 31;

function anonymousSchemas(): string[] {
  return [...SOURCE.matchAll(/validate\(\s*z\.object\(/g)].map((match, index) => String(index));
}

describe("IPC handler 里的匿名 schema 只减不增", () => {
  it("当前数量等于基线（改名一个就下调一格）", () => {
    expect(anonymousSchemas().length).toBe(ANONYMOUS_SCHEMA_BASELINE);
  });

  it("已契约化的五组不再出现匿名 z.object", () => {
    // 这五组的 handler 必须用具名 schema；出现匿名说明有人新写了一处。
    for (const channel of [
      "muxi:assets:import",
      "muxi:batches:savePlan",
      "muxi:workflows:dispatch",
      "muxi:projects:create",
      "muxi:delivery:start",
      "muxi:storyKnowledge:createEntity",
      "muxi:storyKnowledge:createEvent",
      "muxi:storyKnowledge:createRelation",
    ]) {
      const index = SOURCE.indexOf(channel);
      if (index < 0) continue;
      const next = SOURCE.indexOf("ipcMain.handle(", index + 1);
      const block = SOURCE.slice(index, next < 0 ? undefined : next);
      expect(block).not.toContain("validate(z.object(");
    }
  });
});
