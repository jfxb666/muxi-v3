import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { overlayRanges, readOverlayRanges } from "../src/main/edit-plan/draft-overlay-range";

/**
 * 片尾/模板落在哪一段（§26.134）。
 *
 * 这条检查要回答的是「位置对不对」：轨数、段数、角色、音量都能对上，
 * 片尾被放到开头或模板只铺了前 3 秒时，画面依旧错。
 */
const content = (tracks: unknown) => JSON.stringify({ tracks });
const us = (ms: number) => ms * 1000;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("草稿里覆盖层的时间范围（§26.134）", () => {
  it("片尾接在主轨之后、模板从头铺到片尾末尾", () => {
    const ranges = overlayRanges(
      content([
        { name: "MUXI 主视频轨 · A", segments: [{ target_timerange: { start: 0, duration: us(4000) } }] },
        { name: "MUXI 片尾 · A", segments: [{ target_timerange: { start: us(4000), duration: us(3000) } }] },
        { name: "MUXI 模板 · A", segments: [{ target_timerange: { start: 0, duration: us(7000) } }] },
      ]),
    );
    expect(ranges).toEqual([
      { role: "outro", name: "MUXI 片尾 · A", startMs: 4000, durationMs: 3000, segments: 1 },
      { role: "template", name: "MUXI 模板 · A", startMs: 0, durationMs: 7000, segments: 1 },
    ]);
  });

  it("模板由多段平铺时取整体覆盖范围（起点最早、末尾最晚）", () => {
    const ranges = overlayRanges(
      content([
        {
          name: "MUXI 模板 · A",
          segments: [
            { target_timerange: { start: 0, duration: us(2000) } },
            { target_timerange: { start: us(2000), duration: us(2000) } },
            { target_timerange: { start: us(4000), duration: us(1000) } },
          ],
        },
      ]),
    );
    expect(ranges?.[0]).toMatchObject({ startMs: 0, durationMs: 5000, segments: 3 });
  });

  it("主轨与认不出角色的轨不算覆盖层", () => {
    const ranges = overlayRanges(
      content([
        { name: "MUXI 主视频轨 · A", segments: [{ target_timerange: { start: 0, duration: us(4000) } }] },
        { name: "别的东西", segments: [{ target_timerange: { start: 0, duration: us(9000) } }] },
      ]),
    );
    expect(ranges).toEqual([]);
  });

  it("没有 target_timerange 的段被跳过；整条轨没有有效段就不出现", () => {
    const ranges = overlayRanges(content([{ name: "MUXI 片尾 · A", segments: [{}, { target_timerange: { start: "x" } }] }]));
    expect(ranges).toEqual([]);
  });

  it("非 JSON / 没有 tracks 返回 null（不能当「位置正确」）", () => {
    expect(overlayRanges("nope")).toBeNull();
    expect(overlayRanges(JSON.stringify({}))).toBeNull();
  });

  it("读磁盘：没有 draft_content.json 时返回 null，不抛", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-overlay-"));
    dirs.push(dir);
    expect(readOverlayRanges(dir)).toBeNull();
  });
});
