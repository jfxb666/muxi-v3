/**
 * 「一方案一草稿」到底贵在哪（SPEC §26.5 / §26.11 的量化）。
 *
 * 现状：每条方案的剪映交付独立建一个草稿目录，并把用到的素材复制进去一份。
 * 旧版是「一条草稿、N 条时间线」。这里不算哪个更好，只算清三件事，让取舍有数字可依：
 *
 * 1. 草稿目录数：现状 = 方案数；合并 = 1；
 * 2. 素材副本字节：现状 = Σ 每条方案自己的素材（方案内按 sha 去重）；合并 = 全批次并集；
 * 3. 省下的字节与比例 —— 只有方案间共享素材时才有节省，这是实测，不是假设。
 *
 * 不猜：素材字节只认 `assets.file_size_bytes`，缺席的不估；调用方负责把缺席条数报出来。
 */
export interface FootprintPlan {
  planId: string;
  planVersion: number;
  mediaBytes: number;
  mediaFiles: number;
}

export interface FootprintInput {
  plans: FootprintPlan[];
  unionMediaBytes: number;
  unionMediaFiles: number;
}

export interface FootprintModel {
  plans: number;
  currentDrafts: number;
  mergedDrafts: number;
  currentMediaBytes: number;
  mergedMediaBytes: number;
  savedBytes: number;
  savedRatio: number;
  sharingRatio: number;
}

export function footprintModel(input: FootprintInput): FootprintModel {
  const plans = input.plans.length;
  const currentMediaBytes = input.plans.reduce((sum, plan) => sum + Math.max(0, plan.mediaBytes), 0);
  const mergedMediaBytes = Math.max(0, input.unionMediaBytes);
  const savedBytes = Math.max(0, currentMediaBytes - mergedMediaBytes);
  const savedRatio = currentMediaBytes > 0 ? savedBytes / currentMediaBytes : 0;
  const sharingRatio =
    plans > 1 && currentMediaBytes > 0 ? Math.max(0, Math.min(1, 1 - mergedMediaBytes / currentMediaBytes)) : 0;
  return {
    plans,
    currentDrafts: plans,
    mergedDrafts: plans > 0 ? 1 : 0,
    currentMediaBytes,
    mergedMediaBytes,
    savedBytes,
    savedRatio,
    sharingRatio,
  };
}

/** 一句话结论：只陈述数字与前提，不替产品侧做选择。 */
export function footprintLine(model: FootprintModel, formatBytes: (bytes: number) => string): string {
  if (model.plans === 0) return "本批次还没有可交付的方案";
  if (model.plans === 1) {
    return `本批次 1 条方案：合并与否都是 1 个草稿、${formatBytes(model.currentMediaBytes)} 素材副本，没有差别`;
  }
  const head = `本批次 ${model.plans} 条方案：现在是 ${model.currentDrafts} 个草稿、素材副本共 ${formatBytes(model.currentMediaBytes)}`;
  if (model.savedBytes === 0) return `${head}；方案之间没有共享素材，合并成 1 个草稿省不到空间`;
  const percent = Math.round(model.savedRatio * 100);
  return `${head}；合并成 1 个草稿可省 ${formatBytes(model.savedBytes)}（${percent}%），${model.plans} 条方案在重复同一批素材`;
}
