import fs from "node:fs";
import path from "node:path";
import { DeliveryError } from "../edit-plan/errors";
import type { CepOverlay } from "../edit-plan/schemas";
import type { EditPlanView } from "./edit-plan-service";
import type { NativeTimelineOutro, NativeTimelineSegment, NativeTimelineTemplate } from "../workflows/short-drama-batch/jianying-adapter";

/**
 * CEP → 剪映适配器入参的映射（SPEC-10 §25.18）。
 *
 * 这里刻意是**纯函数**：适配器的 `buildCapcutTimelineSpec` 是不依赖剪映安装的编译器，
 * 把映射抽出来之后，单元测试就能让真实的编译校验跑在我们的映射结果上——
 * 「等真机才发现字段对不上」是本来可以避免的失败。
 */

export interface RichNativeSegment extends NativeTimelineSegment {
  width: number | null;
  height: number | null;
  fps: number | null;
  fileSizeBytes: number | null;
}

export interface NativeDraftVariant {
  id: string;
  title: string;
  segments: RichNativeSegment[];
  outro?: NativeTimelineOutro;
  template?: NativeTimelineTemplate;
}

export interface NativeDraftInputOptions {
  /** 视频体积需要 stat；测试注入以免碰真实文件。 */
  sizeOf?: (absolutePath: string) => number | null;
}

function defaultSizeOf(absolutePath: string): number | null {
  try {
    return fs.statSync(absolutePath).size;
  } catch {
    return null;
  }
}

export function absoluteSourcePath(rootPath: string, relPath: string): string {
  return path.isAbsolute(relPath) ? relPath : path.join(rootPath, relPath);
}

export function overlayMediaKind(relPath: string): "video" | "image" {
  return /\.(png|jpe?g|webp|bmp)$/i.test(relPath) ? "image" : "video";
}

/**
 * 一个 CEP 段映射成一条剪映主轨 item。
 *
 * `durationMs` 必须严格等于 `endMs - startMs`：适配器就是这么校验的，
 * 这里跟着算而不是另抄一份，免得两边各写一遍算术再漂移。
 */
export function nativeSegmentsForPlan(
  plan: EditPlanView,
  rootPath: string,
  options: NativeDraftInputOptions = {}
): RichNativeSegment[] {
  const sizeOf = options.sizeOf ?? defaultSizeOf;
  const byAsset = new Map(plan.spec.sources.map((source) => [source.assetId, source]));
  return plan.spec.segments.map((segment) => {
    const source = byAsset.get(segment.assetId);
    if (!source) throw new DeliveryError("source_missing", `CEP 引用了未登记素材：${segment.assetId}`);
    const sourcePath = absoluteSourcePath(rootPath, source.relPath);
    return {
      sourcePath,
      startMs: segment.srcInMs,
      endMs: segment.srcOutMs,
      durationMs: segment.srcOutMs - segment.srcInMs,
      width: source.width,
      height: source.height,
      fps: source.fpsNum / source.fpsDen,
      fileSizeBytes: sizeOf(sourcePath),
      // 静音段：MP4 侧早就按 `audioMode` 关掉了音轨，草稿侧一直是照播（§26.117 补上）。
      muted: segment.audioMode === "mute",
      // 适配器当前**不写字幕轨**（jianying-adapter.ts:97-100 的既定产品阶段），
      // 这里仍然透传证据，等字幕轨打开时不用再改映射。
      captions: plan.spec.captions.mode === "burned_in" ? plan.spec.captions.segments : undefined,
    };
  });
}

export function nativeOutroFor(overlay: CepOverlay | null, rootPath: string): NativeTimelineOutro | undefined {
  if (!overlay || !overlay.relPath) return undefined;
  return {
    sourcePath: absoluteSourcePath(rootPath, overlay.relPath),
    kind: overlayMediaKind(overlay.relPath),
    durationMs: overlay.durationMs,
  };
}

export function nativeTemplateFor(overlay: CepOverlay | null, rootPath: string): NativeTimelineTemplate | undefined {
  if (!overlay || !overlay.relPath) return undefined;
  return {
    sourcePath: absoluteSourcePath(rootPath, overlay.relPath),
    kind: overlayMediaKind(overlay.relPath),
    durationMs: overlay.durationMs,
  };
}

export function buildNativeDraftVariant(
  plan: EditPlanView,
  rootPath: string,
  options: NativeDraftInputOptions = {}
): NativeDraftVariant {
  return {
    id: plan.variantId ?? plan.id,
    title: plan.spec.delivery.jianying.displayName,
    segments: nativeSegmentsForPlan(plan, rootPath, options),
    outro: nativeOutroFor(plan.spec.outro, rootPath),
    template: nativeTemplateFor(plan.spec.template, rootPath),
  };
}
