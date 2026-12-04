import { describe, expect, it } from "vitest";
import {
  clearDraft,
  draftKey,
  loadDraft,
  restoreNote,
  saveDraft,
  type DraftRecord,
  type DraftStoreLike,
} from "../src/renderer/src/lib/segment-draft-store";

function memoryStore(seed: Record<string, string> = {}): DraftStoreLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

function record(overrides: Partial<DraftRecord> = {}): DraftRecord {
  return {
    planId: "plan_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    planVersion: 2,
    savedAt: "2026-12-04T00:00:00.000Z",
    segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 8000, role: "hook", audioMode: "source" }],
    ...overrides,
  };
}

describe("saveDraft / loadDraft", () => {
  it("保存后按同一版本能恢复，并带上 savedAt", () => {
    const store = memoryStore();
    saveDraft(store, record());
    const loaded = loadDraft(store, { planId: record().planId, planVersion: 2 });
    expect(loaded.reason).toBe("restored");
    expect(loaded.draft?.segments).toHaveLength(1);
    expect(loaded.draft?.savedAt).toBe("2026-12-04T00:00:00.000Z");
  });

  it("没有暂存时返回 missing，不制造空草稿", () => {
    const loaded = loadDraft(memoryStore(), { planId: "plan_bbbbbbbbbbbbbbbbbbbbbbbbbbb", planVersion: 1 });
    expect(loaded).toEqual({ draft: null, reason: "missing" });
  });

  it("基线版本变了就丢弃并报 stale，同时删掉键", () => {
    const store = memoryStore();
    saveDraft(store, record({ planVersion: 1 }));
    const loaded = loadDraft(store, { planId: record().planId, planVersion: 2 });
    expect(loaded.reason).toBe("stale");
    expect(loaded.draft).toBeNull();
    expect(store.data.has(draftKey(record().planId))).toBe(false);
  });

  it("JSON 坏掉时报 corrupt 并删键", () => {
    const store = memoryStore({ [draftKey(record().planId)]: "{not json" });
    expect(loadDraft(store, { planId: record().planId, planVersion: 2 })).toEqual({ draft: null, reason: "corrupt" });
    expect(store.data.size).toBe(0);
  });

  it("结构不合法（缺字段、区间倒置、角色未知）一律算 corrupt", () => {
    const broken = [
      { ...record(), segments: [{ assetId: "a1", srcInMs: 8000, srcOutMs: 0, role: "hook", audioMode: "source" }] },
      { ...record(), segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 10, role: "chorus", audioMode: "source" }] },
      { ...record(), segments: [{ srcInMs: 0, srcOutMs: 10, role: "hook", audioMode: "source" }] },
      { ...record(), segments: [] },
      { ...record(), planId: "plan_cccccccccccccccccccccccccc" },
    ];
    for (const payload of broken) {
      const store = memoryStore({ [draftKey(record().planId)]: JSON.stringify(payload) });
      expect(loadDraft(store, { planId: record().planId, planVersion: 2 }).reason).toBe("corrupt");
    }
  });

  it("空段清单不写键（保存 0 段没有恢复价值）", () => {
    const store = memoryStore();
    saveDraft(store, record({ segments: [] }));
    expect(store.data.size).toBe(0);
  });

  it("不同计划的草稿互不覆盖", () => {
    const store = memoryStore();
    const other = record({ planId: "plan_dddddddddddddddddddddddddd", planVersion: 1 });
    saveDraft(store, record());
    saveDraft(store, other);
    expect(store.data.size).toBe(2);
    expect(loadDraft(store, { planId: other.planId, planVersion: 1 }).reason).toBe("restored");
  });
});

describe("clearDraft / restoreNote", () => {
  it("清除只影响该计划", () => {
    const store = memoryStore();
    const other = record({ planId: "plan_eeeeeeeeeeeeeeeeeeeeeeeeee", planVersion: 1 });
    saveDraft(store, record());
    saveDraft(store, other);
    clearDraft(store, record().planId);
    expect(loadDraft(store, { planId: record().planId, planVersion: 2 }).reason).toBe("missing");
    expect(loadDraft(store, { planId: other.planId, planVersion: 1 }).reason).toBe("restored");
  });

  it("只有 restored 之外的情况才有可展示的说明", () => {
    expect(restoreNote("missing")).toBe("");
    expect(restoreNote("restored")).toContain("已恢复");
    expect(restoreNote("stale")).toContain("基线已经换成新版本");
    expect(restoreNote("corrupt")).toContain("无法解析");
  });
});
