import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 半自动漂移扫描：SPEC 里每个反引号标识符，都必须在 `src/` 或 `tests/` 里真实存在。
 *
 * 上一轮的对照表是手写的 16 条，容易漏。这一条不走人工挑：把 SPEC 里所有看起来像函数名的
 * 片段抽出来（动词前缀 + camelCase，长度 ≥ 6），再去代码里找。第一跑就抓到 5 处
 * `deliveryJobId`——文档写的入参名与实现的 `jobId` 不一致，照文档写代码会直接 `invalid_input`。
 *
 * 只有两类例外进白名单，且必须在注释里说明为什么：
 * 1. 文档在叙述「某个东西被删除/写错过」时必然提到不存在的名字；
 * 2. 那是历史记录，不是现状描述。
 */

const ROOT = join(__dirname, "..");
const VERB_PREFIX =
  /^(?:get|set|build|compute|run|create|validate|list|audit|prepare|derive|write|read|parse|resolve|classify|diff|format|sha|retry|cancel|start|finish|claim|settle|record|append|find|load|save|update|delete|export|import|profile|delivery|estimate|probe|verify|frame|signature|compare|worst|normalise|normalize|sample|render|draft|evidence|queue|onboard|plan|preflight|tolerance|frames|evenDimension|relativeMediaPath|segmentsOf|listVariantAssets|buildCep)[A-Za-z0-9]*$/;

/** 只在「讲述它已被删除/当时写错」的句子里出现，不是现状声明。 */
const HISTORICAL_MENTIONS = new Set([
  "retryableCount", // §25.47 说明它随面板瘦身被删掉，保留名字是为了讲清删了什么
  "startWith", // §25.48 记录我第一次用错的匹配方式
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function specIdentifiers(spec: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of spec.matchAll(/`([^`\n]{3,80})`/g)) {
    const raw = (match[1] ?? "").trim().replace(/\(\)$/, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) continue;
    if (raw.length < 6) continue;
    if (!VERB_PREFIX.test(raw)) continue;
    tokens.add(raw);
  }
  return tokens;
}

describe("SPEC 里提到的标识符都真的存在于代码", () => {
  it("没有「文档提了、代码里找不到」的名字", () => {
    const spec = readFileSync(join(ROOT, "docs", "Spec", "SPEC-10-edit-plan-and-dual-delivery.md"), "utf8");
    const haystack = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "tests"))]
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    const tokens = specIdentifiers(spec);
    // 扫描本身要有效：这份 SPEC 至少提到上百个标识符，否则正则失效会「零命中通过」。
    expect(tokens.size).toBeGreaterThan(60);

    const missing = [...tokens]
      .filter((token) => !HISTORICAL_MENTIONS.has(token))
      .filter((token) => !haystack.includes(token))
      .sort();

    expect(missing, "SPEC 提到但这些名字在 src/ 与 tests/ 里都找不到：" + missing.join(", ")).toEqual([]);
  });
});
