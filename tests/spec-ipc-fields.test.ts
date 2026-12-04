import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * SPEC §15.1 的入参字段表必须与 `register-delivery-ipc.ts` 的 zod schema 一致。
 *
 * 上一轮的标识符扫描只保证「名字在代码里存在」，管不了「字段名对不对」——
 * `deliveryJobId` 那次就是漏在这里。这份合同是用户照着写客户端时唯一能看的东西，
 * 所以字段级也要有守卫：
 *
 * - 每个注册的 channel 都要有表行；
 * - 表行的字段集合（去掉 `?`）必须等于 schema 的顶层键；
 * - 可选性也要一致（表里带 `?` ⇔ schema 里 `.optional()`）。
 */

const ROOT = join(__dirname, "..");
const IPC = readFileSync(join(ROOT, "src", "main", "ipc", "register-delivery-ipc.ts"), "utf8");
const SPEC = readFileSync(join(ROOT, "docs", "Spec", "SPEC-10-edit-plan-and-dual-delivery.md"), "utf8");

function channelSchemas(): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of IPC.matchAll(/handle\("(muxi:[^"]+)"[\s\S]{0,600}?parseInput\(\s*(\w+)/g)) {
    if (!map.has(match[1]!)) map.set(match[1]!, match[2]!);
  }
  return map;
}

function schemaFields(varName: string): Array<{ key: string; optional: boolean }> {
  const start = IPC.indexOf("const " + varName + " = z.");
  if (start < 0) throw new Error("找不到 schema 定义：" + varName);
  const braceStart = IPC.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let index = braceStart; index < IPC.length; index += 1) {
    if (IPC[index] === "{") depth += 1;
    else if (IPC[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end < 0) throw new Error("schema 未闭合：" + varName);

  const body = IPC.slice(braceStart + 1, end);
  const chunks: Array<{ key: string; text: string }> = [];
  let depth2 = 0;
  let current: { key: string; text: string } | null = null;
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (depth2 === 0 && trimmed.length > 0 && !trimmed.startsWith("//")) {
      // `key: value` 与 `{ key }` 两种写法都要认
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?=[:,\s]|$)/);
      if (match) {
        current = { key: match[1]!, text: trimmed };
        chunks.push(current);
      } else if (current) {
        current.text += " " + trimmed;
      }
    } else if (current) {
      current.text += " " + trimmed;
    }
    depth2 += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
  }
  return chunks.map((chunk) => ({ key: chunk.key, optional: chunk.text.includes(".optional()") }));
}

function specRows(): Map<string, Array<{ key: string; optional: boolean }>> {
  const rows = new Map<string, Array<{ key: string; optional: boolean }>>();
  for (const match of SPEC.matchAll(/^\| `(muxi:[^`]+)` \| `\{([^}]*)\}` \|/gm)) {
    const fields = (match[2] ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => ({ key: item.replace(/\?$/, ""), optional: item.endsWith("?") }));
    rows.set(match[1]!, fields);
  }
  return rows;
}

describe("SPEC §15.1 入参字段 = 实现的 zod schema", () => {
  const schemas = channelSchemas();
  const rows = specRows();

  it("扫描本身有效：至少 20 个 channel、每个能解析出字段", () => {
    expect(schemas.size).toBeGreaterThan(20);
    for (const [channel, varName] of schemas) {
      if (channel === "muxi:delivery:executeNext") continue;
      expect(schemaFields(varName).length, channel).toBeGreaterThan(0);
    }
  });

  it("每个注册的 channel 都有表行（少一行就等于文档没有这个入口）", () => {
    const missing = [...schemas.keys()].filter((channel) => channel !== "muxi:delivery:executeNext" && !rows.has(channel));
    expect(missing).toEqual([]);
  });

  it("字段名与可选性逐项一致", () => {
    const mismatches: string[] = [];
    for (const [channel, varName] of schemas) {
      if (channel === "muxi:delivery:executeNext") continue;
      const code = schemaFields(varName);
      const doc = rows.get(channel) ?? [];
      const codeKeys = code.map((field) => field.key + (field.optional ? "?" : "")).sort();
      const docKeys = doc.map((field) => field.key + (field.optional ? "?" : "")).sort();
      if (codeKeys.join(",") !== docKeys.join(",")) {
        mismatches.push(`${channel}：表 [${docKeys.join(", ")}] / 代码 [${codeKeys.join(", ")}]`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});
