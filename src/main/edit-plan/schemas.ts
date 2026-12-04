import { z } from "zod";

/**
 * SPEC-10 §7：CEP L1 契约（zod）。
 *
 * 这里只表达"结构合法性"，语义不变量（I1..I14）在 validate.ts 的 L2 做，
 * 因为部分不变量需要跨段/跨 sources 计算，放进 schema 会得到无法定位的错误。
 */

export const CEP_SCHEMA_VERSION = 1;
export const MAX_SPEC_BYTES = 512 * 1024;
export const MAX_SEGMENTS = 200;
export const MIN_SEGMENT_MS = 500;
export const MAX_SEGMENT_MS = 480_000;
/** 剪映侧媒体拷贝上限（与 jianying-adapter 的 DEFAULT_MAX_NATIVE_COPY_BYTES 一致）。 */
export const MAX_MEDIA_COPY_BYTES = 15 * 1024 * 1024 * 1024;
/** MP4 产物的保守上限，用于 L4 预算检查（8 GiB）。 */
export const MAX_MP4_BYTES = 8 * 1024 * 1024 * 1024;

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "必须是 64 位小写 hex sha256");

/** 相对路径：禁止绝对路径、盘符、UNC 与 `..` 穿越。 */
export function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > 1000) return false;
  const unified = value.replace(/\\/g, "/");
  if (unified.startsWith("/")) return false;
  if (/^[a-zA-Z]:/.test(unified)) return false;
  if (unified.includes("\0")) return false;
  return !unified.split("/").some((part) => part === ".." || part === "");
}

const relPathSchema = z
  .string()
  .min(1)
  .max(1000)
  .refine(isSafeRelativePath, "必须是项目内相对路径（不允许绝对路径或 .. 穿越）");

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

const fpsSchema = z.strictObject({
  fpsNum: positiveInt.max(240),
  fpsDen: positiveInt.max(1001),
});

export const cepSourceSchema = z.strictObject({
  assetId: z.string().min(1).max(64),
  assetSha256: sha256Schema,
  relPath: relPathSchema,
  durationMs: positiveInt,
  width: positiveInt,
  height: positiveInt,
  fpsNum: positiveInt.max(240),
  fpsDen: positiveInt.max(1001),
  hasAudio: z.boolean(),
});

export const cepSegmentSchema = z.strictObject({
  index: nonNegativeInt,
  role: z.enum(["hook", "body", "ending", "outro"]),
  assetId: z.string().min(1).max(64),
  srcInMs: nonNegativeInt,
  srcOutMs: nonNegativeInt,
  continuity: z.enum(["continuous", "hard_cut"]),
  audioMode: z.enum(["source", "mute"]),
  /** v1 只允许 1；字段留着是为了将来变速不必改 schema。 */
  speed: z.number().positive().optional(),
});

export const cepCaptionSegmentSchema = z.strictObject({
  startMs: nonNegativeInt,
  endMs: nonNegativeInt,
  text: z.string().min(1).max(2000),
});

export const cepCaptionsSchema = z.strictObject({
  mode: z.enum(["burned_in", "oversight_only", "none"]),
  source: z.enum(["ocr", "manual"]),
  segments: z.array(cepCaptionSegmentSchema).max(5000),
});

export const cepStyleSchema = z.strictObject({
  canvas: z.strictObject({
    width: positiveInt.max(7680),
    height: positiveInt.max(7680),
    fpsNum: positiveInt.max(240),
    fpsDen: positiveInt.max(1001),
  }),
  fill: z.enum(["fit", "blur", "pillarbox"]),
  tracks: z.strictObject({
    main: z.literal(0),
    outro: z.literal(1),
    template: z.literal(2),
  }),
});

export const cepAudioSchema = z.strictObject({
  mode: z.enum(["source", "normalize"]),
  targetLufs: z.number().min(-70).max(-5).optional(),
  sampleRate: z.literal(48000),
  channels: z.union([z.literal(1), z.literal(2)]),
  gapToleranceMs: nonNegativeInt.max(2000),
});

const overlaySchema = z.strictObject({
  kind: z.enum(["asset", "library"]),
  assetId: z.string().min(1).max(64),
  libraryId: z.string().min(1).max(64).nullable(),
  relPath: relPathSchema.nullable(),
  assetSha256: sha256Schema.nullable(),
  durationMs: positiveInt,
  loop: z.boolean().optional(),
  displayName: z.string().min(1).max(120),
});

export const cepDeliverySchema = z.strictObject({
  profileVersion: z.literal(1),
  mp4: z.strictObject({
    container: z.literal("mp4"),
    videoCodec: z.literal("h264"),
    crf: z.number().int().min(0).max(51),
    preset: z.enum(["ultrafast", "veryfast", "fast", "medium", "slow"]),
    pixFmt: z.literal("yuv420p"),
    audioCodec: z.literal("aac"),
    audioBitrateKbps: z.number().int().min(64).max(320),
    movflags: z.literal("+faststart"),
  }),
  jianying: z.strictObject({
    /**
     * 允许 ${variantId} / ${planVersion} 两个占位符；真正写盘前先代入再校验
     * 剪映适配器的 /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/ 规则（见 delivery-ports）。
     */
    draftNameTemplate: z
      .string()
      .min(6)
      .max(120)
      .regex(/^[A-Za-z0-9_$-{}]+$/, "草稿名模板只允许字母数字下划线短横线 $ { }")
      .refine(
        (value) => !/\$\{(?!variantId\}|planVersion\})/.test(value),
        "草稿名模板只支持 ${variantId} 与 ${planVersion} 两个占位符"
      )
      .refine((value) => {
        const resolved = value.replaceAll("${variantId}", "variant").replaceAll("${planVersion}", "1");
        return /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/.test(resolved);
      }, "代入占位符后的草稿名必须符合剪映命名规则（6-80 字符）"),
    displayName: z.string().min(1).max(120),
    forceWrite: z.boolean(),
  }),
});

export const cepSpecSchema = z.strictObject({
  sources: z.array(cepSourceSchema).min(1).max(200),
  segments: z.array(cepSegmentSchema).min(1).max(MAX_SEGMENTS),
  style: cepStyleSchema,
  audio: cepAudioSchema,
  captions: cepCaptionsSchema,
  outro: overlaySchema.nullable(),
  template: overlaySchema.nullable(),
  delivery: cepDeliverySchema,
});

/**
 * envelope 里的 expectedDurationMs 是"作者声明值"，L2 用它和派生值比对（I2）。
 * 把它放在 envelope 而不是 spec，是因为它不参与 specSha256：同一份 spec 的
 * 派生时长永远相同，重复写进哈希没有信息增益。
 */
export const cepEnvelopeSchema = z.strictObject({
  planId: z.string().regex(/^plan_[0-9a-hjkmnp-tv-z]{26}$/, "planId 必须是 plan_ + 26 位 Crockford base32（小写）"),
  planVersion: positiveInt,
  createdAt: z.string().min(1).max(40),
  createdBy: z.string().min(1).max(120),
  expectedDurationMs: positiveInt,
  derivedFrom: z.strictObject({
    batchId: z.string().uuid().nullable(),
    variantId: z.string().uuid().nullable(),
    plannerVersion: z.string().min(1).max(40),
    sourceFingerprint: z.string().min(1).max(200).nullable(),
  }),
  supersedesPlanId: z.string().regex(/^plan_[0-9a-hjkmnp-tv-z]{26}$/).nullable(),
});

export const cepDocumentSchema = z.strictObject({
  // 具体版本号在 parseCepDocument / validateCepDocument 里比对，
  // 这样未知版本能报 unsupported_schema 而不是笼统的 spec_invalid。
  schemaVersion: z.number().int().positive(),
  envelope: cepEnvelopeSchema,
  spec: cepSpecSchema,
});

export type CepSource = z.infer<typeof cepSourceSchema>;
export type CepSegment = z.infer<typeof cepSegmentSchema>;
export type CepStyle = z.infer<typeof cepStyleSchema>;
export type CepAudio = z.infer<typeof cepAudioSchema>;
export type CepCaptionSegment = z.infer<typeof cepCaptionSegmentSchema>;
export type CepCaptions = z.infer<typeof cepCaptionsSchema>;
export type CepOverlay = z.infer<typeof overlaySchema>;
export type CepDelivery = z.infer<typeof cepDeliverySchema>;
export type CepSpec = z.infer<typeof cepSpecSchema>;
export type CepEnvelope = z.infer<typeof cepEnvelopeSchema>;
export type CepDocument = z.infer<typeof cepDocumentSchema>;

export type DeliveryTarget = "mp4" | "jianying";
