import { describe, expect, it } from "vitest";
import {
  currentVersionNotice,
  deliverButtonLabel,
  versionDeliveryNote,
  versionDeliveryTone,
} from "../src/renderer/src/lib/plan-version-view";
import type { PlanDeliveryCountDto } from "../src/shared/schemas/delivery-ipc";

function count(overrides: Partial<PlanDeliveryCountDto> = {}): PlanDeliveryCountDto {
  return {
    planId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    total: 3,
    succeeded: 2,
    failed: 1,
    currentVersion: 3,
    lastStatus: "succeeded",
    lastAt: "2026-12-05T02:00:00.000Z",
    ...overrides,
  };
}

describe("versionDeliveryNote（§25.129）", () => {
  it("没交付过就不写（不要「交付 0 次」这种噪音）", () => {
    expect(versionDeliveryNote(undefined)).toBeNull();
    expect(versionDeliveryNote(null)).toBeNull();
    expect(versionDeliveryNote(count({ total: 0, currentVersion: 0 }))).toBeNull();
  });

  it("全部都是当前版本时明确说「都是」", () => {
    expect(versionDeliveryNote(count({ total: 2, currentVersion: 2 }))).toBe("交付 2 次（都是当前版本）");
  });

  it("一次都不是当前版本时明确说「都不是」——这是最该被看见的情况", () => {
    expect(versionDeliveryNote(count({ total: 2, currentVersion: 0 }))).toBe("交付 2 次（都不是当前版本）");
    expect(versionDeliveryTone(count({ total: 2, currentVersion: 0 }))).toBe("warning");
  });

  it("混合时给出拆分", () => {
    expect(versionDeliveryNote(count({ total: 3, currentVersion: 2 }))).toBe("交付 3 次（当前版本 2 次）");
    expect(versionDeliveryTone(count({ total: 3, currentVersion: 2 }))).toBe("neutral");
  });

  it("计数越界（脏数据）按 0..total 夹取，不输出「当前版本 5 次（共 3 次）」", () => {
    expect(versionDeliveryNote(count({ total: 3, currentVersion: 5 }))).toBe("交付 3 次（都是当前版本）");
    expect(versionDeliveryNote(count({ total: 3, currentVersion: -2 }))).toBe("交付 3 次（都不是当前版本）");
  });
});

describe("deliverButtonLabel（§25.130）", () => {
  it("从没交付过时保持「开始交付」（冷启动改文案会让人以为出了问题）", () => {
    expect(deliverButtonLabel(undefined)).toBe("开始交付");
    expect(deliverButtonLabel(count({ total: 0, currentVersion: 0 }))).toBe("开始交付");
  });

  it("全都跑的是当前内容时也不改名", () => {
    expect(deliverButtonLabel(count({ total: 3, currentVersion: 3 }))).toBe("开始交付");
    expect(deliverButtonLabel(count({ total: 3, currentVersion: 1 }))).toBe("开始交付");
  });

  it("交付过但一次都不是当前版本时，名字要说清这次动的是哪一版", () => {
    expect(deliverButtonLabel(count({ total: 3, currentVersion: 0 }))).toBe("交付当前版本");
  });
});

describe("currentVersionNotice（§25.130）", () => {
  it("没交付过、或当前版本已经交付过，都不提醒", () => {
    expect(currentVersionNotice(undefined)).toBeNull();
    expect(currentVersionNotice(count({ total: 0, currentVersion: 0 }))).toBeNull();
    expect(currentVersionNotice(count({ total: 3, currentVersion: 2 }))).toBeNull();
  });

  it("一次都不是当前版本时，说明「现在这份还没产出过成片」", () => {
    const note = currentVersionNotice(count({ total: 3, currentVersion: 0 }));
    expect(note).toContain("交付过 3 次");
    expect(note).toContain("都不是当前内容");
    expect(note).toContain("还没产出过成片");
  });
});
