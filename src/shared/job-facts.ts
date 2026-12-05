/**
 * 任务 `facts` 的统一读取口（§26.79）。
 *
 * `facts` 是服务端按目标写的自由对象（mp4 写路径与体量、jianying 写草稿路径与清单），
 * 界面里原先到处写 `(job.facts as { outputPath?: unknown }).outputPath`——同一份形状被
 * 描述五遍，任何一处改字段名都不会被类型检查发现。集中到这里：只有这里认识字段名。
 */

interface FactsCarrier {
  facts?: unknown;
}

function factsObject(input: FactsCarrier | null | undefined): Record<string, unknown> | null {
  const facts = input?.facts;
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) return null;
  return facts as Record<string, unknown>;
}

/** 成片绝对路径；没有或不是字符串时 `null`（按钮不该靠猜出现）。 */
export function mp4OutputPath(input: FactsCarrier | null | undefined): string | null {
  const value = factsObject(input)?.outputPath;
  return typeof value === "string" && value !== "" ? value : null;
}

/** 剪映草稿目录；同样只认非空字符串。 */
export function draftDirPath(input: FactsCarrier | null | undefined): string | null {
  const value = factsObject(input)?.draftPath;
  return typeof value === "string" && value !== "" ? value : null;
}

/** 失败细节（含 `segmentIndex`、`draftPath`、轨结构）；不是对象时 `null`。 */
export function errorDetailsOf(input: FactsCarrier | null | undefined): Record<string, unknown> | null {
  const value = factsObject(input)?.errorDetails;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** 草稿清单原文（`draft-manifest-view` 自己再解析）。 */
export function manifestOf(input: FactsCarrier | null | undefined): unknown {
  return factsObject(input)?.manifest ?? null;
}
