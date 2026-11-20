import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const qaModulePath = path.join(root, "dist", "main", "media", "qa.js");
const ffmpegModulePath = path.join(root, "dist", "main", "media", "ffmpeg.js");

if (!fs.existsSync(qaModulePath) || !fs.existsSync(ffmpegModulePath)) {
  console.error("缺少 dist 构建产物，请先运行 npm run build（或直接运行 npm run media:regression）");
  process.exit(1);
}

const { runQaChecks } = require(qaModulePath);
const { ffprobeMedia, resolveFfmpegPath } = require(ffmpegModulePath);

const outputDir = path.join(root, "test-media", "regression");
if (process.argv.includes("--fresh") && fs.existsSync(outputDir)) {
  fs.rmSync(outputDir, { recursive: true, force: true });
}
fs.mkdirSync(outputDir, { recursive: true });

function runFfmpeg(args) {
  const result = spawnSync(resolveFfmpegPath(), ["-y", "-v", "error", ...args], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 180000,
  });
  if (result.error) throw new Error(`FFmpeg 启动失败: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`FFmpeg 退出码 ${result.status}: ${(result.stderr || "").slice(-800)}`);
}

function makeColorVideo(name, { size, seconds, fps, color, audio = false, frequency = 440 }) {
  const output = path.join(outputDir, name);
  const args = ["-f", "lavfi", "-i", `color=c=${color}:s=${size}:d=${seconds}:r=${fps}`];
  if (audio) {
    args.push("-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=${seconds}:sample_rate=48000`);
  }
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p");
  if (audio) args.push("-c:a", "aac", "-shortest");
  args.push(output);
  runFfmpeg(args);
  return output;
}

function makeTruncatedSample() {
  const valid = makeColorVideo("corrupt-source.mp4", { size: "320x240", seconds: 2, fps: 25, color: "0x336699" });
  const corrupt = path.join(outputDir, "corrupt-truncated.mp4");
  fs.writeFileSync(corrupt, fs.readFileSync(valid).subarray(0, 1024));
  fs.unlinkSync(valid);
  return corrupt;
}

function makeMultiAudioVideo() {
  const output = path.join(outputDir, "multi-audio.mp4");
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x0f3460:s=320x180:d=3:r=25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000",
    "-f", "lavfi", "-i", "sine=frequency=880:duration=3:sample_rate=48000",
    "-map", "0:v", "-map", "1:a", "-map", "2:a",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    output,
  ]);
  return output;
}

function findFontFile() {
  const candidates = [
    "C:/Windows/Fonts/arial.ttf",
    "C:/Windows/Fonts/segoeui.ttf",
    "C:/Windows/Fonts/msyh.ttc",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function makeSubtitleVideo(name, yExpr, fontFile) {
  const output = path.join(outputDir, name);
  const escapedFont = fontFile.replace(/:/g, "\\:");
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=640x360:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000",
    "-vf",
    `drawtext=fontfile=${escapedFont}:text='MUXI SUBTITLE LINE':fontsize=26:fontcolor=white:x=(w-text_w)/2:y=${yExpr}`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    output,
  ]);
  return output;
}

function makeFlashVideo() {
  const output = path.join(outputDir, "flash-frame.mp4");
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x1a1a2e:s=320x180:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000",
    "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=white@1.0:t=fill:enable='eq(n,15)'",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    output,
  ]);
  return output;
}

function concatParts(name, parts) {
  const output = path.join(outputDir, name);
  const listPath = path.join(outputDir, `${name}.concat.txt`);
  fs.writeFileSync(listPath, parts.map((part) => `file '${path.resolve(part).replace(/\\/g, "/")}'`).join("\n"), "utf8");
  runFfmpeg(["-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", output]);
  fs.unlinkSync(listPath);
  return output;
}

function makeJoinSamples() {
  const first = makeColorVideo("join-part-a.mp4", { size: "320x180", seconds: 1.5, fps: 10, color: "0x9a9a9a", audio: true, frequency: 440 });
  const second = makeColorVideo("join-part-b.mp4", { size: "320x180", seconds: 1.5, fps: 10, color: "0x4a4a4a", audio: true, frequency: 660 });
  const blackPart = makeColorVideo("join-part-black.mp4", { size: "320x180", seconds: 0.3, fps: 10, color: "black", audio: true, frequency: 300 });
  const continuous = concatParts("join-continuous.mp4", [first, second]);
  const withGap = concatParts("join-black-gap.mp4", [first, blackPart, second]);
  return { continuous, withGap };
}

const expectedFps = 30000 / 1001;
const fontFile = findFontFile();
const joinSamples = makeJoinSamples();
const cases = [
  {
    name: "横屏有声 640×360 / 30fps / 6s",
    file: makeColorVideo("landscape-audio.mp4", { size: "640x360", seconds: 6, fps: 30, color: "0x1a1a2e", audio: true }),
    durationMs: 6000,
    width: 640,
    height: 360,
    fps: 30,
    hasAudio: true,
  },
  {
    name: "竖屏有声 360×640 / 25fps / 4s",
    file: makeColorVideo("portrait-audio.mp4", { size: "360x640", seconds: 4, fps: 25, color: "0x2d1b4e", audio: true }),
    durationMs: 4000,
    width: 360,
    height: 640,
    fps: 25,
    hasAudio: true,
  },
  {
    name: "无音轨 480×270 / 24fps / 4s",
    file: makeColorVideo("no-audio.mp4", { size: "480x270", seconds: 4, fps: 24, color: "0x0f3460" }),
    durationMs: 4000,
    width: 480,
    height: 270,
    fps: 24,
    hasAudio: false,
  },
  {
    name: "非整数帧率 29.97fps / 3s",
    file: makeColorVideo("fps-2997.mp4", { size: "320x240", seconds: 3, fps: "30000/1001", color: "0x533483" }),
    durationMs: 3000,
    width: 320,
    height: 240,
    fps: expectedFps,
    hasAudio: false,
  },
  {
    name: "长视频 320×180 / 15fps / 30s",
    file: makeColorVideo("long-30s.mp4", { size: "320x180", seconds: 30, fps: 15, color: "0x1f4068", audio: true }),
    durationMs: 30000,
    width: 320,
    height: 180,
    fps: 15,
    hasAudio: true,
  },
  {
    name: "损坏截断文件",
    file: makeTruncatedSample(),
    expectProbeFailure: true,
  },
  {
    name: "多音轨 320×180 / 25fps / 3s",
    file: makeMultiAudioVideo(),
    durationMs: 3000,
    width: 320,
    height: 180,
    fps: 25,
    hasAudio: true,
  },
  {
    name: "连续拼接 2 段 / 3s（衔接应通过）",
    file: joinSamples.continuous,
    durationMs: 3000,
    width: 320,
    height: 180,
    fps: 10,
    hasAudio: true,
    expectedCutsMs: [1500],
    fpsTolerance: 0.5,
    expectCheckStatus: { join_integrity: "passed", shot_continuity: "passed" },
  },
  {
    name: "拼接处 0.3s 黑场（join_integrity 应阻断）",
    file: joinSamples.withGap,
    durationMs: 3300,
    width: 320,
    height: 180,
    fps: 10,
    hasAudio: true,
    expectedCutsMs: [1500, 1800],
    fpsTolerance: 0.5,
    expectedQaStatus: "failed",
    expectCheckStatus: { join_integrity: "failed" },
  },
  {
    name: "孤立闪帧（shot_continuity 应警告）",
    file: makeFlashVideo(),
    durationMs: 3000,
    width: 320,
    height: 180,
    fps: 10,
    hasAudio: true,
    expectedQaStatus: "warning",
    expectCheckStatus: { shot_continuity: "warning" },
  },
];

if (fontFile) {
  cases.push(
    {
      name: "字幕在安全区内（应通过）",
      file: makeSubtitleVideo("subtitle-safe.mp4", "h-90", fontFile),
      durationMs: 3000,
      width: 640,
      height: 360,
      fps: 10,
      hasAudio: true,
      expectCheckStatus: { subtitle_safe_margin: "passed" },
    },
    {
      name: "字幕贴底边（subtitle_safe_margin 应警告）",
      file: makeSubtitleVideo("subtitle-edge.mp4", "h-th", fontFile),
      durationMs: 3000,
      width: 640,
      height: 360,
      fps: 10,
      hasAudio: true,
      expectedQaStatus: "warning",
      expectCheckStatus: { subtitle_safe_margin: "warning" },
    },
  );
}

const failures = [];
const results = [];

for (const testCase of cases) {
  const probe = await ffprobeMedia(testCase.file).catch((err) => ({ error: err }));
  if (testCase.expectProbeFailure) {
    const qa = await runQaChecks({ outputPath: testCase.file, expectedDurationMs: 2000 });
    const ok = "error" in probe && qa.overallStatus === "failed" &&
      qa.checks.some((c) => c.checkId === "decodable" && c.status === "failed");
    results.push({ name: testCase.name, ok, probeFailed: "error" in probe, qaStatus: qa.overallStatus });
    if (!ok) failures.push(`${testCase.name}: 损坏文件未按预期失败`);
    continue;
  }

  const problems = [];
  if ("error" in probe) {
    problems.push(`probe 失败: ${probe.error.message}`);
  } else {
    if (probe.width !== testCase.width || probe.height !== testCase.height) {
      problems.push(`分辨率 ${probe.width}×${probe.height}，预期 ${testCase.width}×${testCase.height}`);
    }
    if (probe.fps === null || Math.abs(probe.fps - testCase.fps) > (testCase.fpsTolerance ?? 0.05)) {
      problems.push(`帧率 ${probe.fps}，预期 ${testCase.fps}`);
    }
    if (probe.hasAudio !== testCase.hasAudio) {
      problems.push(`音轨 ${probe.hasAudio}，预期 ${testCase.hasAudio}`);
    }
    if (probe.durationMs === null || Math.abs(probe.durationMs - testCase.durationMs) > 600) {
      problems.push(`时长 ${probe.durationMs}ms，预期 ${testCase.durationMs}ms`);
    }
  }

  const qa = await runQaChecks({
    outputPath: testCase.file,
    expectedDurationMs: testCase.durationMs,
    requiresAudio: testCase.hasAudio,
    expectedCutsMs: testCase.expectedCutsMs,
  });
  const qaIds = qa.checks.map((c) => c.checkId);
  for (const required of ["black_frames", "audio_level", "silence"]) {
    if (testCase.hasAudio && !qaIds.includes(required)) problems.push(`缺少 QA 检查 ${required}`);
  }
  const expectedQaStatus = testCase.expectedQaStatus || "passed";
  if (qa.overallStatus !== expectedQaStatus) {
    problems.push(`QA 状态 ${qa.overallStatus}，预期 ${expectedQaStatus}: ${qa.checks.filter((c) => c.status !== "passed").map((c) => c.checkId).join(", ")}`);
  }
  for (const [checkId, expectedStatus] of Object.entries(testCase.expectCheckStatus || {})) {
    const check = qa.checks.find((c) => c.checkId === checkId);
    if (!check) {
      problems.push(`缺少 QA 检查 ${checkId}`);
    } else if (check.status !== expectedStatus) {
      problems.push(`QA 检查 ${checkId} 状态 ${check.status}，预期 ${expectedStatus}（${check.observedValue}）`);
    }
  }

  const ok = problems.length === 0;
  results.push({
    name: testCase.name,
    ok,
    probe: "error" in probe ? null : { width: probe.width, height: probe.height, fps: probe.fps, durationMs: probe.durationMs, hasAudio: probe.hasAudio },
    qaStatus: qa.overallStatus,
    problems,
  });
  if (!ok) failures.push(`${testCase.name}: ${problems.join("; ")}`);
}

const black = makeColorVideo("black-3s.mp4", { size: "320x240", seconds: 3, fps: 25, color: "black" });
const blackQa = await runQaChecks({ outputPath: black, expectedDurationMs: 3000 });
const blackCheck = blackQa.checks.find((c) => c.checkId === "black_frames");
const blackOk = blackQa.overallStatus === "failed" && blackCheck?.status === "failed";
results.push({ name: "纯黑 3s 应被阻断", ok: blackOk, qaStatus: blackQa.overallStatus, observed: blackCheck?.observedValue });
if (!blackOk) failures.push("纯黑 3s 未被 black_frames 阻断");

console.log(JSON.stringify({ outputDir, ok: failures.length === 0, results, failures }, null, 2));
if (failures.length > 0) process.exit(1);
