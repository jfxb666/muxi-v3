import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AiCapabilityKind,
  EnvironmentStatusDto,
  ExportDiagnosticsResultDto,
  FetchAiModelsInputDto,
  FetchAiModelsResultDto,
  JianyingStatusDto,
  OverlayPreviewDto,
  SeriesBatchFolderItemDto,
} from "../../shared/duanju-ipc";
import {
  checkBinaryExecutable,
  closeJianyingProcess,
  detectJianyingExecutablePath,
  isJianyingRunning,
  resolveFfmpegPath,
  resolveFfprobePath,
  resolveWhisperPaths,
  resolveWinOcrScriptPath,
} from "../media/bundled-paths";
import { getAppSettings, getRawApiKey, saveAppSettings } from "../storage/app-store";
import { exportDiagnosticBundle, logDiagnostic } from "../storage/diagnostic-log";
import { aiProbeEndpoint } from "./ai-gateway";
import { classifyAiModel, fetchAvailableAiModels, probeModelVisionSupport } from "./ai-models";
import { getActiveAiRuntimeSummary, getAiProviderRegistry } from "./ai-provider-registry";
import { hardenTemplateOverlay } from "./overlay-hardener";
import { createSampleDramaBundle } from "./timeline-probe";

/**
 * 运行环境探测、剪映进程控制、演示剧生成、批量目录扫描与 AI 连通性测试模块。
 */

export function getEnvironmentStatus(appVersion = "1.1.0"): EnvironmentStatusDto {
  const ffmpegPath = resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath();
  const settings = getAppSettings();
  const rtAi = getActiveAiRuntimeSummary();
  const reg = getAiProviderRegistry();

  return {
    appVersion,
    ffmpegAvailable: checkBinaryExecutable(ffmpegPath),
    ffmpegPath,
    ffprobeAvailable: checkBinaryExecutable(ffprobePath),
    ffprobePath,
    ocrAvailable: resolveWinOcrScriptPath() !== null,
    whisperAvailable: resolveWhisperPaths() !== null,
    detectedDraftsRoot: settings.draftsRoot,
    jianyingRunning: isJianyingRunning(),
    jianyingExePath: detectJianyingExecutablePath(),
    aiConfigured: rtAi.configured,
    aiVendorLabel: rtAi.providerName,
    aiModel: rtAi.model,
    aiCapability: rtAi.capability,
    aiVisionVerified: rtAi.visionVerified,
    activeProviderId: rtAi.providerId,
    activeProviderName: rtAi.providerName,
    totalConfiguredProviders: rtAi.totalConfiguredProviders,
    totalEnabledModels: rtAi.totalEnabledModels,
    localMagpieDetected: reg.localMagpieDetected,
  };
}

export function refreshJianyingAppStatus(): JianyingStatusDto {
  return {
    running: isJianyingRunning(),
    executablePath: detectJianyingExecutablePath(),
  };
}

export async function closeJianyingApp(): Promise<{
  ok: boolean;
  running: boolean;
  message: string;
}> {
  return closeJianyingProcess();
}

export function launchJianyingApp(): { ok: boolean; message: string } {
  const exePath = detectJianyingExecutablePath();
  if (!exePath || !fs.existsSync(exePath)) {
    return { ok: false, message: "未在本机自动探测到 JianyingPro.exe，请手动打开剪映专业版" };
  }
  try {
    const child = spawn(exePath, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();
    return { ok: true, message: "正在启动剪映专业版，请稍候片刻在首页点击新草稿…" };
  } catch (err) {
    return {
      ok: false,
      message: `启动剪映失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function createDemoDrama(targetDir?: string): Promise<{
  episodesDir: string;
  templatePngPath: string;
  outrosDir: string;
}> {
  const root = targetDir ? path.resolve(targetDir) : path.join(os.tmpdir(), "muxi-sample-drama");
  return createSampleDramaBundle(root);
}

export async function previewTemplateOverlay(input: {
  templatePngPath: string;
  sampleVideoPath?: string | null;
}): Promise<OverlayPreviewDto> {
  return hardenTemplateOverlay({
    templatePngPath: input.templatePngPath,
    sampleVideoPath: input.sampleVideoPath,
  });
}

/**
 * 扫描多部原片短剧的总目录，默认要求至少两集，允许调用方显式纳入单集短剧。
 */
export function scanSeriesBatchRoot(
  rootDir: string,
  options?: { minEpisodes?: number },
): SeriesBatchFolderItemDto[] {
  const resolved = path.resolve(rootDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return [];
  }

  const minEpisodes = Math.max(1, Math.ceil(options?.minEpisodes ?? 2));
  const videoRe = /\.(mp4|mov|mkv|m4v)$/i;
  const out: SeriesBatchFolderItemDto[] = [];
  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subPath = path.join(resolved, entry.name);
    try {
      const files = fs.readdirSync(subPath, { withFileTypes: true }).filter((f) => f.isFile());
      const videoCount = files.filter((f) => videoRe.test(f.name)).length;
      if (videoCount < minEpisodes) {
        logDiagnostic("info", "series.scan_batch_skipped", "视频数量不足，已跳过该子目录", {
          folder: entry.name, videoCount, minEpisodes,
        });
        continue;
      }
      const png = files.find((f) => /\.png$/i.test(f.name));
      out.push({
        folderPath: subPath,
        dramaTitle: entry.name,
        episodeCount: videoCount,
        detectedTemplatePng: png ? path.join(subPath, png.name) : null,
      });
    } catch (err) {
      logDiagnostic("info", "series.scan_batch_skipped", "子目录不可读，已跳过", {
        folder: entry.name, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out.sort((a, b) => a.dramaTitle.localeCompare(b.dramaTitle, "zh-CN", { numeric: true }));
}

/**
 * 一键导出脱敏故障诊断包（自动剥离 API Key），便于真实用户反馈问题 10 秒定位。
 */
export function exportAppDiagnostics(
  targetDir?: string,
  appVersion = "1.1.0",
): ExportDiagnosticsResultDto {
  const env = getEnvironmentStatus(appVersion);
  const settings = getAppSettings();
  logDiagnostic("info", "diagnostics.export", "用户导出脱敏诊断日志包");
  return exportDiagnosticBundle({ targetDir, env, settings });
}

export async function fetchAiModelList(
  input?: FetchAiModelsInputDto,
): Promise<FetchAiModelsResultDto> {
  const settings = getAppSettings();
  const targetProfile = input?.vendor
    ? settings.vendorProfiles.find((p) => p.vendor === input.vendor)
    : undefined;
  const baseUrl = input?.baseUrl?.trim() || targetProfile?.baseUrl || settings.aiBaseUrl;
  const apiKey = input?.apiKey?.trim() || getRawApiKey(input?.vendor);
  return fetchAvailableAiModels({ baseUrl, apiKey });
}

export async function testAiProviderConnection(): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  visionSupported?: boolean | null;
  capability?: AiCapabilityKind;
}> {
  const settings = getAppSettings();
  const apiKey = getRawApiKey();
  if (!apiKey) {
    return { ok: false, latencyMs: 0, message: "尚未填写 API Key（不填也可使用离线本地排片）" };
  }
  if (!settings.aiBaseUrl || !settings.aiModel) {
    return { ok: false, latencyMs: 0, message: "请填写接口地址与模型名称" };
  }

  const modelInfo = classifyAiModel(settings.aiModel);
  const started = Date.now();
  try {
    const resp = await aiProbeEndpoint({
      url: `${settings.aiBaseUrl.replace(/\/+$/, "")}/chat/completions`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: settings.aiModel,
        max_tokens: 12,
        messages: [{ role: "user", content: "回复OK" }],
      }),
      timeoutMs: 20_000,
      maxRetries: 0,
    });
    const latencyMs = resp.latencyMs;
    if (!resp.ok) {
      return {
        ok: false,
        latencyMs,
        message: `连接失败 (HTTP ${resp.status}): ${resp.bodyText.slice(0, 120)}`,
      };
    }

    // Automatically probe whether this endpoint accepts image/vision frames!
    const probe = await probeModelVisionSupport({
      baseUrl: settings.aiBaseUrl,
      apiKey,
      model: settings.aiModel,
    });
    saveAppSettings({ aiVisionVerified: probe.visionSupported });

    return {
      ok: true,
      latencyMs,
      visionSupported: probe.visionSupported,
      capability: modelInfo.capability,
      message: probe.visionSupported
        ? `连接正常（${latencyMs}ms · ${settings.aiModel}）· 实测支持视觉画面直看（可跳过 OCR）`
        : `连接正常（${latencyMs}ms · ${settings.aiModel}）· 文本模式（将启用两阶段深度剧情思考）`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `请求异常: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

