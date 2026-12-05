import { getDatabase } from "../database/connection";
import { footprintModel, type FootprintModel, type FootprintPlan } from "../../shared/plan-footprint";
import { mergedTimelines, type TimelineBench, type TimelinePlan } from "../../shared/draft-timelines";
import { planBench } from "../../shared/policy-bench";

/**
 * 批次内「可交付方案」的磁盘足迹（SPEC §26.11）。
 *
 * 口径与 `delivery-batch-select.ts` 的 `batchDeliverablePlans` 一致：只算 `validated|locked`，
 * 同一方案只取 `planVersion` 最大的一版——因为那才是「批量交付」真的会建草稿的集合。
 * 字节只认 `assets.file_size_bytes`；缺大小的素材不计入字节，但在 `missingSizeAssets` 里报数，
 * 免得把一个偏小的数字当成全貌。片尾/模板是独立轨，素材不在 `sources` 里，但**一样进草稿目录**，
 * 所以它们的体量也必须算进来（§26.99）。
 */
export interface DraftFootprint {
  batchId: string;
  model: FootprintModel;
  plans: Array<{ planId: string; planVersion: number; variantId: string | null }>;
  /** 没有登记文件大小的素材条数（字节总计因此偏低）。 */
  missingSizeAssets: number;
  /** 有方案但一条素材都解析不出来时为 true：此时任何字节结论都不可信。 */
  empty: boolean;
  /** 合并成一条草稿后要面对几条时间线、合计多长（§26.85）。 */
  timelines: TimelineBench;
}

interface PlanRow {
  id: string;
  variant_id: string | null;
  plan_version: number;
  spec_json: string;
}

interface AssetRow {
  content_hash: string | null;
  file_size_bytes: number | null;
}

export function batchDraftFootprint(batchId: string): DraftFootprint {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, variant_id, plan_version, spec_json
         FROM edit_plans
        WHERE batch_id = ?
          AND status IN ('validated', 'locked')
        ORDER BY plan_version DESC, id ASC`
    )
    .all(batchId) as unknown as PlanRow[];

  const newestPerVariant = new Map<string, PlanRow>();
  for (const row of rows) {
    const key = row.variant_id ?? row.id;
    if (!newestPerVariant.has(key)) newestPerVariant.set(key, row);
  }

  const plans: FootprintPlan[] = [];
  const kept: DraftFootprint["plans"] = [];
  const union = new Map<string, number>();
  const timelinePlans: TimelinePlan[] = [];
  let missingSizeAssets = 0;

  for (const row of newestPerVariant.values()) {
    const assetIds = readAssetIds(row.spec_json);
    const seen = new Set<string>();
    let bytes = 0;
    let files = 0;
    for (const assetId of assetIds) {
      if (seen.has(assetId)) continue;
      seen.add(assetId);
      const asset = db
        .prepare("SELECT content_hash, file_size_bytes FROM assets WHERE id = ?")
        .get(assetId) as unknown as AssetRow | undefined;
      if (!asset) continue;
      const size = asset.file_size_bytes;
      if (size === null || size === undefined) {
        missingSizeAssets += 1;
        continue;
      }
      bytes += Math.max(0, size);
      files += 1;
      const key = asset.content_hash ?? assetId;
      union.set(key, Math.max(union.get(key) ?? 0, Math.max(0, size)));
    }
    plans.push({ planId: row.id, planVersion: row.plan_version, mediaBytes: bytes, mediaFiles: files });
    const bench = planBenchOf(row.spec_json);
    if (bench !== null) timelinePlans.push({ planId: row.id, planVersion: row.plan_version, programMs: bench });
    kept.push({ planId: row.id, planVersion: row.plan_version, variantId: row.variant_id });
  }

  const unionMediaBytes = [...union.values()].reduce((sum, value) => sum + value, 0);
  return {
    batchId,
    model: footprintModel({ plans, unionMediaBytes, unionMediaFiles: union.size }),
    plans: kept,
    missingSizeAssets,
    empty: plans.length > 0 && union.size === 0,
    timelines: mergedTimelines(timelinePlans),
  };
}

/** 成片时长（主轨 + 片尾）；spec 读不出来返回 null，宁可少算一条时间线也不瞎算。 */
function planBenchOf(specJson: string): number | null {
  try {
    const spec = JSON.parse(specJson) as Parameters<typeof planBench>[0];
    const bench = planBench(spec);
    const total = bench.mainMs + bench.outroMs;
    return total > 0 ? total : null;
  } catch {
    return null;
  }
}

interface SpecWithOverlays {
  sources?: Array<{ assetId?: unknown }>;
  outro?: { assetId?: unknown } | null;
  template?: { assetId?: unknown } | null;
}

function readAssetIds(specJson: string): string[] {
  try {
    const parsed = JSON.parse(specJson) as SpecWithOverlays;
    const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
    const overlays = [parsed.outro, parsed.template];
    const ids = [
      ...sources.map((source) => source.assetId),
      ...overlays.map((overlay) => overlay?.assetId),
    ].filter((id): id is string => typeof id === "string" && id.length > 0);
    return [...new Set(ids)];
  } catch {
    // 读不出来的 spec 视为没有素材：宁可少算，不要瞎算。
    return [];
  }
}
