import { getDatabase } from "../database/connection";

/**
 * 历史基准：让「这次 31 秒」变成「平时 8 秒，这次 3.9 倍」。
 *
 * 单看绝对阈值（比如 >10s 算慢）有两个问题：机器快的时候它从不报警，机器慢的时候
 * 它每条都报警。拿同一项目里最近若干次**成功**交付的中位数做参照，才回答得了
 * 「对这台机器、这个素材集，这次是不是异常」。
 *
 * 样本不足时明确返回 `samples < MIN_SAMPLES`：宁可说「还没有可比的历史」，
 * 也不要拿 1 次样本当中位数——那会让第一次交付的耗时永远等于「正常」。
 */

export const MIN_BASELINE_SAMPLES = 3;

export interface TimingBaseline {
  samples: number;
  medianPortMs: number | null;
  medianQaMs: number | null;
  /** 样本不足时 `samples` 会小于 MIN_BASELINE_SAMPLES，两个中位数都是 null。 */
  sufficient: boolean;
}

export interface BaselineComparison {
  ratio: number | null;
  verdict: "normal" | "slow" | "unknown";
}

const EMPTY: TimingBaseline = { samples: 0, medianPortMs: null, medianQaMs: null, sufficient: false };

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

/**
 * @param excludeJobId 当前这条任务本身不该参与基准（否则「这次很慢」会把基准拉高）
 */
export function timingBaseline(input: {
  projectId: string;
  target: string;
  sampleSize?: number;
  excludeJobId?: string;
}): TimingBaseline {
  const sampleSize = input.sampleSize ?? 10;
  const rows = getDatabase()
    .prepare(
      `SELECT e.payload_json AS payload
         FROM delivery_events e
         JOIN delivery_jobs j ON j.id = e.delivery_job_id
        WHERE j.project_id = ? AND j.target = ? AND j.status = 'succeeded'
          AND e.kind = 'succeeded'
          AND (? IS NULL OR j.id <> ?)
        ORDER BY e.rowid DESC
        LIMIT ?`
    )
    .all(input.projectId, input.target, input.excludeJobId ?? null, input.excludeJobId ?? null, sampleSize) as unknown as Array<{
    payload: string | null;
  }>;

  const portMs: number[] = [];
  const qaMs: number[] = [];
  for (const row of rows) {
    let payload: { timings?: { portMs?: unknown; qaMs?: unknown } };
    try {
      payload = JSON.parse(row.payload ?? "null") as typeof payload;
    } catch {
      continue;
    }
    const timings = payload?.timings;
    if (typeof timings?.portMs === "number" && Number.isFinite(timings.portMs)) portMs.push(timings.portMs);
    if (typeof timings?.qaMs === "number" && Number.isFinite(timings.qaMs)) qaMs.push(timings.qaMs);
  }

  const samples = portMs.length;
  if (samples < MIN_BASELINE_SAMPLES) {
    return { ...EMPTY, samples };
  }
  return { samples, medianPortMs: median(portMs), medianQaMs: median(qaMs), sufficient: true };
}

/** 超过中位数 1.5 倍算慢；倍数只在有基准时给。 */
export const SLOW_RATIO = 1.5;

export function compareToBaseline(valueMs: number | null | undefined, baseline: TimingBaseline | null): BaselineComparison {
  // 负数不是「很快」，是没有可用的测量；给 normal 会让坏数据看起来正常。
  if (valueMs === null || valueMs === undefined || !Number.isFinite(valueMs) || valueMs < 0) {
    return { ratio: null, verdict: "unknown" };
  }
  if (!baseline || !baseline.sufficient || baseline.medianPortMs === null || baseline.medianPortMs <= 0) {
    return { ratio: null, verdict: "unknown" };
  }
  const ratio = Math.round((valueMs / baseline.medianPortMs) * 100) / 100;
  return { ratio, verdict: ratio >= SLOW_RATIO ? "slow" : "normal" };
}
