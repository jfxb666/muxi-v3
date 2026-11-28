// SPEC-03 machine half: build one fresh multi-timeline JianYing draft from real material,
// using the same code path as the app (capcut-cli compile per variant + multi-timeline assembler).
// Nothing is written except tmp-spec-03/ (staging) and the new draft folder in the draft library.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(".");
const CLI = path.join(ROOT, "node_modules", "capcut-cli", "dist", "index.js");
const SEED = path.join(ROOT, "tmp-spec-03", "seed");
const STAGE = path.join(ROOT, "tmp-spec-03", "stage");
const OVERLAY = path.join(ROOT, "tmp-spec-03", "template-overlay.png");
const MATERIAL = "D:/原素材/0910/我在侯府当甩手掌柜";
const DRAFT_LIB = "C:/Users/Administrator/AppData/Local/JianyingPro/User Data/Projects/com.lveditor.draft";
const DRAFT_NAME = "MUXI-ACC-20261128-v1";
const DRAFT_PATH = path.join(DRAFT_LIB, DRAFT_NAME);
const OUTRO = { file: "12.mp4", startMs: 70000, durationMs: 4500 };

const clip = (file, startMs, endMs) => ({ sourcePath: path.join(MATERIAL, file), startMs, endMs });
const variants = [
  {
    id: "v1",
    timelineName: "变体01 侯府开场爆点",
    segments: [clip("1.mp4", 6000, 18000), clip("1.mp4", 30000, 42000), clip("2.mp4", 3000, 15000), clip("2.mp4", 40000, 52000)],
  },
  {
    id: "v2",
    timelineName: "变体02 反打悬念钩",
    segments: [clip("3.mp4", 5000, 17000), clip("3.mp4", 22000, 34000), clip("5.mp4", 8000, 20000), clip("5.mp4", 35000, 47000)],
  },
  {
    id: "v3",
    timelineName: "变体03 身份揭晓",
    segments: [clip("8.mp4", 4000, 16000), clip("8.mp4", 20000, 32000), clip("10.mp4", 6000, 18000), clip("10.mp4", 30000, 42000)],
  },
];

function runCli(args) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [CLI, ...args], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    proc.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function buildSpec(variant) {
  const width = 1080;
  const height = 1920;
  const fps = 30;
  let cursorMs = 0;
  const items = variant.segments.map((segment) => {
    const durationMs = segment.endMs - segment.startMs;
    const item = {
      path: segment.sourcePath,
      start: cursorMs / 1000,
      duration: durationMs / 1000,
      sourceStart: segment.startMs / 1000,
      type: "video",
    };
    cursorMs += durationMs;
    return item;
  });
  const outroStartMs = cursorMs;
  const tracks = [{ type: "video", name: `MUXI 主视频轨 · ${variant.timelineName}`, items }];
  tracks.push({
    type: "video",
    name: `MUXI 片尾 · ${variant.timelineName}`,
    items: [{
      path: path.join(MATERIAL, OUTRO.file),
      start: outroStartMs / 1000,
      duration: OUTRO.durationMs / 1000,
      sourceStart: OUTRO.startMs / 1000,
      type: "video",
    }],
  });
  tracks.push({
    type: "video",
    name: `MUXI 模板 · ${variant.timelineName}`,
    items: [{ path: OVERLAY, start: 0, duration: (outroStartMs + OUTRO.durationMs) / 1000, sourceStart: 0, type: "photo" }],
  });
  return { name: `${DRAFT_NAME}-${variant.id}`, width, height, fps, tracks };
}

async function main() {
  const exists = await fs.stat(DRAFT_PATH).then(() => true).catch(() => false);
  if (exists) throw new Error(`目标草稿已存在，拒绝覆盖：${DRAFT_PATH}`);
  await fs.rm(STAGE, { recursive: true, force: true });
  await fs.mkdir(STAGE, { recursive: true });

  const stageDirs = [];
  const compileLogs = [];
  for (const [index, variant] of variants.entries()) {
    const spec = buildSpec(variant);
    const specPath = path.join(STAGE, `${variant.id}.json`);
    await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");
    const stageDir = path.join(STAGE, `variant-${index + 1}`);
    // --force-write: capcut-cli refuses every mutating write for JianYing >= 6.0 (encrypted-draft
    // era). The product path (jianying-adapter.ts:450) honours that guard and therefore refuses to
    // export on this machine at all; this probe writes anyway, which is exactly what the report has
    // to say out loud. The earlier 11.8 spike proved the app accepts such a folder and re-encrypts it.
    const result = await runCli(["compile", specPath, "--out", stageDir, "--template", SEED, "--jianying", "--force-write"]);
    if (result.status !== 0) throw new Error(`compile 失败（${variant.id}，status=${result.status}）：${result.stderr.slice(-1200)}`);
    const parsed = JSON.parse(result.stdout);
    if (!parsed.ok) throw new Error(`compile 返回 ok=false：${result.stdout.slice(0, 600)}`);
    // JianYing 11.8 era: capcut-cli writes draft_info.json as the primary document and never
    // creates draft_content.json. The assembler only reads draft_content.json (line 300), so the
    // probe mirrors it here; production code has no such fallback (see the report finding).
    await fs.copyFile(path.join(stageDir, "draft_info.json"), path.join(stageDir, "draft_content.json"));
    compileLogs.push({ variant: variant.id, status: result.status, tracks: parsed.tracks, segments: parsed.segments, duration_us: parsed.duration_us, warnings: parsed.warnings ?? [] });
    stageDirs.push(stageDir);
  }

  const assembler = await import(pathToFileURL(path.join(ROOT, "src/main/workflows/short-drama-batch/multi-timeline-assembler.ts")).href);
  const assembly = await assembler.assembleMultiTimelineDraft({
    stageDraftPaths: stageDirs,
    outDir: DRAFT_PATH,
    names: variants.map((variant) => variant.timelineName),
    metaFromDraftPath: stageDirs[0],
    mediaRelocation: { sourceDirs: stageDirs },
  });
  const checks = await assembler.validateMultiTimelineDraft(DRAFT_PATH);
  const lint = await runCli(["lint", DRAFT_PATH, "--no-probe"]);
  const version = await runCli(["version", DRAFT_PATH]);
  const projects = await runCli(["projects", DRAFT_NAME, "--drafts", DRAFT_LIB]);

  const report = {
    draftName: DRAFT_NAME,
    draftPath: DRAFT_PATH,
    mainTimelineId: assembly.mainTimelineId,
    timelines: assembly.timelines,
    mediaCopyBytes: assembly.mediaCopyBytes,
    assembleChecks: assembly.checks,
    validateChecks: checks,
    compile: compileLogs,
    lint: { status: lint.status, stdout: lint.stdout.slice(0, 4000), stderr: lint.stderr.slice(0, 2000) },
    version: { status: version.status, stdout: version.stdout.slice(0, 4000) },
    projects: { status: projects.status, stdout: projects.stdout.slice(0, 4000), stderr: projects.stderr.slice(0, 1000) },
  };
  await fs.writeFile(path.join(ROOT, "tmp-spec-03", "result.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({
    draftPath: report.draftPath,
    mainTimelineId: report.mainTimelineId,
    timelines: report.timelines,
    mediaCopyBytes: report.mediaCopyBytes,
    validateFailed: checks.filter((check) => !check.passed),
    lintStatus: lint.status,
    projectsStatus: projects.status,
  }, null, 2));
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exit(1);
});
