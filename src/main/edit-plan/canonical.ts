import { createHash, randomInt } from "node:crypto";

/**
 * 规范化 JSON：SPEC-10 §8.3。
 *
 * 规则（少一条都会让同一份 CEP 在不同机器上算出不同哈希）：
 * 1. 对象键按 UTF-16 code unit 升序；
 * 2. 字符串先做 NFC 归一化，`JSON.stringify` 负责转义；
 * 3. 不允许 undefined / 函数 / symbol（调用方应先过 zod）；
 * 4. 数字只接受有限值；`-0` 归一为 `0`，避免 `-0 !== 0` 造成哈希漂移；
 * 5. 输出无空白。
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonicalJson: 非有限数字不能进入 CEP");
    const normalized = Object.is(value, -0) ? 0 : value;
    return JSON.stringify(normalized);
  }
  if (typeof value === "string") return JSON.stringify(value.normalize("NFC"));
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const parts = keys.map((key) => `${JSON.stringify(key.normalize("NFC"))}:${canonicalJson(record[key])}`);
    return `{${parts.join(",")}}`;
  }
  throw new Error(`canonicalJson: 不支持的类型 ${typeof value}`);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function sha256FileContent(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/** specSha256 = sha256(canonicalJson(spec))，不含 envelope。 */
export function specSha256Of(spec: unknown): string {
  return sha256Hex(canonicalJson(spec));
}

/** profileDigest(target) 逐 target 计算：改草稿名不应让 mp4 重渲。 */
export function profileDigestOf(spec: unknown, target: "mp4" | "jianying"): string {
  const delivery = (spec as { delivery?: Record<string, unknown> }).delivery;
  if (!delivery) throw new Error("CEP 缺少 delivery 段");
  return sha256Hex(canonicalJson(delivery[target]));
}

/** deliveryKey = sha256(specSha256|target|profileDigest)：同一语义的重复请求必然同键。 */
export function deliveryKeyOf(specSha256: string, target: "mp4" | "jianying", profileDigest: string): string {
  return sha256Hex(`${specSha256}|${target}|${profileDigest}`);
}

// Crockford base32 去掉了 i/l/o/u，避免人工抄写歧义。
const PLAN_ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const PLAN_ID_LENGTH = 26;

export function generatePlanId(): string {
  let suffix = "";
  for (let index = 0; index < PLAN_ID_LENGTH; index += 1) {
    suffix += PLAN_ID_ALPHABET[randomInt(0, PLAN_ID_ALPHABET.length)];
  }
  return `plan_${suffix}`;
}

export const PLAN_ID_PATTERN = /^plan_[0-9a-hjkmnp-tv-z]{26}$/;

/** 把草稿名模板里的 ${variantId} / ${planVersion} 代入实际值（供 QA 比对与端口使用）。 */
export function resolveDraftNameTemplate(
  template: string,
  values: { variantId: string | null; planVersion: number }
): string {
  return template
    .replaceAll("${variantId}", values.variantId ?? "batch")
    .replaceAll("${planVersion}", String(values.planVersion));
}
