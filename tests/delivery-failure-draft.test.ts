import { describe, expect, it } from "vitest";
import { failureDraft, failureDraftText } from "../src/renderer/src/lib/delivery-failure-draft";

const job = (errorDetails: unknown) => ({ facts: { errorDetails } });

describe("失败时的草稿现场（§26.62）", () => {
  it("有轨就报几轨与条目分布", () => {
    const facts = failureDraft(job({ draftPath: "/d/MUXI-1", stage: "structure", tracks: [{ id: "main", entries: 2 }, { id: "outro", entries: 1 }] }));
    expect(facts?.draftPath).toBe("/d/MUXI-1");
    expect(failureDraftText(facts)).toBe("失败时草稿 2 轨（停在 structure 检查）：main 2 条 · outro 1 条");
  });

  it("读不到条目数与条数为 0 不是一回事", () => {
    const facts = failureDraft(job({ tracks: [{ id: "main", entries: null }, { id: "template", entries: 0 }] }));
    expect(failureDraftText(facts)).toBe("失败时草稿 2 轨：template 0 条 · 1 轨条目数未知");
  });

  it("只有路径、没有轨：说保留在磁盘上，不说轨结构", () => {
    expect(failureDraftText(failureDraft(job({ draftPath: "/d/X" })))).toBe("失败时草稿保留在磁盘上（轨结构没读出来）");
  });

  it("非草稿失败整段不出现", () => {
    expect(failureDraft(job({ segmentIndex: 2 }))).toBeNull();
    expect(failureDraftText(null)).toBeNull();
    expect(failureDraft({ facts: null })).toBeNull();
    expect(failureDraft(null)).toBeNull();
  });

  it("脏数据不开天窗：非数组轨、缺 id、负数条目都丢掉", () => {
    const facts = failureDraft(job({ draftPath: " ", tracks: [{ entries: 3 }, { id: "", entries: 1 }, { id: "main", entries: -1 }, { id: "audio", entries: 4 }] }));
    expect(facts?.draftPath).toBeNull();
    expect(failureDraftText(facts)).toBe("失败时草稿 2 轨：audio 4 条 · 1 轨条目数未知");
  });
});
