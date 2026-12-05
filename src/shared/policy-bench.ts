/**
 * 待定口径的实测（§26.82）。
 *
 * SPEC §26.2 里有两条口径一直在等产品拍板：批次预算算不算片尾、视频模板要不要循环。
 * 争的是形容词，决定的却是数字——所以先用现有计划把数字算出来：
 * 片尾占主轨多少、模板比主轨短多少（铺满就会差出这么多）。
 */

interface SegmentLike {
  srcInMs?: unknown;
  srcOutMs?: unknown;
}

interface OverlayLike {
  durationMs?: unknown;
}

export interface BenchSpec {
  segments?: SegmentLike[];
  outro?: OverlayLike | null;
  template?: OverlayLike | null;
}

export interface PlanBench {
  mainMs: number;
  outroMs: number;
  /** 片尾占主轨的比例（0–1）；无片尾为 0。 */
  outroRatio: number;
  /** 模板比主轨短的毫秒数；模板不短于主轨或没有模板为 0。 */
  templateGapMs: number;
}

export interface PolicyBench {
  plans: number;
  withOutro: number;
  /** 带片尾方案的片尾合计（毫秒）。 */
  outroMs: number;
  /** 带片尾方案的主轨合计（毫秒），用来算占比。 */
  outroOnMainMs: number;
  /** 模板短于主轨的方案数。 */
  templateShort: number;
  /** 这些方案模板缺口合计（毫秒）。 */
  templateGapMs: number;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function segmentsMs(spec: BenchSpec): number {
  const segments = Array.isArray(spec.segments) ? spec.segments : [];
  return segments.reduce((sum, segment) => sum + Math.max(0, num(segment.srcOutMs) - num(segment.srcInMs)), 0);
}

export function planBench(spec: BenchSpec): PlanBench {
  const mainMs = segmentsMs(spec);
  const outroMs = num(spec.outro?.durationMs);
  const templateMs = num(spec.template?.durationMs);
  // 模板「铺满整条时间线」：比主轨短多少，就是循环/截断要补多少。
  const templateGapMs = templateMs > 0 && mainMs > templateMs ? mainMs - templateMs : 0;
  return {
    mainMs,
    outroMs,
    outroRatio: mainMs > 0 && outroMs > 0 ? outroMs / mainMs : 0,
    templateGapMs,
  };
}

export function policyBench(specs: BenchSpec[]): PolicyBench {
  let withOutro = 0;
  let outroMs = 0;
  let outroOnMainMs = 0;
  let templateShort = 0;
  let templateGapMs = 0;
  for (const spec of specs) {
    const bench = planBench(spec);
    if (bench.mainMs <= 0) continue;
    if (bench.outroMs > 0) {
      withOutro += 1;
      outroMs += bench.outroMs;
      outroOnMainMs += bench.mainMs;
    }
    if (bench.templateGapMs > 0) {
      templateShort += 1;
      templateGapMs += bench.templateGapMs;
    }
  }
  return { plans: specs.length, withOutro, outroMs, outroOnMainMs, templateShort, templateGapMs };
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} 秒`;
}

/** 一句话把两条口径的实测说清；没有可依数据返回 null。 */
export function policyBenchText(bench: PolicyBench): string | null {
  if (bench.plans === 0) return null;
  const parts: string[] = [];
  if (bench.withOutro > 0 && bench.outroOnMainMs > 0) {
    const percent = Math.round((bench.outroMs / bench.outroOnMainMs) * 100);
    parts.push(`带片尾 ${bench.withOutro}/${bench.plans} 条，片尾合计 ${seconds(bench.outroMs)}（主轨的 ${percent}%）`);
  }
  if (bench.templateShort > 0) {
    parts.push(`模板短于主轨 ${bench.templateShort} 条，缺口合计 ${seconds(bench.templateGapMs)}——循环与否就差这么多`);
  }
  if (parts.length === 0) return "口径实测：现有计划都没有片尾与模板，两条待定口径暂时不影响结果";
  return `口径实测：${parts.join("；")}`;
}
