
import { canonicalJson, specSha256Of } from "./canonical";
import { DeliveryError } from "./errors";
import {
  CEP_SCHEMA_VERSION,
  MAX_MEDIA_COPY_BYTES,
  MAX_MP4_BYTES,
  MAX_SEGMENT_MS,
  MAX_SEGMENTS,
  MAX_SPEC_BYTES,
  MIN_SEGMENT_MS,
  cepDocumentSchema,
  type CepDocument,
  type CepSpec,
} from "./schemas";
import { deriveExpectedDurationMs, deriveTimeline, frameMs, isSupportedFps, type DerivedSegment } from "./time";
import { fpsDiffersFromCanvas } from "../workflows/short-drama-batch/jianying-adapter";

/**
 * SPEC-10 §7.2：校验四层。
 *
 * L1 zod：结构不合法 → 调用方拿不到 planId（不落库），code=`spec_invalid`；
 * L2 语义：不变量失败 → 落 `rejected`，可定位到具体 check；
 * L3 素材：文件缺失/哈希不符/时长漂移 → 落 `draft`（素材可重新导入后修复）；
 * L4 预算：媒体拷贝或产物体积超限 → 落 `draft`。
 */

export type PlanCheckLevel = "L1" | "L2" | "L3" | "L4";
export type PlanCheckStatus = "pass" | "warn" | "fail";

export interface PlanCheck {
  id: string;
  level: PlanCheckLevel;
  status: PlanCheckStatus;
  severity: "blocking" | "warning" | "info";
  message: string;
  evidence?: Record<string, unknown>;
}

export type PlanStatus = "validated" | "rejected" | "draft";

export interface PlanValidationResult {
  status: PlanStatus;
  checks: PlanCheck[];
  expectedDurationMs: number;
  derivedDurationMs: number;
  specSha256: string;
  timeline: DerivedSegment[];
}

export interface MaterialProbe {
  relPath: string;
  absolutePath: string;
  sizeBytes: number;
}

/**
 * L3 需要真实文件系统能力。生产实现直接走 node:fs + ffprobe；
 * 测试注入内存实现，从而既覆盖校验逻辑又不依赖磁盘上的真实视频。
 */
type MaybePromise<T> = T | Promise<T>;

export interface MaterialResolver {
  resolve(relPath: string): MaybePromise<MaterialProbe | null>;
  /** 返回文件内容 sha256；读不到返回 null（由调用方判 fail，不吞异常）。 */
  sha256(absolutePath: string): MaybePromise<string | null>;
  probe(
    absolutePath: string
  ): MaybePromise<{ durationMs: number; width: number | null; height: number | null } | null>;
}

/** L1：结构校验。失败抛 DeliveryError，调用方不得落库。 */
export function parseCepDocument(input: unknown): CepDocument {
  const parsed = cepDocumentSchema.safeParse(input);
  if (!parsed.success) {
    throw new DeliveryError("spec_invalid", "CEP 结构不合法", {
      issues: parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  if (parsed.data.schemaVersion !== CEP_SCHEMA_VERSION) {
    throw new DeliveryError("unsupported_schema", `不支持的 schemaVersion: ${String(parsed.data.schemaVersion)}`);
  }
  return parsed.data;
}

/** 只校验 spec（不校验 envelope），用于"校验已存 CEP 的内部一致性"。 */
export function parseCepSpec(input: unknown): CepSpec {
  const parsed = cepDocumentSchema.shape.spec.safeParse(input);
  if (!parsed.success) {
    throw new DeliveryError("spec_invalid", "CEP.spec 结构不合法", {
      issues: parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function check(
  id: string,
  level: PlanCheckLevel,
  status: PlanCheckStatus,
  message: string,
  evidence?: Record<string, unknown>
): PlanCheck {
  return {
    id,
    level,
    status,
    severity: status === "fail" ? "blocking" : status === "warn" ? "warning" : "info",
    message,
    evidence,
  };
}

function l2Checks(doc: CepDocument, specBytes: number): { checks: PlanCheck[]; timeline: DerivedSegment[] } {
  const checks: PlanCheck[] = [];
  const { spec, envelope } = doc;

  // I1 段序连续且从 0 开始。
  const indexMismatch = spec.segments.findIndex((segment, position) => segment.index !== position);
  checks.push(
    indexMismatch === -1
      ? check("seg_index_contiguous", "L2", "pass", "segments.index 连续且从 0 开始")
      : check("seg_index_contiguous", "L2", "fail", `segments[${indexMismatch}].index=${spec.segments[indexMismatch]!.index}`, {
          position: indexMismatch,
        })
  );

  // 素材帧率与画布不一致时只能如实提示：剪映会按素材帧率解释时间码，
  // 草稿里的时长与 CEP 写的时间码不再逐帧一致，但换算等于改内容，所以不自动改（§26.118）。
  const canvasFps = spec.style.canvas.fpsNum / spec.style.canvas.fpsDen;
  const fpsMismatch = spec.sources.filter((source) => fpsDiffersFromCanvas(source.fpsNum / source.fpsDen, canvasFps));
  checks.push(
    fpsMismatch.length === 0
      ? check("canvas_fps", "L2", "pass", `素材帧率与画布 ${canvasFps}fps 一致`)
      : check(
          "canvas_fps",
          "L2",
          "warn",
          `${fpsMismatch.length} 个素材帧率与画布 ${canvasFps}fps 不一致：剪映会按素材帧率换算，草稿时长与时间码可能差几帧`,
          { assetIds: fpsMismatch.map((source) => source.assetId), canvasFps }
        )
  );

  // I3 每段区间合法。
  const invalidRange = spec.segments.findIndex((segment) => segment.srcOutMs <= segment.srcInMs);
  checks.push(
    invalidRange === -1
      ? check("seg_range_valid", "L2", "pass", "每段 srcOutMs > srcInMs")
      : check("seg_range_valid", "L2", "fail", `segments[${invalidRange}] 区间非法`, { position: invalidRange })
  );

  // 段时长边界（500ms..480000ms）——太短的段无法稳定出关键帧，太长的段无法保证编码缓存。
  const outOfBounds = spec.segments.findIndex((segment) => {
    const duration = segment.srcOutMs - segment.srcInMs;
    return duration < MIN_SEGMENT_MS || duration > MAX_SEGMENT_MS;
  });
  checks.push(
    outOfBounds === -1
      ? check("seg_duration_bounds", "L2", "pass", `每段时长在 ${MIN_SEGMENT_MS}..${MAX_SEGMENT_MS}ms`)
      : check("seg_duration_bounds", "L2", "fail", `segments[${outOfBounds}] 时长越界`, { position: outOfBounds })
  );

  // H1：outro 轨与 outro 角色互斥，否则片尾会出现两条重叠轨。
  if (spec.outro) {
    const outroRoleIndex = spec.segments.findIndex((segment) => segment.role === "outro");
    checks.push(
      outroRoleIndex === -1
        ? check("outro_track_conflict", "L2", "pass", "spec.outro 与 role=outro 未同时出现")
        : check("outro_track_conflict", "L2", "fail", "spec.outro 与 role=\"outro\" 同时存在", {
            position: outroRoleIndex,
          })
    );
  }

  // I4：continuous 段必须与上一段同一素材且首尾相接。
  if (spec.segments.length > 1) {
    const broken = spec.segments.findIndex((segment, position) => {
      if (position === 0 || segment.continuity !== "continuous") return false;
      const previous = spec.segments[position - 1]!;
      return previous.assetId !== segment.assetId || previous.srcOutMs !== segment.srcInMs;
    });
    checks.push(
      broken === -1
        ? check("seg_continuity", "L2", "pass", "continuous 段与上一段首尾相接")
        : check("seg_continuity", "L2", "fail", `segments[${broken}] 标为 continuous 但不相接`, { position: broken })
    );
    const firstContinuous = spec.segments.findIndex((segment, position) => position === 0 && segment.continuity === "continuous");
    checks.push(
      firstContinuous === -1
        ? check("seg_first_cut", "L2", "pass", "首段为 hard_cut")
        : check("seg_first_cut", "L2", "fail", "首段不能是 continuous（没有上一段可接）", { position: 0 })
    );
  }

  // I5：v1 只允许 speed=1。
  const speedUnsupported = spec.segments.findIndex((segment) => (segment.speed ?? 1) !== 1);
  checks.push(
    speedUnsupported === -1
      ? check("seg_speed", "L2", "pass", "speed 全部为 1")
      : check("seg_speed", "L2", "fail", `segments[${speedUnsupported}].speed != 1（v1 不支持变速）`, {
          position: speedUnsupported,
        })
  );

  // I6：帧率白名单 + 偶数分辨率。
  const rate = { fpsNum: spec.style.canvas.fpsNum, fpsDen: spec.style.canvas.fpsDen };
  const evenCanvas = spec.style.canvas.width % 2 === 0 && spec.style.canvas.height % 2 === 0;
  checks.push(
    isSupportedFps(rate)
      ? check("canvas_fps", "L2", "pass", `帧率 ${rate.fpsNum}/${rate.fpsDen} 在白名单内`)
      : check("canvas_fps", "L2", "fail", `帧率 ${rate.fpsNum}/${rate.fpsDen} 不在白名单`, { rate })
  );
  checks.push(
    evenCanvas
      ? check("canvas_even", "L2", "pass", "宽高为偶数（yuv420p 要求）")
      : check("canvas_even", "L2", "fail", `宽高必须为偶数：${spec.style.canvas.width}x${spec.style.canvas.height}`)
  );

  // I7：assetId 必须被 sources 覆盖，且 sources 不重复、不缺少时间信息。
  const sourceIds = new Set<string>();
  const duplicateSources: string[] = [];
  for (const source of spec.sources) {
    if (sourceIds.has(source.assetId)) duplicateSources.push(source.assetId);
    sourceIds.add(source.assetId);
  }
  const unknownAsset = spec.segments.find((segment) => !sourceIds.has(segment.assetId));
  checks.push(
    duplicateSources.length === 0 && !unknownAsset
      ? check("source_refs", "L2", "pass", "所有段引用都在 sources 内且 sources 无重复")
      : check("source_refs", "L2", "fail", "段引用了未登记的素材，或 sources 有重复 assetId", {
          duplicateSources,
          unknownAsset: unknownAsset?.assetId ?? null,
        })
  );

  // 旧版 validate-iterate 的逐段规则：同一素材上重叠超过 500ms 视为剪重了；
  // 完全相同的区间（同素材、同入出点）视为同一段被放了两遍（§26.8）。
  const overlap = findOverlap(spec.segments);
  checks.push(
    overlap === null
      ? check("seg_overlap", "L2", "pass", "同一素材上相邻段没有超过 500ms 的重叠")
      : check("seg_overlap", "L2", "fail", `segments[${overlap.right}] 与 segments[${overlap.left}] 在同素材上重叠 ${overlap.ms}ms`, {
          ...overlap,
        })
  );
  const duplicate = findDuplicate(spec.segments);
  checks.push(
    duplicate === null
      ? check("seg_duplicate", "L2", "pass", "没有完全重复的段")
      : check("seg_duplicate", "L2", "fail", `segments[${duplicate.right}] 与 segments[${duplicate.left}] 完全相同`, {
          ...duplicate,
        })
  );

  // I8：字幕落在时间线内且不两两完全重叠。
  const totalMs = deriveExpectedDurationMs({ segments: spec.segments, outro: spec.outro });
  const badCaption = spec.captions.segments.find(
    (caption) => caption.endMs <= caption.startMs || caption.endMs > totalMs
  );
  const sortedCaptions = [...spec.captions.segments].sort((a, b) => a.startMs - b.startMs);
  const exactOverlap = sortedCaptions.find((caption, position) => {
    if (position === 0) return false;
    const previous = sortedCaptions[position - 1]!;
    return previous.startMs === caption.startMs && previous.endMs === caption.endMs;
  });
  checks.push(
    !badCaption && !exactOverlap
      ? check("captions_bounds", "L2", "pass", "字幕在时间线内且无完全重叠")
      : check("captions_bounds", "L2", "fail", "字幕越界或与另一条字幕完全重叠", {
          badCaption: badCaption ?? null,
          exactOverlap: exactOverlap ?? null,
        })
  );

  // I2：声明时长 == Σ段时长 + 片尾时长。
  const derivedDurationMs = totalMs;
  checks.push(
    envelope.expectedDurationMs === derivedDurationMs
      ? check("expected_duration_match", "L2", "pass", `声明时长与派生时长一致：${derivedDurationMs}ms`)
      : check("expected_duration_match", "L2", "fail", `声明 ${envelope.expectedDurationMs}ms ≠ 派生 ${derivedDurationMs}ms`, {
          declared: envelope.expectedDurationMs,
          derived: derivedDurationMs,
        })
  );

  // I13 段数上限（schema 已限 200，这里只在超限时给出可读 check）。
  checks.push(
    spec.segments.length <= MAX_SEGMENTS
      ? check("segment_count_budget", "L2", "pass", `段数 ${spec.segments.length} ≤ ${MAX_SEGMENTS}`)
      : check("segment_count_budget", "L2", "fail", `段数 ${spec.segments.length} > ${MAX_SEGMENTS}`)
  );

  // spec 体积上限：IPC 与 DB 都要能承受。
  checks.push(
    specBytes <= MAX_SPEC_BYTES
      ? check("spec_size_budget", "L2", "pass", `spec ${specBytes}B ≤ ${MAX_SPEC_BYTES}B`)
      : check("spec_size_budget", "L2", "fail", `spec ${specBytes}B > ${MAX_SPEC_BYTES}B`)
  );

  let timeline: DerivedSegment[] = [];
  try {
    timeline = deriveTimeline(spec.segments);
  } catch (error) {
    checks.push(
      check("timeline_derivation", "L2", "fail", error instanceof Error ? error.message : String(error))
    );
  }

  return { checks, timeline };
}

/**
 * L3 走 async：真实素材的 sha256 是流式读取（几百 MB 的视频），同步读会把 Electron
 * 主进程冻住，用户看到的是"点校验，窗口卡 3 秒"。resolve 之前 L2 已经把结构问题挡掉，
 * 这里只剩文件系统 I/O，异步化不改变判定顺序。
 */
async function l3Checks(spec: CepSpec, resolver: MaterialResolver): Promise<PlanCheck[]> {
  const checks: PlanCheck[] = [];
  for (const source of spec.sources) {
    const probe = await resolver.resolve(source.relPath);
    if (!probe) {
      checks.push(
        check("source_material", "L3", "fail", `素材不存在：${source.relPath}`, { assetId: source.assetId })
      );
      continue;
    }
    const actualSha = await resolver.sha256(probe.absolutePath);
    checks.push(
      actualSha === source.assetSha256
        ? check("source_hash", "L3", "pass", `素材哈希一致：${source.assetId}`)
        : check("source_hash", "L3", "fail", `素材内容已变化：${source.assetId}`, {
            expected: source.assetSha256,
            actual: actualSha,
          })
    );
    const media = await resolver.probe(probe.absolutePath);
    if (!media) {
      checks.push(check("source_duration", "L3", "warn", `无法探测时长：${source.relPath}`, { assetId: source.assetId }));
      continue;
    }
    const drift = Math.abs(media.durationMs - source.durationMs);
    checks.push(
      drift <= frameMs({ fpsNum: spec.style.canvas.fpsNum, fpsDen: spec.style.canvas.fpsDen }) * 2
        ? check("source_duration", "L3", "pass", `素材时长一致：${source.assetId}`)
        : check("source_duration", "L3", "fail", `素材时长漂移 ${drift}ms：${source.assetId}`, {
            declared: source.durationMs,
            actual: media.durationMs,
          })
    );
    // I3 上界：任何引用该素材的段都不得越过素材真实时长。
    const referenced = spec.segments.filter((segment) => segment.assetId === source.assetId);
    const overrun = referenced.find((segment) => segment.srcOutMs > media.durationMs + frameMs({ fpsNum: spec.style.canvas.fpsNum, fpsDen: spec.style.canvas.fpsDen }));
    checks.push(
      overrun === undefined
        ? check("source_range_bound", "L3", "pass", `片段均落在素材时长内：${source.assetId}`)
        : check("source_range_bound", "L3", "fail", `段 ${overrun.index} 越界：srcOut=${overrun.srcOutMs}ms > 素材 ${media.durationMs}ms`, {
            segmentIndex: overrun.index,
            srcOutMs: overrun.srcOutMs,
            durationMs: media.durationMs,
          })
    );
    const canvasMatches = media.width === source.width && media.height === source.height;
    checks.push(
      canvasMatches
        ? check("source_canvas", "L3", "pass", `素材分辨率一致：${source.assetId}`)
        : check("source_canvas", "L3", "warn", `素材分辨率与登记不一致：${source.assetId}`, {
            declared: { width: source.width, height: source.height },
            actual: { width: media.width, height: media.height },
          })
    );
  }

  // 片尾/模板是独立轨，素材不在 `spec.sources` 里：上面的循环根本走不到它们。
  // 于是「片尾文件被挪走」这类事在 L3 全绿，直到交付那一刻才失败（而且草稿里是一条
  // 指不到文件的轨）。这里只补存在性与哈希，不重复查时长与分辨率。
  const sourcePaths = new Set(spec.sources.map((source) => source.relPath));
  const overlays = [
    ["片尾", spec.outro],
    ["模板", spec.template],
  ] as const;
  for (const [label, overlay] of overlays) {
    if (!overlay || !overlay.relPath || sourcePaths.has(overlay.relPath)) continue;
    const probe = await resolver.resolve(overlay.relPath);
    if (!probe) {
      checks.push(
        check("overlay_material", "L3", "fail", `${label}素材不存在：${overlay.relPath}`, {
          displayName: overlay.displayName,
        })
      );
      continue;
    }
    if (!overlay.assetSha256) continue;
    const actualSha = await resolver.sha256(probe.absolutePath);
    checks.push(
      actualSha === overlay.assetSha256
        ? check("overlay_hash", "L3", "pass", `${label}素材哈希一致：${overlay.displayName}`)
        : check("overlay_hash", "L3", "fail", `${label}素材内容已变化：${overlay.displayName}`, {
            expected: overlay.assetSha256,
            actual: actualSha,
          })
    );
  }
  return checks;
}

async function l4Checks(doc: CepDocument, resolver: MaterialResolver): Promise<PlanCheck[]> {
  const { spec } = doc;
  let estimatedCopyBytes = 0;
  for (const source of spec.sources) {
    const probe = await resolver.resolve(source.relPath);
    estimatedCopyBytes += probe?.sizeBytes ?? 0;
  }
  // 片尾/模板也要进草稿目录，体量一样算（§26.93）。它们的素材不在 sources 里，
  // 上面的循环数不到——拷贝估算会偏小，而预检的磁盘余量判断正是按这个数算的。
  const sourcePaths = new Set(spec.sources.map((source) => source.relPath));
  for (const overlay of [spec.outro, spec.template]) {
    if (!overlay?.relPath || sourcePaths.has(overlay.relPath)) continue;
    const probe = await resolver.resolve(overlay.relPath);
    estimatedCopyBytes += probe?.sizeBytes ?? 0;
  }
  const durationSec = deriveExpectedDurationMs({ segments: spec.segments, outro: spec.outro }) / 1000;
  // 视频码率未知时按 8Mbps 保守估；音频用 delivery 里的目标码率。
  const estimatedMp4Bytes = Math.ceil(durationSec * ((8_000 + spec.delivery.mp4.audioBitrateKbps) * 1000) / 8);

  return [
    estimatedCopyBytes <= MAX_MEDIA_COPY_BYTES
      ? check("budget_media_copy", "L4", "pass", `素材拷贝估算 ${estimatedCopyBytes}B ≤ ${MAX_MEDIA_COPY_BYTES}B`, {
          estimatedCopyBytes,
        })
      : check("budget_media_copy", "L4", "fail", `素材拷贝超限：${estimatedCopyBytes}B > ${MAX_MEDIA_COPY_BYTES}B`, {
          estimatedCopyBytes,
        }),
    estimatedMp4Bytes <= MAX_MP4_BYTES
      ? check("budget_mp4_estimate", "L4", "pass", `MP4 估算 ${estimatedMp4Bytes}B ≤ ${MAX_MP4_BYTES}B`, {
          estimatedMp4Bytes,
        })
      : check("budget_mp4_estimate", "L4", "fail", `MP4 估算超限：${estimatedMp4Bytes}B`, { estimatedMp4Bytes }),
    check("delivery_profiles", "L4", "pass", `profileVersion=${spec.delivery.profileVersion} 受支持`),
  ];
}

export async function validateCepDocument(
  doc: CepDocument,
  resolver: MaterialResolver
): Promise<PlanValidationResult> {
  if (doc.schemaVersion !== CEP_SCHEMA_VERSION) {
    throw new DeliveryError("unsupported_schema", `不支持的 schemaVersion: ${String(doc.schemaVersion)}`);
  }
  const specBytes = Buffer.byteLength(canonicalJson(doc.spec), "utf8");
  const l2 = l2Checks(doc, specBytes);
  const l3 = await l3Checks(doc.spec, resolver);
  const l4 = await l4Checks(doc, resolver);
  const checks = [...l2.checks, ...l3, ...l4];

  const l2Failed = l2.checks.some((item) => item.status === "fail");
  const materialFailed = [...l3, ...l4].some((item) => item.status === "fail");
  const status: PlanStatus = l2Failed ? "rejected" : materialFailed ? "draft" : "validated";

  return {
    status,
    checks,
    expectedDurationMs: doc.envelope.expectedDurationMs,
    derivedDurationMs: deriveExpectedDurationMs({ segments: doc.spec.segments, outro: doc.spec.outro }),
    specSha256: specSha256Of(doc.spec),
    timeline: l2.timeline,
  };
}

/** 只跑 L2（不需要文件系统）：用于 IPC 的"保存前快速校验"。 */
interface OverlapHit {
  left: number;
  right: number;
  ms: number;
}

/** 同素材上重叠超过 500ms 的第一对段（旧版阈值）。 */
function findOverlap(segments: CepSpec["segments"]): OverlapHit | null {
  for (let right = 1; right < segments.length; right += 1) {
    const current = segments[right]!;
    for (let left = 0; left < right; left += 1) {
      const earlier = segments[left]!;
      if (earlier.assetId !== current.assetId) continue;
      const overlapMs =
        Math.min(earlier.srcOutMs, current.srcOutMs) - Math.max(earlier.srcInMs, current.srcInMs);
      if (overlapMs > 500) return { left, right, ms: overlapMs };
    }
  }
  return null;
}

/** 同素材、同入出点的第一对段：同一段被放了两遍。 */
function findDuplicate(segments: CepSpec["segments"]): { left: number; right: number } | null {
  const seen = new Map<string, number>();
  for (let position = 0; position < segments.length; position += 1) {
    const segment = segments[position]!;
    const key = `${segment.assetId}:${segment.srcInMs}:${segment.srcOutMs}`;
    const first = seen.get(key);
    if (first !== undefined) return { left: first, right: position };
    seen.set(key, position);
  }
  return null;
}

export function validateSemanticsOnly(doc: CepDocument): PlanValidationResult {
  const specBytes = Buffer.byteLength(canonicalJson(doc.spec), "utf8");
  const l2 = l2Checks(doc, specBytes);
  const l2Failed = l2.checks.some((item) => item.status === "fail");
  return {
    status: l2Failed ? "rejected" : "validated",
    checks: l2.checks,
    expectedDurationMs: doc.envelope.expectedDurationMs,
    derivedDurationMs: deriveExpectedDurationMs({ segments: doc.spec.segments, outro: doc.spec.outro }),
    specSha256: specSha256Of(doc.spec),
    timeline: l2.timeline,
  };
}
