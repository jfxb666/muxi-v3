import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../database/connection";
import { DeliveryError, type DeliveryErrorCode } from "../edit-plan/errors";
import type { CepOverlay, CepSpec } from "../edit-plan/schemas";
import { draftManifest, draftTracks } from "../edit-plan/draft-manifest";
import { parseTracksOutput, type ActualTrack } from "../edit-plan/draft-tracks";
import { createDraftCliRunner, defaultCapcutCliPath } from "./draft-library-probe";
import { measureMaxVolumeDb } from "../media/qa";
import { readDraftVolumes } from "../edit-plan/draft-volume";
import { readOverlayRanges } from "../edit-plan/draft-overlay-range";
import {
  ffmpegBurnSubtitles,
  ffmpegRenderSegments,
  ffprobeMedia,
  SegmentRenderError,
} from "../media/ffmpeg";
import { verifySegmentFrames } from "./mp4-frame-probe";
import { deriveTimeline } from "../edit-plan/time";
import { burnDecision, srtPathFor, toSrt } from "../edit-plan/subtitles";
import {
  NativeDraftError,
  createNativeJianyingDrafts,
  type NativeTimelineOutro,
  type NativeTimelineSegment,
  type NativeTimelineTemplate,
} from "../workflows/short-drama-batch/jianying-adapter";
import type { DeliveryPortContext, DeliveryPorts, JianyingPortResult, Mp4PortResult } from "./delivery-service";
import { absoluteSourcePath, buildNativeDraftVariant, overlayMediaKind } from "./delivery-jianying-input";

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

      // 片尾（旧版规格）：视频片尾可以直接拼在最后一帧之后；图片片尾不是视频流，
      // 拼不进去，只能留痕（QA 会把这件事记成 warn，而不是假装主轨就是全长）。
      let outroSkipped: "image" | null = null;
      const outro = spec.outro;
      if (outro?.relPath) {
        const outroKind = overlayMediaKind(outro.relPath);
        const outroPath = absoluteSourcePath(project.root_path, outro.relPath);
        if (!fs.existsSync(outroPath)) {
          throw new DeliveryError("source_missing", `片尾素材不存在：${outro.relPath}`, { assetId: outro.assetId });
        }
        if (outroKind === "video") {
          segments.push({ inputPath: outroPath, startMs: 0, endMs: outro.durationMs, hasAudio: true });
        } else {
          outroSkipped = "image";
        }
      }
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
        if (error instanceof SegmentRenderError) {
          throw new DeliveryError("ffmpeg_exit", error.message, {
            segmentIndex: error.segmentIndex,
            inputPath: error.inputPath,
          });
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new DeliveryError("ffmpeg_exit", message);
      }

      // 字幕（§25.124）：只有 CEP 明确写 burned_in 且确有字幕时才烧，烧完覆盖原成片。
      const burn = burnDecision({ mode: spec.captions.mode, captionCount: spec.captions.segments.length });
      let srtPath: string | null = null;
      if (burn.burn) {
        srtPath = srtPathFor(outputPath);
        fs.writeFileSync(srtPath, toSrt(spec.captions.segments), "utf8");
        const burned = `${outputPath}.burned.mp4`;
        context.onProgress({ stage: "burning_subtitles", percent: 0 });
        try {
          await ffmpegBurnSubtitles({ inputPath: outputPath, srtPath, outputPath: burned, signal: context.signal });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new DeliveryError("ffmpeg_exit", `字幕烧录失败：${message}`);
        }
        fs.rmSync(outputPath, { force: true });
        fs.renameSync(burned, outputPath);
      }
      const probe = await ffprobeMedia(outputPath).catch(() => null);
      // 静音段的成片里仍有音频流（插入的是 anullsrc），所以「有没有声音」只能靠量音量（§26.130）。
      const maxVolumeDb = probe?.hasAudio ? await measureMaxVolumeDb(outputPath) : null;
      // 画面来源证据：逐段取「成片中点那一帧」与「声明素材对应偏移处那一帧」比对。
      // 不用场景检测：实测 testsrc→smptebars 这类切换 scene 分数测不出来（阈值降到 0.02 仍漏），
      // 而缩略帧平均色差异很明显。见 mp4-frame-probe.ts 顶部说明。
      const timeline = deriveTimeline(spec.segments);
      const sourcePaths = Object.fromEntries(
        spec.sources.map((source) => [source.assetId, absoluteSourcePath(project.root_path, source.relPath)]),
      );
      const frames = await verifySegmentFrames({
        outputPath,
        segments: timeline.map((segment, index) => ({
          index,
          outputMs: Math.round(segment.startMs + segment.durationMs / 2),
          sourceMs: Math.round(spec.segments[index].srcInMs + segment.durationMs / 2),
        })),
        segmentAssetIds: spec.segments.map((segment) => segment.assetId),
        sourcePaths,
        maxSegments: 6,
      }).catch(() => null);
      // 抽样覆盖要如实回传：只核了 6/24 段时说「24 段都对」是谎话。
      const frameCoverage = frames
        ? { checked: frames.checked, skipped: frames.skipped, unverified: frames.unverified, total: timeline.length }
        : null;
      const sizeBytes = fs.existsSync(outputPath) ? fs.statSync(outputPath).size : 0;
      return {
        renderJobId: null,
        outputPath,
        sizeBytes,
        durationMs: probe?.durationMs ?? null,
        sequence: spec.segments.map((segment) => segment.assetId),
        sequenceSource: "spec",
        outroSkipped,
        frameMatches: frames ? frames.matches : null,
        subtitlesBurned: burn.burn,
        srtPath,
        frameCoverage,
        audioPresent: probe?.hasAudio ?? null,
        maxVolumeDb,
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
          variants: [buildNativeDraftVariant(context.plan, project.root_path)],
          signal: controller.signal,
        });
        const draft = result.drafts[0];
        if (!draft) throw new DeliveryError("capcut_spawn_failed", "capcut-cli 未返回草稿结果");
        const sidecar = await readSidecar(result.multiTimeline.draftPath);
        const actualTracks = await readActualTracks(result.multiTimeline.draftPath);
        // 静音是否真的写进草稿，只能从草稿本身读（§26.132）：读不到就退回 warn，不假装校验过。
        const volumes = readDraftVolumes(result.multiTimeline.draftPath);
        // 片尾/模板落在哪一段，同样只能从草稿本身读（§26.134）。
        const overlays = readOverlayRanges(result.multiTimeline.draftPath);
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
          manifest: draftManifest(spec),
          tracks: draftTracks(spec),
          actualTracks,
          mainVolumes: volumes ? volumes.volumes : null,
          mainTrackName: volumes ? volumes.trackName : null,
          overlayRanges: overlays,
        };
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof NativeDraftError) {
          // 草稿已落盘、后续检查没过：那份草稿的轨结构是排查依据，顺手读回来放进失败详情。
          const tracks = await readActualTracks(error.draftPath);
          throw new DeliveryError(classifyCapcutFailure(message), message, {
            draftPath: error.draftPath,
            stage: error.stage,
            tracks,
            expected: draftTracks(spec),
          });
        }
        throw new DeliveryError(classifyCapcutFailure(message), message);
      } finally {
        context.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

/**
 * 把适配器的报错分到正确的错误码上。
 *
 * 为什么值得单独一个函数：适配器的拒绝理由有三种完全不同的补救路径——
 *   · 草稿库里有加密/不可读的工程（用户库里混了 11.x 加密草稿）→ 这是环境问题，重试无用，
 *     用户得先整理草稿库或让适配器换个库，不给准话会让人一直点「重试」；
 *   · 结构校验没过（lint）→ 我们的 bug，要修；
 *   · 进程起不来 → 安装/占用问题。
 * 以前只区分后两种，第一种被报成 `capcut_spawn_failed`，直接把人引到错误的方向。
 */
export function classifyCapcutFailure(message: string): DeliveryErrorCode {
  const text = message || "";
  if (/加密|不可读取|无法识别|非剪映|5\.9|write_guard|refuse|模板/i.test(text)) return "capcut_unsupported_library";
  // 结构自查失败是确定性的（我们算错轨、或适配器生成错了），重试只会再失败一次。
  if (/多时间线结构自查|没有剪映原生时间线文件/.test(text)) return "capcut_structure_failed";
  if (/lint|校验|时间线|结构/i.test(text)) return "capcut_lint_failed";
  return "capcut_spawn_failed";
}

/**
 * 从草稿里读真实轨（§26.60）。
 *
 * 读不到就返回 null，让 QA 判「没核到」而不是「一致」——轨信息是附加证据，
 * 拿不到不该让整次交付失败，但也不该假装核过。
 */
async function readActualTracks(draftPath: string): Promise<ActualTrack[] | null> {
  try {
    const run = createDraftCliRunner(defaultCapcutCliPath());
    const outcome = await run(["tracks", draftPath]);
    if (outcome.status !== 0) return null;
    return parseTracksOutput(outcome.stdout);
  } catch {
    return null;
  }
}
