import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "../media/ffmpeg";
import { createProject } from "./project-service";
import { importAsset } from "./asset-service";
import { createClip } from "./clip-service";

const execFileAsync = promisify(execFile);

const SAMPLE_SECONDS = 12;

function sampleArgs(outputPath: string): string[] {
  return [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=640x360:d=4:r=25",
    "-f", "lavfi", "-i", "color=c=0x533483:s=640x360:d=4:r=25",
    "-f", "lavfi", "-i", "color=c=0x0f3460:s=640x360:d=4:r=25",
    "-f", "lavfi", "-i", `sine=frequency=330:duration=${SAMPLE_SECONDS}:sample_rate=48000`,
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-map", "3:a",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    outputPath,
  ];
}

export async function createSampleProject() {
  const folder = path.join(app.getPath("userData"), "samples", `sample-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const mediaPath = path.join(folder, "sample.mp4");

  await execFileAsync(resolveFfmpegPath(), sampleArgs(mediaPath), {
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  if (!fs.existsSync(mediaPath) || fs.statSync(mediaPath).size === 0) {
    throw new Error("样例视频生成失败");
  }

  const project = createProject({
    name: `样例项目 ${new Date().toISOString().slice(0, 10)}`,
    rootPath: folder,
    rightsConfirmed: true,
    rightsScope: "内置样例素材（FFmpeg 生成，无第三方版权）",
  });
  if (!project) throw new Error("样例项目创建失败");
  const asset = await importAsset({ projectId: project.id, filePath: mediaPath });
  if (!asset) throw new Error("样例素材导入失败");
  const durationMs = (asset as { duration_ms: number | null }).duration_ms ?? SAMPLE_SECONDS * 1000;
  const segment = Math.floor(durationMs / 3);
  const clips = [
    createClip({ projectId: project.id, assetId: asset.id, name: "开场", startMs: 0, endMs: segment }),
    createClip({ projectId: project.id, assetId: asset.id, name: "中段", startMs: segment, endMs: segment * 2 }),
    createClip({ projectId: project.id, assetId: asset.id, name: "收尾", startMs: segment * 2, endMs: durationMs }),
  ];

  return { project, asset, clips };
}
