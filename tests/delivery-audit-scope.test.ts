import { describe, expect, it } from "vitest";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { auditFor, auditScopeNote, type ScopedAudit } from "../src/renderer/src/lib/delivery-audit-scope";

const audit = (checked: number): DeliveryAuditDto => ({ checked, issues: [] });
const scoped = (projectId: string, checked: number): ScopedAudit => ({ projectId, audit: audit(checked) });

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
