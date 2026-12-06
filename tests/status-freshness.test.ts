import { describe, expect, it } from "vitest";
import { compareStatus, stripVolatile } from "../scripts/status-one-pager.mjs";

const page = [
  "# MUXI 现状一页纸（自动生成，勿手改）",
  "",
  "生成于 2026-12-05 17:49:21 +0800 · HEAD 7707d5f · 由 `scripts/status-one-pager.mjs` 抽取。",
  "",
  "## 等你拍板",
  "",
  "1. `overlay.assetId` 必填 vs 素材库资产未必登记",
].join("\n");

describe("一页纸是否过期（§26.42）", () => {
  it("时间戳与 HEAD 变了不算过期——否则每次提交都会红", () => {
    const fresh = page.replace("2026-12-05 17:49:21", "2026-12-05 18:10:02").replace("7707d5f", "a11b7c9");
    expect(compareStatus(page, fresh).same).toBe(true);
  });

  it("事实变了要红，并指出第一处找不到的行", () => {
    const fresh = page.replace("`overlay.assetId` 必填 vs 素材库资产未必登记", "`overlay.assetId` 可以为 null");
    const result = compareStatus(page, fresh);
    expect(result.same).toBe(false);
    expect(result.reason).toContain("可以为 null");
  });

  it("少了内容也要红（删除比改动更隐蔽）", () => {
    const fresh = page.split("\n").slice(0, -1).join("\n");
    expect(compareStatus(page, fresh).same).toBe(false);
    expect(stripVolatile(page)).not.toContain("生成于");
  });

  it("Windows CRLF 检出的文件与 LF 渲染结果比对不能误报过期", () => {
    const crlfCommitted = page.replace(/\n/g, "\r\n");
    expect(compareStatus(crlfCommitted, page)).toEqual({ same: true, reason: null });
  });
});
