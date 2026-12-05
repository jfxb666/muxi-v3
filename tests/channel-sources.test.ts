import { describe, expect, it } from "vitest";
import fs from "node:fs";

/**
 * 交付面的 channel 数被三处各自记录：注册源、SPEC §15.1 的表、preload 契约（§26.44）。
 * 任何一处漂了，外部只要数一遍就能质疑「你们到底有几个接口」。这里三处同源比对。
 */
const HOST_ONLY = new Set(["muxi:delivery:executeNext"]);

function read(file: string): string {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

/** 注册源：只看真正的 handle("muxi:…") 调用，注释与类型里的提及不算。 */
export function registeredChannels(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/handle\(\s*"(muxi:[a-zA-Z]+:[a-zA-Z]+)"/g)) found.add(match[1]);
  for (const match of source.matchAll(/handle\(\s*\n?\s*"(muxi:[a-zA-Z]+:[a-zA-Z]+)"/g)) found.add(match[1]);
  for (const match of source.matchAll(/withTrustedSender\(\s*\n?\s*"(muxi:[a-zA-Z]+:[a-zA-Z]+)"/g)) found.add(match[1]);
  for (const match of source.matchAll(/register\(\s*"(muxi:[a-zA-Z]+:[a-zA-Z]+)"/g)) found.add(match[1]);
  return [...found].sort();
}

/** SPEC §15.1：只取以 `| ` 开头的表行，正文里提到的名字不算。 */
export function specTableChannels(spec: string): string[] {
  const start = spec.indexOf("### 15.1");
  const end = spec.indexOf("### 15.2", start);
  const section = spec.slice(start, end < 0 ? undefined : end);
  const found = new Set<string>();
  for (const line of section.split("\n")) {
    if (!line.startsWith("| `muxi:")) continue;
    const match = /^\|\s*`(muxi:[a-zA-Z]+:[a-zA-Z]+)`/.exec(line);
    if (match) found.add(match[1]);
  }
  return [...found].sort();
}

/** preload：界面真正能调的 channel（main-only 的扩展不出现）。 */
export function preloadChannels(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/"(muxi:(?:editPlans|delivery):[a-zA-Z]+)"/g)) found.add(match[1]);
  return [...found].sort();
}

const reg = registeredChannels(read("src/main/ipc/register-delivery-ipc.ts"));
const spec = specTableChannels(read("docs/Spec/SPEC-10-edit-plan-and-dual-delivery.md"));
const pre = preloadChannels(read("src/preload/index.ts"));

describe("交付面 channel 三处同源（§26.44）", () => {
  it("注册源与 SPEC §15.1 表行完全一致（37 = 37，名字也一致）", () => {
    expect(spec).toEqual(reg);
    expect(reg.length).toBeGreaterThan(20);
  });

  it("preload 覆盖除宿主扩展之外的每一个 channel", () => {
    const expected = reg.filter((channel) => !HOST_ONLY.has(channel));
    expect(pre).toEqual(expected);
  });

  it("宿主扩展必须显式登记在 HOST_ONLY 里——不能悄悄多出一个没人能调的 channel", () => {
    const extra = reg.filter((channel) => !pre.includes(channel));
    expect(extra.sort()).toEqual([...HOST_ONLY].sort());
  });
});
