import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mainTrackVolumes, readDraftVolumes } from "../src/main/edit-plan/draft-volume";

/**
 * 从草稿回读主轨音量（§26.132）。
 *
 * 这些用例钉的是「三种结果不能混」：读到且全是 0、读到却还有声音、读不到。
 * 混起来的后果是 §26.130 那类 bug 的翻版——把「没核到」写成「通过」。
 */
const volumesOf = (tracks: unknown) => JSON.stringify({ tracks });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("草稿主轨音量回读（§26.132）", () => {
  it("按轨名找主轨，缺 volume 字段按剪映默认 1", () => {
    const text = volumesOf([
      { type: "video", name: "片尾", segments: [{ volume: 0.4 }] },
      { type: "video", name: "主视频轨", segments: [{ volume: 0 }, {}, { volume: 0 }] },
    ]);
    expect(mainTrackVolumes(text)).toEqual({ volumes: [0, 1, 0], trackName: "主视频轨" });
  });

  it("没有带名字的轨时退回第一个视频轨（CLI 不总给名字）", () => {
    const text = volumesOf([
      { type: "audio", name: "", segments: [{ volume: 1 }] },
      { type: "video", name: "", segments: [{ volume: 0 }, { volume: 0 }] },
    ]);
    expect(mainTrackVolumes(text)?.volumes).toEqual([0, 0]);
  });

  it("不是 JSON、没有 tracks、没有视频轨一律返回 null（不能当 0 处理）", () => {
    expect(mainTrackVolumes("not json")).toBeNull();
    expect(mainTrackVolumes(JSON.stringify({}))).toBeNull();
    expect(mainTrackVolumes(JSON.stringify({ tracks: [{ type: "audio", segments: [] }] }))).toBeNull();
  });

  it("读磁盘：目录里没有 draft_content.json 时返回 null，不抛", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-vol-"));
    dirs.push(dir);
    expect(readDraftVolumes(dir)).toBeNull();
  });

  it("读磁盘：明文草稿能读出来（命令行写出的草稿就是这种）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-vol-"));
    dirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "draft_content.json"),
      volumesOf([{ type: "video", name: "主视频轨", segments: [{ volume: 0 }, { volume: 0 }] }]),
      "utf8",
    );
    expect(readDraftVolumes(dir)?.volumes).toEqual([0, 0]);
  });

  it("读磁盘：文件存在但内容是二进制/加密时返回 null", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-vol-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "draft_content.json"), Buffer.from([0x00, 0xff, 0x13, 0x37]));
    expect(readDraftVolumes(dir)).toBeNull();
  });
});
