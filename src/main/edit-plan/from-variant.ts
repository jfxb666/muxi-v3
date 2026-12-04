import path from "node:path";
import { getDatabase } from "../database/connection";
import { DeliveryError } from "./errors";
import { captionsForPlan, type TranscriptLine } from "./captions";
import { listEvidenceForAsset } from "../services/evidence-service";
import type { CepSegment, CepSource, CepSpec } from "./schemas";

/**
 * SPEC-10 §16 的缺口补齐：从既有「整组策划」结果（variants / variant_segments /
 * assets）推导一份 CEP。
 *
 * 为什么需要它：v30 之后 CEP 是这个产品唯一的编辑真相，但此前**没有任何代码会
 * 产出 CEP**——导出页面的双交付面板只能列出空列表。没有这个 builder，用户永远
 * 走不到"点开始交付"那一步。
 *
 * 数据来源必须是数据库里已登记的事实（content_hash / 探测宽高 / 真实时长），
 * 缺一项就报 `spec_invalid` 让人回去补探测，而不是拿默认值编一份看起来正常的 CEP。
 */

const SUPPORTED_FPS: Array<{ value: number; num: number; den: number }> = [
  { value: 24, num: 24, den: 1 },
  { value: 23.976, num: 24000, den: 1001 },
  { value: 25, num: 25, den: 1 },
  { value: 29.97, num: 30000, den: 1001 },
  { value: 30, num: 30, den: 1 },
  { value: 50, num: 50, den: 1 },
  { value: 59.94, num: 60000, den: 1001 },
  { value: 60, num: 60, den: 1 },
];

const DEFAULT_FPS = { fpsNum: 30, fpsDen: 1 } as const;

interface SourceRow {
  id: string;
  project_id: string;
  source_path: string;
  content_hash: string | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  has_audio: number | null;
  availability_status: string;
}

interface SegmentRow {
  order_index: number;
  candidate_id: string | null;
  asset_id: string | null;
  role: string | null;
  start_ms: number;
  end_ms: number;
  source_path: string | null;
  content_hash: string | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  has_audio: number | null;
  availability_status: string | null;
}

export interface CepFromVariantResult {
  projectId: string;
  batchId: string;
  variantId: string;
  spec: CepSpec;
  /** 不阻断创建、但用户该知道的事实（例如素材缺少音频、用了兜底画布）。 */
  warnings: string[];
}

function rationalFps(fps: number | null, warnings: string[]): { fpsNum: number; fpsDen: number } {
  if (!fps || !Number.isFinite(fps) || fps <= 0) {
    warnings.push("素材未记录帧率，画布按 30fps 处理");
    return { ...DEFAULT_FPS };
  }
  const matched = SUPPORTED_FPS.find((item) => Math.abs(item.value - fps) < 0.01);
  if (matched) return { fpsNum: matched.num, fpsDen: matched.den };
  warnings.push(`素材帧率 ${fps} 不在白名单（24/25/29.97/30/50/59.94/60），画布按 30fps 处理`);
  return { ...DEFAULT_FPS };
}

function evenDimension(value: number): number {
  const rounded = Math.round(value);
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

function relativeMediaPath(rootPath: string, sourcePath: string, assetId: string): string {
  const relative = path.relative(rootPath, sourcePath);
  const normalized = relative.split(path.sep).join("/");
  if (!relative || normalized.startsWith("..") || path.isAbsolute(relative) || /^[A-Za-z]:/.test(normalized)) {
    // CEP 不允许绝对路径（I11）：素材在项目根之外就没法用相对路径寻址。
    throw new DeliveryError("spec_invalid", `素材不在项目目录内，无法写入 CEP：${sourcePath}`, { assetId });
  }
  return normalized;
}

function mapRole(role: string | null, index: number, total: number): CepSegment["role"] {
  if (role === "hook" || role === "ending" || role === "outro" || role === "body") return role;
  if (index === 0) return "hook";
  if (index === total - 1) return "ending";
  return "body";
}

/**
 * 从 variant 推导 CEP。只读：不写库、不改任何状态。
 */
export function buildCepSpecFromVariant(variantId: string): CepFromVariantResult {
  const db = getDatabase();
  const variant = db
    .prepare(
      `SELECT v.id, v.title, v.batch_id, b.project_id, b.duration_min_sec, b.duration_max_sec, p.root_path
         FROM variants v
         JOIN batches b ON b.id = v.batch_id
         JOIN projects p ON p.id = b.project_id
        WHERE v.id = ?`
    )
    .get(variantId) as
    | {
        id: string;
        title: string | null;
        batch_id: string;
        project_id: string;
        duration_min_sec: number;
        duration_max_sec: number;
        root_path: string;
      }
    | undefined;

  if (!variant) {
    throw new DeliveryError("invalid_input", `方案不存在：${variantId}`, { variantId });
  }

  const rows = db
    .prepare(
      `SELECT vs.order_index, vs.candidate_id, vs.asset_id, vs.role, vs.start_ms, vs.end_ms,
              a.source_path, a.content_hash, a.duration_ms, a.width, a.height, a.fps, a.has_audio,
              a.availability_status
         FROM variant_segments vs
         LEFT JOIN assets a ON a.id = vs.asset_id
        WHERE vs.variant_id = ?
        ORDER BY vs.order_index ASC`
    )
    .all(variantId) as unknown as SegmentRow[];

  if (rows.length === 0) {
    throw new DeliveryError("invalid_input", "该方案还没有任何片段，无法生成 CEP", { variantId });
  }

  const warnings: string[] = [];
  const sources = new Map<string, CepSource>();
  const segments: CepSegment[] = [];

  rows.forEach((row, index) => {
    if (!row.asset_id) {
      throw new DeliveryError("source_missing", `第 ${index + 1} 段没有关联素材`, {
        variantId,
        orderIndex: row.order_index,
      });
    }
    if (!row.source_path || row.availability_status !== "available") {
      throw new DeliveryError("source_missing", `第 ${index + 1} 段的素材当前不可用`, {
        assetId: row.asset_id,
        availabilityStatus: row.availability_status,
      });
    }
    if (!row.content_hash || !/^[0-9a-f]{64}$/i.test(row.content_hash)) {
      // 没有真指纹就没法做一致性 QA，宁可拒绝也不写一份"看起来正常"的 CEP。
      throw new DeliveryError("source_hash_mismatch", `素材缺少 SHA-256 指纹，请重新探测：${row.source_path}`, {
        assetId: row.asset_id,
      });
    }
    if (row.duration_ms === null || row.width === null || row.height === null) {
      throw new DeliveryError("source_missing", `素材缺少探测信息（时长/宽高）：${row.source_path}`, {
        assetId: row.asset_id,
      });
    }

    const fps = rationalFps(row.fps, warnings);
    if (!sources.has(row.asset_id)) {
      sources.set(row.asset_id, {
        assetId: row.asset_id,
        assetSha256: row.content_hash.toLowerCase(),
        relPath: relativeMediaPath(variant.root_path, row.source_path, row.asset_id),
        durationMs: row.duration_ms,
        width: row.width,
        height: row.height,
        fpsNum: fps.fpsNum,
        fpsDen: fps.fpsDen,
        hasAudio: row.has_audio === 1,
      });
    }

    const previous = segments[segments.length - 1];
    const continuous =
      previous !== undefined && previous.assetId === row.asset_id && previous.srcOutMs === row.start_ms;

    segments.push({
      index: segments.length,
      role: mapRole(row.role, index, rows.length),
      assetId: row.asset_id,
      srcInMs: row.start_ms,
      srcOutMs: row.end_ms,
      continuity: continuous ? "continuous" : "hard_cut",
      audioMode: row.has_audio === 1 ? "source" : "mute",
      speed: 1,
    });
  });

  // 字幕（§25.123）：转写证据是素材绝对时间，CEP 要时间线相对时间。
  const transcriptsByAsset: Record<string, TranscriptLine[]> = {};
  for (const assetId of new Set(segments.map((segment) => segment.assetId))) {
    const rows = listEvidenceForAsset(assetId, "transcript");
    if (rows.length === 0) continue;
    transcriptsByAsset[assetId] = rows.map((row) => ({ startMs: row.start_ms, endMs: row.end_ms, text: row.text }));
  }
  const captions = captionsForPlan({ segments, transcriptsByAsset });
  const audibleSegments = segments.filter((segment) => segment.audioMode === "source").length;
  if (captions.length === 0 && audibleSegments > 0) {
    warnings.push("素材有音轨但没有可用的转写片段：字幕先留空（可在工作流里先跑对白转写）");
  }

  const first = [...sources.values()][0]!;
  const canvasWidth = evenDimension(Math.min(1080, first.width)) || 1080;
  const canvasHeight = evenDimension(Math.min(1920, first.height)) || 1920;
  if (canvasWidth !== first.width || canvasHeight !== first.height) {
    warnings.push(
      `画布按 ${canvasWidth}x${canvasHeight} 输出，素材原始为 ${first.width}x${first.height}（会缩放/补边）`
    );
  }
  const canvasFps = { fpsNum: first.fpsNum, fpsDen: first.fpsDen };

  const spec: CepSpec = {
    sources: [...sources.values()],
    segments,
    style: {
      canvas: { width: canvasWidth, height: canvasHeight, ...canvasFps },
      fill: "fit",
      tracks: { main: 0, outro: 1, template: 2 },
    },
    audio: { mode: "source", sampleRate: 48000, channels: 2, gapToleranceMs: 0 },
    captions: { mode: captions.length > 0 ? "oversight_only" : "none", source: captions.length > 0 ? "ocr" : "manual", segments: captions },
    outro: null,
    template: null,
    delivery: {
      profileVersion: 1,
      mp4: {
        container: "mp4",
        videoCodec: "h264",
        crf: 20,
        preset: "medium",
        pixFmt: "yuv420p",
        audioCodec: "aac",
        audioBitrateKbps: 128,
        movflags: "+faststart",
      },
      jianying: {
        draftNameTemplate: "muxi_${variantId}_v${planVersion}",
        displayName: (variant.title ?? "MUXI 交付").slice(0, 120),
        forceWrite: false,
      },
    },
  };

  const totalMs = segments.reduce((sum, segment) => sum + (segment.srcOutMs - segment.srcInMs), 0);
  const minMs = variant.duration_min_sec * 1000;
  const maxMs = variant.duration_max_sec * 1000;
  if (totalMs < minMs || totalMs > maxMs) {
    // 不在这里改片段：怎么补/怎么裁是用户的编辑决策，CEP 只负责如实表达现状。
    warnings.push(
      `方案总时长 ${totalMs}ms 不在批次区间 [${minMs}, ${maxMs}]ms，创建后会被校验拒绝，请回到编排里调整`
    );
  }

  return {
    projectId: variant.project_id,
    batchId: variant.batch_id,
    variantId: variant.id,
    spec,
    warnings,
  };
}

export function listVariantAssetsForCep(variantId: string): SourceRow[] {
  const db = getDatabase();
  return db
    .prepare(
      `SELECT DISTINCT a.* FROM variant_segments vs JOIN assets a ON a.id = vs.asset_id WHERE vs.variant_id = ?`
    )
    .all(variantId) as unknown as SourceRow[];
}
