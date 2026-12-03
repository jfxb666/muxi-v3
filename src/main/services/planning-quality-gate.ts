import type { QualityBaseline } from "./planning-quality-service";

/**
 * SPEC-05 质量闭环：`batches.quality_threshold`（low/medium/high）原本只被写入、从未被读取，
 * 等于一个死配置。这里把它翻译成可判定的门槛，让策划产出的方案真正被"够不够好"约束一次。
 *
 * 三条规则的取舍：
 * - hookEvidenceRate 恒为 1：这是**安全底线**不是区分度。策划阶段已经过滤掉无证据候选，
 *   因此它必须保持 1.0；一旦掉下来，说明有人手工塞了无证据片段，属于必须报警的情况。
 * - endingSuspenseRate：唯一真正随选片变化的正向指标（结尾是否落在悬念剧情线上）。
 * - maxAverageSimilarity：同批方案互相像不像，越低越好，防止一批片子彼此重复。
 */
export type QualityThreshold = "low" | "medium" | "high";

export const QUALITY_THRESHOLDS: QualityThreshold[] = ["low", "medium", "high"];

export interface QualityGateRule {
  minHookEvidenceRate: number;
  minEndingSuspenseRate: number;
  maxAverageSimilarity: number;
}

export const QUALITY_GATE_RULES: Record<QualityThreshold, QualityGateRule> = {
  // low：只要能播、开头有证据就放行，适合先跑通流程。
  low: { minHookEvidenceRate: 1, minEndingSuspenseRate: 0, maxAverageSimilarity: 0.9 },
  // medium：默认档，至少三分之一结尾要留悬念，同批平均相似度不超过 0.7。
  medium: { minHookEvidenceRate: 1, minEndingSuspenseRate: 0.3, maxAverageSimilarity: 0.7 },
  // high：精品档，多数结尾要留悬念，同批方案必须明显不同。
  high: { minHookEvidenceRate: 1, minEndingSuspenseRate: 0.7, maxAverageSimilarity: 0.5 },
};

/** 未知/空值一律按 medium 处理：宁可套默认档，也不要让脏数据把门槛关掉。 */
export function normalizeQualityThreshold(raw: string | null | undefined): QualityThreshold {
  const value = (raw ?? "").trim().toLowerCase();
  return (QUALITY_THRESHOLDS as string[]).includes(value) ? (value as QualityThreshold) : "medium";
}

/**
 * 证据强度（0~1）。二进制 hookEvidence 只能回答"有没有证据"，策划选片时还需要"证据有多硬"：
 * human_verified > verified > scene_supported > transcript_supported > visual_supported > manual。
 * 连续整集段（continuous）是原片本身，不算高光证据，给最低档。
 */
const EVIDENCE_STRENGTH: Record<string, number> = {
  human_verified: 1,
  verified: 0.95,
  scene_supported: 0.85,
  transcript_supported: 0.75,
  visual_supported: 0.7,
  manual: 0.65,
  continuous: 0.5,
  inferred: 0,
};

export function evidenceStrength(status: string | null | undefined): number {
  return EVIDENCE_STRENGTH[(status ?? "").trim()] ?? 0;
}

export type QualityGateMetric = "coverage" | "hookEvidence" | "endingSuspense" | "maxSimilarity";

export interface QualityGateFailure {
  metric: QualityGateMetric;
  actual: number;
  required: number;
  comparator: "min" | "max";
  /** 给用户看的一句话，直接拼进批次 estimated_reason。 */
  message: string;
}

/**
 * 门槛只能在"这批数据能表达该指标"时判定。
 *
 * 典型陷阱：一个还没标注过悬念剧情线的项目，`endingSuspense` 恒为 0，medium/high 档会永远判红，
 * 而用户无论怎么重新策划都修不掉这个红字。所以当项目没有已确认的悬念剧情线时，
 * 这条规则被**跳过**而不是判失败，并在结果里说明跳过了什么。
 */
export interface QualityGateCapabilities {
  suspenseTracking: boolean;
}

const DEFAULT_CAPABILITIES: QualityGateCapabilities = { suspenseTracking: true };

export interface QualityGateResult {
  threshold: QualityThreshold;
  passed: boolean;
  variantCount: number;
  rules: QualityGateRule;
  averages: QualityBaseline["averages"];
  failures: QualityGateFailure[];
  /** 因数据无法表达而跳过的指标，附一句原因。 */
  skipped: Array<{ metric: QualityGateMetric; reason: string }>;
}

const EPSILON = 1e-9;

/**
 * 判门槛。纯函数，不写库，可以在策划事务内、也可以在 IPC 里随时重算，
 * 因此"当时判过还是没过"永远可复现。
 */
export function evaluateQualityGate(
  baseline: Pick<QualityBaseline, "variantCount" | "averages">,
  threshold: string | null | undefined,
  capabilities: QualityGateCapabilities = DEFAULT_CAPABILITIES
): QualityGateResult {
  const level = normalizeQualityThreshold(threshold);
  const rules = QUALITY_GATE_RULES[level];
  const averages = baseline.averages;
  const failures: QualityGateFailure[] = [];
  const skipped: QualityGateResult["skipped"] = [];

  if (baseline.variantCount <= 0) {
    failures.push({
      metric: "coverage",
      actual: 0,
      required: 1,
      comparator: "min",
      message: "批次里没有可评估的方案，无法判定质量门槛",
    });
  }
  if (averages.hookEvidence + EPSILON < rules.minHookEvidenceRate) {
    failures.push({
      metric: "hookEvidence",
      actual: averages.hookEvidence,
      required: rules.minHookEvidenceRate,
      comparator: "min",
      message: `开场证据覆盖率 ${formatRate(averages.hookEvidence)} 低于要求的 ${formatRate(rules.minHookEvidenceRate)}（有片段缺可追溯证据）`,
    });
  }
  if (rules.minEndingSuspenseRate > 0) {
    if (!capabilities.suspenseTracking) {
      skipped.push({ metric: "endingSuspense", reason: "项目还没有已确认的悬念剧情线，这档要求无从判定" });
    } else if (averages.endingSuspense + EPSILON < rules.minEndingSuspenseRate) {
      failures.push({
        metric: "endingSuspense",
        actual: averages.endingSuspense,
        required: rules.minEndingSuspenseRate,
        comparator: "min",
        message: `留悬念的结尾占 ${formatRate(averages.endingSuspense)}，低于 ${level} 档要求的 ${formatRate(rules.minEndingSuspenseRate)}`,
      });
    }
  }
  if (averages.maxSimilarity - EPSILON > rules.maxAverageSimilarity) {
    failures.push({
      metric: "maxSimilarity",
      actual: averages.maxSimilarity,
      required: rules.maxAverageSimilarity,
      comparator: "max",
      message: `同批方案平均相似度 ${averages.maxSimilarity.toFixed(2)} 高于 ${level} 档上限 ${rules.maxAverageSimilarity.toFixed(2)}（片子彼此太像）`,
    });
  }

  return { threshold: level, passed: failures.length === 0, variantCount: baseline.variantCount, rules, averages, failures, skipped };
}

function formatRate(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** 一句话结论，写进批次 estimated_reason，用户不用打开报告就知道过没过。 */
export function describeQualityGate(result: QualityGateResult): string {
  const averages = result.averages;
  const snapshot = `证据覆盖 ${formatRate(averages.hookEvidence)} · 悬念结尾 ${formatRate(averages.endingSuspense)} · 同批相似度 ${averages.maxSimilarity.toFixed(2)}`;
  const skippedNote = result.skipped.length > 0
    ? `；未评估：${result.skipped.map((item) => SKIPPED_LABELS[item.metric]).join("、")}`
    : "";
  if (result.passed) return `质量门槛 ${result.threshold} 已达标（${snapshot}${skippedNote}）`;
  return `质量门槛 ${result.threshold} 未达标：${result.failures.map((failure) => failure.message).join("；")}（${snapshot}${skippedNote}）`;
}

const SKIPPED_LABELS: Record<QualityGateMetric, string> = {
  coverage: "方案覆盖",
  hookEvidence: "开场证据",
  endingSuspense: "结尾悬念",
  maxSimilarity: "同批相似度",
};

/** 未达标时的可执行建议：告诉用户下一步该动什么，而不是只报一个红字。 */
export function qualityGateNextStep(result: QualityGateResult): string | null {
  if (result.passed) return null;
  const metrics = new Set(result.failures.map((failure) => failure.metric));
  if (metrics.has("coverage")) return "先补齐并确认剧情线，再重新策划";
  if (metrics.has("hookEvidence")) return "把缺证据的片段替换为已核实的候选，或重新分析该集";
  if (metrics.has("endingSuspense")) return "补充悬念类剧情线的结尾候选，或把该批次门槛下调到 low";
  if (metrics.has("maxSimilarity")) return "补充更多不同素材，或提高去重阈值后重新策划";
  return null;
}
