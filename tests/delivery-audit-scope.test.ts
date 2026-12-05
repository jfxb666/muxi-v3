import { describe, expect, it } from "vitest";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { auditAgeNote, auditFor, auditScopeNote, type ScopedAudit } from "../src/renderer/src/lib/delivery-audit-scope";

const audit = (checked: number): DeliveryAuditDto => ({ checked, issues: [] });
const scoped = (projectId: string, checked: number, ranAt = "2026-12-05T12:00:00.000Z"): ScopedAudit => ({ projectId, audit: audit(checked), ranAt });

describe("自检结论跟着项目走", () => {
  it("同项目才显示", () => {
    expect(auditFor(scoped("p1", 2), "p1")?.checked).toBe(2);
  });

  it("换了项目不显示上一份结论（否则会照着错的清单删文件）", () => {
    expect(auditFor(scoped("p1", 2), "p2")).toBeNull();
  });

  it("没有自检过就什么都不说", () => {
    expect(auditFor(null, "p1")).toBeNull();
    expect(auditScopeNote(null, "p1")).toBeNull();
  });

  it("同项目不提示，换项目才解释为什么不见了", () => {
    expect(auditScopeNote(scoped("p1", 2), "p1")).toBeNull();
    expect(auditScopeNote(scoped("p1", 2), "p2")).toContain("属于上一个项目");
  });
});

describe("自检有多旧", () => {
  const now = Date.parse("2026-12-05T12:00:00.000Z");
  it("刚刚跑的不说「0 分钟前」", () => {
    expect(auditAgeNote(scoped("p1", 1, "2026-12-05T11:59:40.000Z"), "p1", now)).toBe("自检于刚刚");
  });

  it("分钟、小时、天三档", () => {
    expect(auditAgeNote(scoped("p1", 1, "2026-12-05T11:48:00.000Z"), "p1", now)).toBe("自检于 12 分钟前");
    expect(auditAgeNote(scoped("p1", 1, "2026-12-05T09:00:00.000Z"), "p1", now)).toBe("自检于 3 小时前");
    expect(auditAgeNote(scoped("p1", 1, "2026-12-03T12:00:00.000Z"), "p1", now)).toBe("自检于 2 天前");
  });

  it("换项目、无结论、时间不可解析都不猜", () => {
    expect(auditAgeNote(scoped("p1", 1, "2026-12-05T11:48:00.000Z"), "p2", now)).toBeNull();
    expect(auditAgeNote(null, "p1", now)).toBeNull();
    expect(auditAgeNote(scoped("p1", 1, "not-a-time"), "p1", now)).toBeNull();
  });
});
