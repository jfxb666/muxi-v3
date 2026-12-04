import { describe, expect, it } from "vitest";
import {
  provenanceLine,
  provenanceState,
  provenanceWarning,
  shortPlanId,
  shortSha,
} from "../src/renderer/src/lib/delivery-provenance";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

const job = {
  editPlanId: "plan_0123456789abcdefghjkmnpqrs",
  planVersion: 3,
  planIsHead: true,
  specSha256: SHA_A,
};

/**
 * 版本号会重排、标题会改，只有指纹不会变——这一行是把「成片」钉到「某一版计划」
 * 上的唯一证据。所以它的每条断言都在回答「会不会让人误判」。
 */
describe("交付来源证据行（SPEC-10 §25.110）", () => {
  it("写出人读的版本、计划身份与指纹前缀", () => {
    expect(provenanceLine(job)).toBe("v3（链头） · plan_0123456… · 指纹 aaaaaaaaaaaa");
  });

  it("历史版本明确标注，不让人以为是当前版本", () => {
    expect(provenanceLine({ ...job, planIsHead: false })).toContain("v3（历史）");
  });

  it("链头未知时不猜，只写版本", () => {
    expect(provenanceLine({ ...job, planIsHead: null })).toBe("v3 · plan_0123456… · 指纹 aaaaaaaaaaaa");
  });

  it("版本缺失时明说版本未知，而不是留空", () => {
    const line = provenanceLine({ ...job, planVersion: null, planIsHead: null });
    expect(line).toContain("版本未知");
    // 仍要给出计划身份与指纹：缺版本不代表不可核对。
    expect(line).toContain("plan_0123456…");
    expect(line).toContain("指纹 aaaaaaaaaaaa");
  });

  it("指纹不合法时不显示，也不把它裁成半截", () => {
    expect(shortSha("abc")).toBeNull();
    expect(shortSha(null)).toBeNull();
    expect(provenanceLine({ ...job, specSha256: "not-a-sha" })).toBe("v3（链头） · plan_0123456…");
  });

  it("计划 id 不合规时不显示", () => {
    expect(shortPlanId("uuid-1234")).toBeNull();
    expect(shortPlanId("plan_short")).toBe("plan_short…");
  });

  it("两边指纹相同判一致，不同判不一致", () => {
    expect(provenanceState(job, { planVersion: 3, specSha256: SHA_A })).toBe("match");
    expect(provenanceState(job, { planVersion: 3, specSha256: SHA_B })).toBe("mismatch");
  });

  it("缺一边时是 unknown，不是 mismatch——不然会去排查不存在的问题", () => {
    expect(provenanceState(null, { planVersion: 3, specSha256: SHA_A })).toBe("unknown");
    expect(provenanceState(job, null)).toBe("unknown");
    expect(provenanceState({ ...job, specSha256: "" }, { planVersion: 3, specSha256: SHA_A })).toBe("unknown");
  });

  it("只有真不一致才给警告，并且说明可能原因", () => {
    expect(provenanceWarning(job, { planVersion: 3, specSha256: SHA_A })).toBeNull();
    expect(provenanceWarning(job, null)).toBeNull();
    expect(provenanceWarning(job, { planVersion: 4, specSha256: SHA_B })).toContain("不是当前选中版本");
  });

  it("没有任何任务时不出一行", () => {
    expect(provenanceLine(null)).toBeNull();
  });
});
