import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 三处描述同一件事时的守卫：主进程注册的 channel、preload 暴露的方法、渲染层的类型声明。
 *
 * 少一处、多一处、拼错一个字母，编译期都不会报——只会变成运行时
 * 「No handler registered for 'muxi:…'」，而这类报错出现在用户点了按钮之后。
 * 所以这里直接比对三份文本的**名字集合**。
 */

const ROOT = join(__dirname, "..");
const PRELOAD = readFileSync(join(ROOT, "src", "preload", "index.ts"), "utf8");
const MAIN_IPC = readFileSync(join(ROOT, "src", "main", "ipc", "register-delivery-ipc.ts"), "utf8");
const GLOBAL_TYPES = readFileSync(join(ROOT, "src", "renderer", "src", "types", "global.d.ts"), "utf8");

const CHANNEL_PATTERN = /muxi:(?:editPlans|delivery):[a-zA-Z]+/g;

function preloadChannels(): Set<string> {
  const channels = new Set<string>();
  for (const match of PRELOAD.matchAll(/invokeDelivery\("([^"]+)"/g)) channels.add(match[1]!);
  return channels;
}

function mainChannels(): Set<string> {
  const channels = new Set<string>();
  for (const match of MAIN_IPC.matchAll(/handle\("([^"]+)"/g)) channels.add(match[1]!);
  return channels;
}

/** 用花括号配平截取 `namespace: { … }` 的块文本，避免正则被嵌套对象带偏。 */
function blockOf(text: string, namespace: string): string {
  const start = text.indexOf(namespace + ": {");
  if (start < 0) return "";
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return text.slice(start);
}

/** 方法名形如 `name: (input: …) =>`：缩进在 preload 是 4、global.d.ts 是 8，故不写死缩进。 */
function methodNames(block: string): Set<string> {
  const methods = new Set<string>();
  for (const match of block.matchAll(/^\s{4,8}(\w+):\s*\(/gm)) methods.add(match[1]!);
  return methods;
}

function declaredMethods(namespace: string): Set<string> {
  return methodNames(blockOf(GLOBAL_TYPES, namespace));
}

function preloadMethods(namespace: string): Set<string> {
  return methodNames(blockOf(PRELOAD, namespace));
}

describe("channel 的三处一致性", () => {
  it("主进程为 editPlans/delivery 注册的 channel 都在 preload 里暴露（宿主内部的 executeNext 除外）", () => {
    const main = mainChannels();
    const preload = preloadChannels();
    expect(main.size).toBeGreaterThan(20);
    const hostOnly = new Set(["muxi:delivery:executeNext"]);
    const missing = [...main].filter((channel) => !hostOnly.has(channel) && !preload.has(channel));
    expect(missing).toEqual([]);
  });

  it("preload 暴露的每个 channel 都真的在主进程注册过——否则点了按钮只会得到 No handler", () => {
    const main = mainChannels();
    const orphaned = [...preloadChannels()].filter((channel) => !main.has(channel));
    expect(orphaned).toEqual([]);
  });

  it("两个命名空间的方法名在 preload 与 global.d.ts 里完全一致", () => {
    for (const namespace of ["editPlans", "delivery"]) {
      const declared = [...declaredMethods(namespace)].sort();
      const exposed = [...preloadMethods(namespace)].sort();
      expect(declared.length).toBeGreaterThan(5);
      expect(exposed).toEqual(declared);
    }
  });

  it("channel 命名符合 muxi:<namespace>:<action> 的形式", () => {
    for (const channel of preloadChannels()) {
      expect(channel).toMatch(/^muxi:(editPlans|delivery):[a-z][a-zA-Z]*$/);
      expect(channel.match(CHANNEL_PATTERN)).not.toBeNull();
    }
  });
});
