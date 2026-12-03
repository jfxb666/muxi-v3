import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSystemHealth, type SystemHealth } from "./diagnostics-service";

export type CheckLevel = "required" | "optional";

export interface EnvironmentCheckItem {
  id: string;
  label: string;
  level: CheckLevel;
  available: boolean;
  detail: string | null;
  guidance: string | null;
}

export interface EnvironmentCheckReport {
  generatedAt: string;
  platform: string;
  items: EnvironmentCheckItem[];
  requiredReady: boolean;
}

/**
 * 剪映草稿库根目录。运行时从 LOCALAPPDATA 推导，不写死任何用户名。
 * MUXI_JIANYING_DRAFT_DIR 仅作为显式覆盖，便于非标准安装位置。
 */
export function resolveJianyingDraftDir(): string {
  const override = process.env.MUXI_JIANYING_DRAFT_DIR?.trim();
  if (override) return path.resolve(override);
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData) return "";
  return path.join(localAppData, "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
}

/**
 * 只读探测剪映版本：从 %LOCALAPPDATA%/JianyingPro 下的版本标记文件推断，
 * 不执行剪映、不读注册表写入、不调用 register --apply。
 */
export function resolveJianyingVersion(draftDir = resolveJianyingDraftDir()): string | null {
  if (!draftDir) return null;
  // com.lveditor.draft → Projects → User Data → JianyingPro（安装/数据根目录）
  const appRoot = path.resolve(draftDir, "..", "..", "..");
  const candidates = [
    path.join(appRoot, "version.txt"),
    path.join(appRoot, "app-version.txt"),
    path.join(appRoot, "Apps", "version.txt"),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
      const value = fs.readFileSync(candidate, "utf8").trim();
      const match = value.match(/\d+\.\d+(?:\.\d+)?/);
      if (match) return match[0];
    } catch {
      // 探测失败时如实返回 null，不猜测版本。
    }
  }
  return null;
}

function versionBoundaryGuidance(version: string | null): string | null {
  if (!version) return null;
  const parts = version.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  if (major < 6) return null;
  return `检测到剪映 ${version}。该版本草稿可能被加密，产品内导出会被版本守卫拒绝；当前策略为"暂不导出"，草稿交付请在剪映中完成。不要覆盖已加密的草稿。`;
}

function jianyingCheck(): EnvironmentCheckItem {
  const draftDir = resolveJianyingDraftDir();
  if (!draftDir) {
    return {
      id: "jianying",
      label: "剪映草稿库",
      level: "optional",
      available: false,
      detail: null,
      guidance: "未定位到本机草稿库。安装剪映后重启应用；若使用非标准位置，可设置 MUXI_JIANYING_DRAFT_DIR 指向草稿库目录。",
    };
  }
  if (!fs.existsSync(draftDir)) {
    return {
      id: "jianying",
      label: "剪映草稿库",
      level: "optional",
      available: false,
      detail: null,
      guidance: "尚未找到剪映草稿库。请先在本机安装并启动一次剪映，再点“重新检测”；草稿交付功能需要它。",
    };
  }
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(draftDir).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    return {
      id: "jianying",
      label: "剪映草稿库",
      level: "optional",
      available: false,
      detail: null,
      guidance: "草稿库路径存在但不是文件夹。请检查 MUXI_JIANYING_DRAFT_DIR 是否指向正确的草稿库目录。",
    };
  }
  const version = resolveJianyingVersion(draftDir);
  return {
    id: "jianying",
    label: "剪映草稿库",
    level: "optional",
    available: true,
    detail: version ? `草稿库已找到 · 剪映 ${version}` : path.basename(draftDir),
    guidance: versionBoundaryGuidance(version),
  };
}

function toolItem(
  id: string,
  label: string,
  level: CheckLevel,
  tool: { available: boolean; version: string | null },
  guidance: string
): EnvironmentCheckItem {
  return {
    id,
    label,
    level,
    available: tool.available,
    detail: tool.available ? tool.version : null,
    guidance: tool.available ? null : guidance,
  };
}

export async function getEnvironmentCheck(): Promise<EnvironmentCheckReport> {
  const health: SystemHealth = await getSystemHealth();
  const items: EnvironmentCheckItem[] = [
    toolItem(
      "ffmpeg",
      "FFmpeg",
      "required",
      health.ffmpeg,
      "未找到 FFmpeg。请安装后重启应用；安装版通常已内置。也可设置 MUXI_FFMPEG_PATH 指向 ffmpeg 可执行文件。"
    ),
    toolItem(
      "ffprobe",
      "FFprobe",
      "required",
      health.ffprobe,
      "未找到 FFprobe。请安装后重启应用；安装版通常已内置。也可设置 MUXI_FFPROBE_PATH 指向 ffprobe 可执行文件。"
    ),
    toolItem(
      "whisper",
      "本地 ASR（Whisper）",
      "optional",
      health.whisper,
      "本地转写未就绪。需要 AI 读取对白时，运行 npm run setup:whisper 后重启应用；不影响手工剪辑。"
    ),
    jianyingCheck(),
  ];

  return {
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    items,
    requiredReady: items.filter((item) => item.level === "required").every((item) => item.available),
  };
}

/** 供测试与诊断使用：列出实际探测路径，不暴露用户名。 */
export function describeEnvironmentPaths(): { draftDir: string; home: string } {
  return { draftDir: resolveJianyingDraftDir(), home: os.homedir() };
}
