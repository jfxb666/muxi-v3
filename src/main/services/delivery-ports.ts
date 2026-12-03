import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { DeliveryError } from "../edit-plan/errors";
import type { CepOverlay, CepSpec } from "../edit-plan/schemas";
import { ffmpegRenderSegments, ffprobeMedia } from "../media/ffmpeg";
import {
  createNativeJianyingDrafts,
  type NativeTimelineOutro,
  type NativeTimelineSegment,
  type NativeTimelineTemplate,
} from "../workflows/short-drama-batch/jianying-adapter";
import type { DeliveryPortContext, DeliveryPorts, JianyingPortResult, Mp4PortResult } from "./delivery-service";

/**
 * SPEC-10 §10：生产端口。
 *
 * 交付服务只依赖 `DeliveryPorts` 接口；真实 FFmpeg / capcut-cli 调用全部收在这里，
 * 这样单元测试可以注入替身，而"卡在哪一步"在绑定失败时仍是明确错误码。
 */

interface ProjectRootRow {
  root_path: string;
  name: string;
}

function readProject(projectId: string): ProjectRootRow {
  const row = getDatabase().prepare("SELECT root_path, name FROM projects WHERE id = ?").get(projectId) as
    | ProjectRootRow
    | undefined;
  if (!row) throw new DeliveryError("project_missing", `项目不存在：${projectId}`);
  return row;
}

function absoluteSourcePath(rootPath: string, relPath: string): string {
  return path.isAbsolute(relPath) ? relPath : path.join(rootPath, relPath);
}

function imageKind(relPath: string): "video" | "image" {
  return /\.(png|jpe?g|webp|bmp)$/i.test(relPath) ? "image" : "video";
}

type RichNativeSegment = NativeTimelineSegment & {
  width: number | null;
  height: number | null;
  fps: number | null;
  fileSizeBytes: number | null;
};

function toNativeSegments(plan: DeliveryPortContext["plan"], rootPath: string): RichNativeSegment[] {
  const byAsset = new Map(plan.spec.sources.map((source) => [source.assetId, source]));
  return plan.spec.segments.map((segment) => {
    const source = byAsset.get(segment.assetId);
    if (!source) throw new DeliveryError("source_missing", `CEP 引用了未登记素材：${segment.assetId}`);
    const sourcePath = absoluteSourcePath(rootPath, source.relPath);
    const fileSizeBytes = fs.existsSync(sourcePath) ? fs.statSync(sourcePath).size : null;
    return {
      sourcePath,
      startMs: segment.srcInMs,
      endMs: segment.srcOutMs,
      durationMs: segment.srcOutMs - segment.srcInMs,
      width: source.width,
      height: source.height,
      fps: source.fpsNum / source.fpsDen,
      fileSizeBytes,
      captions: plan.spec.captions.mode === "burned_in" ? plan.spec.captions.segments : undefined,
    };
  });
}

function toNativeOutro(overlay: CepOverlay | null, rootPath: string): NativeTimelineOutro | undefined {
  if (!overlay || !overlay.relPath) return undefined;
  return {
    sourcePath: absoluteSourcePath(rootPath, overlay.relPath),
    kind: imageKind(overlay.relPath),
    durationMs: overlay.durationMs,
  };
}

function toNativeTemplate(overlay: CepOverlay | null, rootPath: string): NativeTimelineTemplate | undefined {
  if (!overlay || !overlay.relPath) return undefined;
  return {
    sourcePath: absoluteSourcePath(rootPath, overlay.relPath),
    kind: imageKind(overlay.relPath),
    durationMs: overlay.durationMs,
  };
}

interface SidecarFacts {
  present: boolean;
  status: string | null;
  sha256: string | null;
  sumDurationUs: number | null;
  schemaVersion: number | null;
  sourceFingerprint: string | null;
  capcutCliVersion: string | null;
  timelineIds: string[];
}

const EMPTY_SIDECAR: SidecarFacts = {
  present: false,
  status: null,
  sha256: null,
  sumDurationUs: null,
  schemaVersion: null,
  sourceFingerprint: null,
  capcutCliVersion: null,
  timelineIds: [],
};

async function readSidecar(draftPath: string): Promise<SidecarFacts> {
  const sidecarPath = path.join(draftPath, ".muxi-workflow.json");
  if (!fs.existsSync(sidecarPath)) return { ...EMPTY_SIDECAR };
  try {
    const raw = fs.readFileSync(sidecarPath, "utf8");
    const parsed = JSON.parse(raw) as {
      schemaVersion?: number;
      status?: string;
      sourceFingerprint?: string;
      capcutCliVersion?: string;
      timelines?: Array<{ durationUs?: number; timelineId?: string }>;
    };
    const timelines = parsed.timelines ?? [];
    const sum = timelines.reduce((total, item) => total + (item.durationUs ?? 0), 0);
    const { createHash } = await import("node:crypto");
    return {
      present: true,
      status: parsed.status ?? null,
      sha256: createHash("sha256").update(raw).digest("hex"),
      sumDurationUs: sum > 0 ? sum : null,
      schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : null,
      sourceFingerprint: parsed.sourceFingerprint ?? null,
      capcutCliVersion: parsed.capcutCliVersion ?? null,
      timelineIds: timelines.map((item) => item.timelineId ?? "").filter(Boolean),
    };
  } catch {
    // 侧车损坏时不吞掉结论：present=true 但状态未知，B 类检查会判 fail。
    return { ...EMPTY_SIDECAR, present: true };
  }
}

/**
 * 清理渲染目录里遗留的分段文件。只删本模块自己起的名字（part_000.mp4），其他文件不碰。
 * 返回被清理的文件名，便于测试与日志。
 */
export function cleanStaleRenderParts(dir: string): string[] {
  const removed: string[] = [];
  if (!fs.existsSync(dir)) return removed;
  for (const name of fs.readdirSync(dir)) {
    if (!/^part_\d+\.mp4$/.test(name)) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch {
      // 删不掉（被占用）不算交付失败：ffmpeg 覆盖写同名文件也能继续。
    }
  }
  return removed.sort();
}

export function createDefaultDeliveryPorts(): DeliveryPorts {
  return {
    async mp4(context: DeliveryPortContext): Promise<Mp4PortResult> {
      const project = readProject(context.plan.projectId);
      const spec: CepSpec = context.plan.spec;
      const outDir = path.join(project.root_path, "renders", "delivery", context.plan.id);
      fs.mkdirSync(outDir, { recursive: true });
      // 上一轮崩溃/取消可能在 plan 目录里留下 part_*.mp4；不清掉会让 ffmpeg 的 concat 顺序表带上旧片段。
      cleanStaleRenderParts(outDir);
      const outputPath = path.join(outDir, `cep-${context.job.id.slice(0, 8)}.mp4`);

      const byAsset = new Map(spec.sources.map((source) => [source.assetId, source]));
      const segments = spec.segments.map((segment) => {
        const source = byAsset.get(segment.assetId);
        if (!source) throw new DeliveryError("source_missing", `CEP 引用了未登记素材：${segment.assetId}`);
        const inputPath = absoluteSourcePath(project.root_path, source.relPath);
        if (!fs.existsSync(inputPath)) {
          throw new DeliveryError("source_missing", `素材不存在：${source.relPath}`, { assetId: source.assetId });
        }
        return {
          inputPath,
          startMs: segment.srcInMs,
          endMs: segment.srcOutMs,
          hasAudio: source.hasAudio && segment.audioMode === "source",
        };
      });

      context.onProgress({ stage: "rendering", percent: 0 });
      try {
        await ffmpegRenderSegments({
          segments,
          outputPath,
          width: spec.style.canvas.width,
          height: spec.style.canvas.height,
          fps: spec.style.canvas.fpsNum / spec.style.canvas.fpsDen,
          crf: spec.delivery.mp4.crf,
          preset: spec.delivery.mp4.preset,
          signal: context.signal,
          onProgress: (percent) => context.onProgress({ stage: "rendering", percent }),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new DeliveryError("ffmpeg_exit", message);
      }

      const probe = await ffprobeMedia(outputPath).catch(() => null);
      const sizeBytes = fs.existsSync(outputPath) ? fs.statSync(outputPath).size : 0;
      return {
        renderJobId: null,
        outputPath,
        sizeBytes,
        durationMs: probe?.durationMs ?? null,
        sequence: spec.segments.map((segment) => segment.assetId),
        sequenceSource: "spec",
      };
    },

    async jianying(context: DeliveryPortContext): Promise<JianyingPortResult> {
      const project = readProject(context.plan.projectId);
      const spec = context.plan.spec;
      const jianying = spec.delivery.jianying;
      const controller = new AbortController();
      const abort = () => controller.abort();
      context.signal?.addEventListener("abort", abort, { once: true });
      try {
        context.onProgress({ stage: "assembling_draft", percent: 10 });
        const result = await createNativeJianyingDrafts({
          projectId: context.plan.projectId,
          projectName: project.name,
          workflowRunId: `delivery:${context.job.id}`,
          sourceFingerprint: context.plan.specSha256,
          variants: [
            {
              id: context.plan.variantId ?? context.plan.id,
              title: jianying.displayName,
              segments: toNativeSegments(context.plan, project.root_path),
              outro: toNativeOutro(spec.outro, project.root_path),
              template: toNativeTemplate(spec.template, project.root_path),
            },
          ],
          signal: controller.signal,
        });
        const draft = result.drafts[0];
        if (!draft) throw new DeliveryError("capcut_spawn_failed", "capcut-cli 未返回草稿结果");
        const sidecar = await readSidecar(result.multiTimeline.draftPath);
        context.onProgress({ stage: "verifying_draft", percent: 90 });
        return {
          draftName: draft.draftName,
          draftPath: result.multiTimeline.draftPath,
          draftPathExists: fs.existsSync(result.multiTimeline.draftPath),
          sidecarPresent: sidecar.present,
          sidecarStatus: sidecar.status,
          sidecarSha256: sidecar.sha256,
          sidecarSchemaVersion: sidecar.schemaVersion,
          sidecarSourceFingerprint: sidecar.sourceFingerprint,
          sidecarCapcutCliVersion: sidecar.capcutCliVersion,
          timelineIds: sidecar.timelineIds,
          mainTimelineId: result.multiTimeline.mainTimelineId,
          timelineCount: result.multiTimeline.timelineCount,
          sumDurationUs: sidecar.sumDurationUs,
          capcutCliVersion: draft.capcutCliVersion,
          lintExitCode: draft.lintExitCode,
          jianyingSupport: draft.supportStatus,
          sequence: spec.segments.map((segment) => segment.assetId),
        };
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new DeliveryError(/lint/i.test(message) ? "capcut_lint_failed" : "capcut_spawn_failed", message);
      } finally {
        context.signal?.removeEventListener("abort", abort);
      }
    },
  };
}
