import { describe, expect, it } from "vitest";
import {
  acceptanceSummary,
  countChannels,
  extractPendingItems,
  extractStageRows,
  renderOnePager,
} from "../scripts/status-one-pager.mjs";

const spec = [
  "### 26.2 留空项（等产品口径，未擅自改契约）",
  "",
  "1. **`overlay.assetId` 必填 vs 素材库资产未必登记。** CEP 的 `overlaySchema` 要求……",
  "   - (a) 保持现状；",
  "2. **片尾算不算预算。** 旧版只约束主轨。",
  "",
  "### 26.5 一组多方案",
  "",
  "### 26.6 旧版十个阶段 → 新版能力对照",
  "",
  "| 旧版阶段 | 新版落点 | 状态 |",
  "| --- | --- | --- |",
  "| `inventory`（素材盘点） | `assets` 表 | 已有，语义一致 |",
  "| `audio-snap`（切点吸到静音） | `audio-snap.ts` | **本轮补齐**（只建议，不自动应用） |",
  "",
  "结论：十项全部已有等价落点。",
].join("\n");

describe("现状一页纸的抽取（§26.41）", () => {
  it("留空项取加粗标题，带编号，不把子项(d)算成问题", () => {
    const items = extractPendingItems(spec);
    expect(items.map((item) => item.index)).toEqual([1, 2]);
    expect(items[0].title).toBe("`overlay.assetId` 必填 vs 素材库资产未必登记");
    expect(items[1].title).toBe("片尾算不算预算");
  });

  it("阶段表只取表格行，状态剥掉括号补充", () => {
    const rows = extractStageRows(spec);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ stage: "inventory", status: "已有，语义一致" });
    // 加粗的结论只取括号之前那一段：括号里是补充说明，不属于状态。
    expect(rows[1]).toEqual({ stage: "audio-snap", status: "本轮补齐" });
  });

  it("抽不到就说抽不到，不写「暂无」——两件事不一样", () => {
    const text = renderOnePager({
      generatedAt: "2026-12-05 17:50 +0800",
      head: "abc1234",
      pending: extractPendingItems("没有这一节"),
      stages: extractStageRows("没有这一节"),
      channels: { total: 195, delivery: 37 },
      acceptance: null,
      draftsDirVerdict: null,
    });
    expect(text).toContain("没从 SPEC §26.2 抽到留空项");
    expect(text).toContain("没从 SPEC §26.6 抽到对照表");
    expect(text).not.toContain("暂无");
  });

  it("channel 计数分开报：交付面与整个应用不是一回事", () => {
    const counts = countChannels('handle("muxi:delivery:start")', 'handle("muxi:projects:list")', 'handle("muxi:delivery:start")');
    expect(counts).toEqual({ total: 2, delivery: 1 });
  });

  it("验收快照只数 PASS，并带上时间与 HEAD", () => {
    const summary = acceptanceSummary({
      generatedAt: "2026-12-05 17:36 +0800",
      head: "55a8feb",
      rows: [{ status: "PASS" }, { status: "PASS" }, { status: "FAIL" }],
    });
    expect(summary).toEqual({ generatedAt: "2026-12-05 17:36 +0800", head: "55a8feb", passed: 2, total: 3 });
    expect(acceptanceSummary(null)).toBeNull();
  });

  it("一页纸必须自证来源与「改责任源」的指引", () => {
    const text = renderOnePager({
      generatedAt: "2026-12-05 17:50 +0800",
      head: "abc1234",
      pending: extractPendingItems(spec),
      stages: extractStageRows(spec),
      channels: { total: 195, delivery: 37 },
      acceptance: { generatedAt: "2026-12-05 17:36 +0800", head: "55a8feb", passed: 27, total: 27 },
      draftsDirVerdict: null,
    });
    expect(text).toContain("自动生成，勿手改");
    expect(text).toContain("npm run status");
    expect(text).toContain("27/27 PASS");
    expect(text).toContain("2 项，其中");
  });
});
