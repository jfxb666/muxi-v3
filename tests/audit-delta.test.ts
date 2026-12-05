import { describe, expect, it } from "vitest";
import type { DeliveryAuditDto, DeliveryInconsistencyDto } from "../src/shared/schemas/delivery-ipc";
import { auditDelta, auditDeltaText } from "../src/shared/audit-delta";

const leftover = (path: string, bytes: number, kind = "draft_failed_orphan") => ({
  kind,
  jobId: "job_1",
  editPlanId: "plan_1",
  target: "jianying",
  detail: "x",
  path,
  bytes,
});

const state = (issues: DeliveryInconsistencyDto[]): DeliveryAuditDto => ({ checked: 1, issues });

describe("两次自检之间的变化", () => {
  it("第一次自检没有可比对象", () => {
    expect(auditDelta(null, state([leftover("/d/MUXI-1", 100)]))).toBeNull();
  });

  it("清掉之后报「释放了多少」", () => {
    const delta = auditDelta(state([leftover("/d/MUXI-1", 2048), leftover("/d/MUXI-2", 1024)]), state([leftover("/d/MUXI-2", 1024)]));
    expect(delta?.cleared.map((item) => item.path)).toEqual(["/d/MUXI-1"]);
    expect(delta?.clearedBytes).toBe(2048);
    expect(auditDeltaText(delta)).toBe("自上次自检以来：清掉 1 个残留（释放 2.0 KB）");
  });

  it("新产生的残留也说出来（别让「清掉」掩盖「又多了」）", () => {
    const delta = auditDelta(state([leftover("/d/MUXI-1", 1024)]), state([leftover("/d/MUXI-9", 4096)]));
    expect(delta?.appeared.map((item) => item.path)).toEqual(["/d/MUXI-9"]);
    expect(auditDeltaText(delta)).toBe("自上次自检以来：清掉 1 个残留（释放 1.0 KB），新出现 1 个（4.0 KB）");
  });

  it("没有变化就不说话", () => {
    const same = state([leftover("/d/MUXI-1", 1024)]);
    expect(auditDelta(same, same)).toBeNull();
  });

  it("没有路径的状态矛盾不参与「清掉」的判断", () => {
    const before = state([{ kind: "dangling_reference", jobId: "j1", editPlanId: "p1", target: "mp4", detail: "x" }]);
    const after = state([]);
    expect(auditDelta(before, after)).toBeNull();
  });

  it("体量未知按 0 计，文案仍给条数", () => {
    const delta = auditDelta(state([leftover("/d/MUXI-1", 0)]), state([]));
    expect(auditDeltaText(delta)).toBe("自上次自检以来：清掉 1 个残留（释放 0 B）");
  });
});
