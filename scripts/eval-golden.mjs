import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const {
  buildVerifiedSplicePoints,
  analyzeMashupSourcesDeep,
  compute10HzEnergyVector,
} = require(path.join(ROOT, "dist", "main", "duanju", "mashup-analyzer.js"));
const {
  computeDramaFingerprint,
  loadCachedAudioIndex,
  loadCachedSubtitles,
} = require(path.join(ROOT, "dist", "main", "duanju", "analysis-cache.js"));
const { getAppStoreDb, setStoreDataDirForTests } = require(path.join(ROOT, "dist", "main", "storage", "app-store.js"));
const { planMashupClips } = require(path.join(ROOT, "dist", "main", "duanju", "mashup-planner.js"));
const {
  auditAndRepairMashupClips,
  auditAndRepairSeriesRows,
} = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "clip-quality-oracle.js",
));
const { planWithLocalRules, validateCutPlan } = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "cut-planner.js",
));
const { buildDramaAudioIndex, buildSentenceAnchors } = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "audio-envelope.js",
));
const { inspectDramaInputs } = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "timeline-probe.js",
));
const { runWithAiTelemetry } = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "ai-telemetry.js",
));
const { getActiveAiRuntimeSummary } = require(path.join(
  ROOT,
  "dist",
  "main",
  "duanju",
  "ai-provider-registry.js",
));

const PORTABLE_FIXTURE_PATH = path.join(ROOT, "golden", "fixtures", "portable-mashup-cases.json");
const PORTABLE_SERIES_FIXTURE_PATH = path.join(ROOT, "golden", "fixtures", "portable-series-cases.json");
const LABELS_PATH = path.join(ROOT, "golden", "labels.json");
const BASELINE_PATH = path.join(ROOT, "golden", "baseline-score.json");

const args = new Set(process.argv.slice(2));
const useReal = args.has("--real");
const writeBaseline = args.has("--write-baseline");
const compareAi = args.has("--compare-ai");
const simulateRegression = args.has("--simulate-regression");

function seededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

/**
 * Generates deterministic paired multi-source dialogue timelines + 10Hz audio energy vectors
 * so portable CI golden tests exercise the FULL RANSAC + 10Hz audio correlation + seam guard + oracle stack!
 */
function buildPortableCaseInputs(spec) {
  const rng = seededRng(spec.seed || 42);
  const baseDialogue = [
    "这笔十六亿遗产今天必须当场宣读，谁也不许离开会议室",
    "你以为拿走我妈留下的玉佩就能冒充林家大小姐吗",
    "别装了，昨晚你在医院走廊说的话全被监控录下来了",
    "律师马上就到，这份股权转让协议到底谁签的字",
    "三年来我忍你够久了，从今天起这栋房子归我管",
    "没想到最先背叛我的竟然是口口声声喊我姐姐的人",
    "把门关上，账本里的每一笔黑账今天全都要算清楚",
    "你现在跪下求饶已经晚了，董事会已经通过罢免案",
    "等等，他手机里那张照片怎么会出现在我抽屉里",
    "真相马上揭晓，原来当年换掉病历的人就在现场",
    "滚出去，你们林家的每一分钱我都嫌脏",
    "好戏才刚刚开始，今晚十二点前你们必须给出交代",
  ];

  // Shared canonical story envelope (10Hz) on canonical timeline [0..260s]
  const canonSteps = 2700;
  const canonVec = new Float32Array(canonSteps);
  for (let i = 0; i < canonSteps; i++) {
    const t = i / 10;
    const mod = t % 4.5;
    if (mod < 3.4) {
      const env = 0.08 + 0.14 * Math.abs(Math.sin(t * 2.3 + rng() * 0.4)) + 0.06 * Math.abs(Math.cos(t * 5.1));
      canonVec[i] = env;
    } else {
      canonVec[i] = 0.004 + rng() * 0.002;
    }
  }

  const sources = [];
  const subtitlesBySourceId = new Map();
  const audioIndex = [];
  const audioBySourceId = new Map();
  const energyVecsBySourceId = new Map();

  spec.sources.forEach((srcSpec, idx) => {
    const scale = srcSpec.speedScale || 1.0; // timeInSource = hookEnd + canonT / scale
    const hookEnd = srcSpec.hookEndSec;
    const bodyStart = hookEnd;
    const bodyEnd = srcSpec.durationSec - (srcSpec.extraTailSilenceSec > 0.8 ? 0 : 0.2);

    const srcObj = {
      id: srcSpec.id,
      fileName: `${srcSpec.id}_${spec.id}.mp4`,
      filePath: path.join(ROOT, "golden", "virtual", `${spec.id}_${srcSpec.id}.mp4`),
      fileSizeBytes: 25_000_000,
      durationSec: srcSpec.durationSec,
      width: srcSpec.width,
      height: srcSpec.height,
      fps: 30,
      bitrateKbps: 3600,
      hasAudio: true,
      loudnessLufs: srcSpec.loudnessLufs,
      truePeakDb: -1.0,
      isDuplicateOfId: null,
      activeCrop: null,
      effectiveOrientation: srcSpec.height >= srcSpec.width ? "portrait" : "landscape",
      qualityScore: srcSpec.qualityScore,
      qualityTier: srcSpec.qualityTier,
      hookEndSec: hookEnd,
      hookConfidence: 0.92,
      hasDistinctHook: true,
      hookText: idx === 0
        ? "病床立遗嘱十六亿，全场瞬间炸锅！"
        : "你竟然敢当众撕毁遗产协议，等着后悔吧！",
      ctaTrimStartSec: srcSpec.durationSec,
      ctaDetected: false,
      ctaText: "",
      bodyStartSec: bodyStart,
      bodyEndSec: bodyEnd,
      usableBodySec: Math.round((bodyEnd - bodyStart) * 100) / 100,
      isLongCompilation: srcSpec.durationSec >= 240,
      relativeSpeedRatio: scale,
      sceneCutTimes: [],
    };
    sources.push(srcObj);

    const subs = [];
    const runs = [];

    // Hook speech lines
    const hookLineText = idx === 0
      ? "病床立遗嘱十六亿，全场瞬间炸锅！"
      : "你竟然敢当众撕毁遗产协议，等着后悔吧！";
    subs.push({
      episodeNum: idx + 1,
      absStartSec: 0.4,
      absEndSec: Math.max(2.0, hookEnd - 0.5),
      text: hookLineText,
    });
    runs.push({
      episodeNum: idx + 1,
      absStartSec: 0.4,
      absEndSec: Math.max(2.0, hookEnd - 0.5),
      peakDb: -12,
    });

    // Optional cross-seam repeat trap right at body start
    let bodyCursorCanon = 0;
    if (srcSpec.injectHeadRepeat) {
      const repStart = bodyStart + 0.1;
      const repEnd = bodyStart + 2.4;
      subs.push({
        episodeNum: idx + 1,
        absStartSec: repStart,
        absEndSec: repEnd,
        text: idx === 0 ? "你竟然敢当众撕毁遗产协议，等着后悔吧！" : "病床立遗嘱十六亿，全场瞬间炸锅！",
      });
      runs.push({ episodeNum: idx + 1, absStartSec: repStart, absEndSec: repEnd, peakDb: -11 });
      bodyCursorCanon = 4.5;
    }

    // Body canonical dialogue lines every 4.5s
    let lineIdx = 0;
    for (let canonT = bodyCursorCanon; canonT < 255; canonT += 4.5) {
      const localStart = Math.round((bodyStart + canonT / scale) * 100) / 100;
      const localEnd = Math.round((bodyStart + (canonT + 3.4) / scale) * 100) / 100;
      if (localEnd > bodyEnd - (srcSpec.extraTailSilenceSec || 0.35)) break;

      if (
        srcSpec.injectLongCollapsedLineAt !== null &&
        Math.abs(localStart - srcSpec.injectLongCollapsedLineAt) < 4.5
      ) {
        // Inject a poisoned 12s merged Whisper span with a shifted quote
        subs.push({
          episodeNum: idx + 1,
          absStartSec: localStart,
          absEndSec: Math.min(bodyEnd - 1, localStart + 12.2),
          text: baseDialogue[(lineIdx + 3) % baseDialogue.length] + " " + baseDialogue[(lineIdx + 4) % baseDialogue.length],
        });
      } else {
        subs.push({
          episodeNum: idx + 1,
          absStartSec: localStart,
          absEndSec: localEnd,
          text: `${baseDialogue[lineIdx % baseDialogue.length]}（第${lineIdx + 1}回合）`,
        });
      }
      runs.push({
        episodeNum: idx + 1,
        absStartSec: localStart,
        absEndSec: localEnd,
        peakDb: -12,
      });
      lineIdx++;
    }

    subtitlesBySourceId.set(srcObj.id, subs);
    const epAudio = { episodeNum: idx + 1, noiseFloorDb: -34, runs };
    audioIndex.push(epAudio);
    audioBySourceId.set(srcObj.id, epAudio);

    // Build rescaled 10Hz energy vector matching canonVec
    const steps = Math.round(srcSpec.durationSec * 10);
    const vec = new Float32Array(steps);
    for (let s = 0; s < steps; s++) {
      const t = s / 10;
      if (t < bodyStart) {
        vec[s] = 0.1 + 0.08 * Math.abs(Math.sin(t * 3 + idx));
      } else {
        const canonIdx = Math.round((t - bodyStart) * scale * 10);
        vec[s] = canonIdx >= 0 && canonIdx < canonVec.length ? canonVec[canonIdx] : 0.004;
      }
    }
    energyVecsBySourceId.set(srcObj.id, vec);
  });

  return { sources, subtitlesBySourceId, audioIndex, audioBySourceId, energyVecsBySourceId };
}

function scorePlannedBatch(clips, validation, healthSummary) {
  const total = Math.max(1, clips.length);
  const spliceClips = clips.filter((c) => c.health?.checks.some((ch) => ch.gate === "splice_continuity"));
  const spliceOk = spliceClips.filter(
    (c) => c.health?.checks.find((ch) => ch.gate === "splice_continuity")?.status !== "blocked",
  ).length;
  const spliceScore = spliceClips.length > 0 ? (spliceOk / spliceClips.length) * 30 : 30;

  const seamOk = clips.filter(
    (c) => c.health?.checks.find((ch) => ch.gate === "seam_repeat")?.status !== "blocked",
  ).length;
  const seamScore = (seamOk / total) * 20;

  const durOk = clips.filter(
    (c) => c.health?.checks.find((ch) => ch.gate === "duration_bounds")?.status === "pass",
  ).length;
  const durScore = (durOk / total) * 20;

  const loudClips = clips.filter((c) => c.health?.checks.some((ch) => ch.gate === "loudness_jump"));
  const loudOk = loudClips.filter(
    (c) => c.health?.checks.find((ch) => ch.gate === "loudness_jump")?.status !== "blocked",
  ).length;
  const loudScore = loudClips.length > 0 ? (loudOk / loudClips.length) * 15 : 15;

  const uniqueRatio = Math.min(1, (validation.uniqueEndings ?? total) / total);
  const avgHealth = (healthSummary?.avgHealthScore ?? 100) / 100;
  const qualityScore = (uniqueRatio * 0.5 + avgHealth * 0.5) * 15;

  const composite = Math.round((spliceScore + seamScore + durScore + loudScore + qualityScore) * 10) / 10;
  return {
    composite,
    spliceScore: Math.round(spliceScore * 10) / 10,
    seamScore: Math.round(seamScore * 10) / 10,
    durScore: Math.round(durScore * 10) / 10,
    loudScore: Math.round(loudScore * 10) / 10,
    qualityScore: Math.round(qualityScore * 10) / 10,
    blockedCount: healthSummary?.blockedCount ?? 0,
    repairedCount: healthSummary?.repairedWarnCount ?? 0,
    readyCount: healthSummary?.readyCount ?? total,
  };
}

async function runPortableEval() {
  const fixture = JSON.parse(fs.readFileSync(PORTABLE_FIXTURE_PATH, "utf8"));
  const caseResults = [];

  for (const spec of fixture.cases) {
    const inputs = buildPortableCaseInputs(spec);
    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: inputs.sources,
      subtitlesBySourceId: inputs.subtitlesBySourceId,
      audioBySourceId: inputs.audioBySourceId,
      energyVecsBySourceId: inputs.energyVecsBySourceId,
    });

    const planned = await planMashupClips({
      dramaTitle: spec.dramaTitle,
      sources: inputs.sources,
      splicePoints,
      outros: [],
      audioIndex: inputs.audioIndex,
      subtitlesBySourceId: inputs.subtitlesBySourceId,
      energyVecsBySourceId: inputs.energyVecsBySourceId,
      checkVisualTail: false,
      clipCount: spec.clipCount,
      minDurationSec: spec.minDurationSec,
      maxDurationSec: spec.maxDurationSec,
      softMaxOverrunSec: 20,
      depthMode: "deep_remix",
      orientationMode: "auto_group",
      aiQualityMode: "fast_rules",
      splicePolicy: "smart_compatible",
      useAiRanking: false,
      enableTransitionWhoosh: true,
    });

    if (simulateRegression && planned.clips[0]) {
      // Deliberately inject a severe duration violation to verify regression gate exits non-zero
      planned.clips[0].segments[1].trimEndSec = planned.clips[0].segments[1].trimStartSec + 15;
      planned.clips[0].segments[1].durationSec = 15;
      await auditAndRepairMashupClips({
        clips: planned.clips,
        sources: inputs.sources,
        splicePoints,
        subtitlesBySourceId: inputs.subtitlesBySourceId,
        audioBySourceId: inputs.audioBySourceId,
        energyVecsBySourceId: inputs.energyVecsBySourceId,
        hardMinSec: spec.minDurationSec,
        softUpperSec: spec.maxDurationSec + 20,
        diffs: [],
        checkVisualTail: false,
      });
      planned.healthSummary = {
        ...planned.healthSummary,
        blockedCount: planned.clips.filter((c) => c.health?.status === "blocked").length,
        avgHealthScore: Math.round(
          planned.clips.reduce((acc, c) => acc + (c.health?.score ?? 100), 0) / Math.max(1, planned.clips.length),
        ),
      };
    }

    const metrics = scorePlannedBatch(planned.clips, planned.validation, planned.healthSummary);
    caseResults.push({
      id: spec.id,
      name: spec.name,
      clipCount: planned.clips.length,
      compatibleSplices: splicePoints.filter((s) => s.compatible).length,
      totalSplices: splicePoints.length,
      ...metrics,
    });
  }

  const avgScore =
    Math.round((caseResults.reduce((a, r) => a + r.composite, 0) / Math.max(1, caseResults.length)) * 10) / 10;
  const totalBlocked = caseResults.reduce((a, r) => a + r.blockedCount, 0);
  return { mode: "portable", avgScore, totalBlocked, cases: caseResults };
}

async function loadRealDramaAnalysis(drama) {
  // Fast path: reuse saved MashupPlanSessionDto.sources + cached dual subtitles + cached 20ms audio + real 10Hz PCM vectors!
  try {
    const db = getAppStoreDb();
    const row = db
      .prepare(
        "SELECT payload_json FROM plan_sessions WHERE workflow_kind = 'mashup' AND lower(episodes_dir) = lower(?) ORDER BY updated_at DESC LIMIT 1",
      )
      .get(drama.sourcesDir);
    if (row && row.payload_json) {
      const saved = JSON.parse(row.payload_json);
      const activeSources = (saved.sources || []).filter((s) => !s.isDuplicateOfId);
      if (activeSources.length > 0 && activeSources.every((s) => fs.existsSync(s.filePath))) {
        let absCursor = 0;
        const pseudoEps = activeSources.map((s, idx) => {
          const ep = {
            episodeNum: idx + 1,
            fileName: s.fileName,
            filePath: s.filePath,
            durationSec: s.durationSec,
            absStartSec: absCursor,
            width: s.width,
            height: s.height,
            fps: s.fps,
            hasAudio: s.hasAudio,
          };
          absCursor += s.durationSec;
          return ep;
        });
        const fpBase = computeDramaFingerprint(pseudoEps);
        const cachedSubs =
          loadCachedSubtitles(`mashup_dual_${fpBase}`) ?? loadCachedSubtitles(`mashup_${fpBase}`);
        const cachedAudio = loadCachedAudioIndex(`mashup_${fpBase}`);

        if (cachedSubs && cachedSubs.lines.length > 0 && cachedAudio && cachedAudio.length > 0) {
          const subtitlesBySourceId = new Map();
          const audioBySourceId = new Map();
          const localAudioIndex = [];
          const energyVecsBySourceId = new Map();

          for (let i = 0; i < activeSources.length; i++) {
            const src = activeSources[i];
            const ep = pseudoEps[i];
            subtitlesBySourceId.set(
              src.id,
              cachedSubs.lines
                .filter((l) => l.episodeNum === i + 1)
                .map((l) => ({
                  ...l,
                  absStartSec: Math.round(Math.max(0, l.absStartSec - ep.absStartSec) * 100) / 100,
                  absEndSec: Math.round(Math.max(0, l.absEndSec - ep.absStartSec) * 100) / 100,
                })),
            );
            const a = cachedAudio.find((x) => x.episodeNum === i + 1);
            const localA = a
              ? {
                  episodeNum: a.episodeNum,
                  noiseFloorDb: a.noiseFloorDb,
                  runs: a.runs.map((r) => ({
                    ...r,
                    absStartSec: Math.round(Math.max(0, r.absStartSec - ep.absStartSec) * 100) / 100,
                    absEndSec: Math.round(Math.max(0, r.absEndSec - ep.absStartSec) * 100) / 100,
                  })),
                }
              : { episodeNum: i + 1, noiseFloorDb: -34, runs: [] };
            localAudioIndex.push(localA);
            audioBySourceId.set(src.id, localA);
            const vec = await compute10HzEnergyVector(src.filePath, Math.min(900, src.durationSec));
            energyVecsBySourceId.set(src.id, vec);
          }

          const { splicePoints, pairSlopes } = buildVerifiedSplicePoints({
            activeSources,
            subtitlesBySourceId,
            audioBySourceId,
            energyVecsBySourceId,
          });
          const longestRef = [...activeSources].sort((x, y) => y.durationSec - x.durationSec)[0];
          if (longestRef) {
            longestRef.relativeSpeedRatio = 1.0;
            for (const s of activeSources) {
              if (s.id === longestRef.id) continue;
              const direct = pairSlopes.get(`${longestRef.id}|${s.id}`);
              if (direct) s.relativeSpeedRatio = direct;
            }
          }
          return {
            sources: saved.sources,
            splicePoints,
            audioIndex: localAudioIndex,
            subtitlesBySourceId,
            energyVecsBySourceId,
          };
        }
      }
    }
  } catch {
    // Fall back to full deep analysis below
  }

  return analyzeMashupSourcesDeep({
    sourcesDir: drama.sourcesDir,
    enableOutro: false,
    skipWhisper: false,
  });
}

async function runRealEval() {
  const labels = JSON.parse(fs.readFileSync(LABELS_PATH, "utf8"));
  // Point MUXI_USER_DATA_DIR to local Roaming AppData so cached subtitles & audio indexes are reused!
  if (!process.env.MUXI_USER_DATA_DIR && process.env.APPDATA) {
    process.env.MUXI_USER_DATA_DIR = path.join(process.env.APPDATA, "muxi-v3");
  }

  const caseResults = [];
  for (const drama of labels.dramas) {
    if (!fs.existsSync(drama.sourcesDir)) {
      console.warn(`[SKIP] Missing real drama folder: ${drama.sourcesDir}`);
      continue;
    }
    const t0 = Date.now();
    const analysis = await loadRealDramaAnalysis(drama);

    const runMode = async (aiMode) => {
      const planned = await planMashupClips({
        dramaTitle: drama.dramaTitle,
        sources: analysis.sources.map((s) => ({ ...s })),
        splicePoints: analysis.splicePoints,
        outros: [],
        audioIndex: analysis.audioIndex,
        subtitlesBySourceId: analysis.subtitlesBySourceId,
        energyVecsBySourceId: analysis.energyVecsBySourceId,
        checkVisualTail: true,
        clipCount: drama.clipCount || 10,
        minDurationSec: drama.minDurationSec || 120,
        maxDurationSec: drama.maxDurationSec || 240,
        softMaxOverrunSec: 20,
        depthMode: "deep_remix",
        orientationMode: "auto_group",
        aiQualityMode: aiMode,
        splicePolicy: "smart_compatible",
        useAiRanking: aiMode !== "fast_rules",
        enableTransitionWhoosh: true,
      });
      return {
        planned,
        metrics: scorePlannedBatch(planned.clips, planned.validation, planned.healthSummary),
      };
    };

    const localRes = await runMode("fast_rules");
    let aiCompare = null;
    if (compareAi) {
      const rtAi = getActiveAiRuntimeSummary();
      if (!rtAi.configured) {
        aiCompare = {
          skippedReason: "当前本机未配置可用云端 AI Key，已跳过云端对比",
        };
      } else {
        const tAi = Date.now();
        const { result: aiRes, telemetry } = await runWithAiTelemetry(() => runMode("director_deep"));
        aiCompare = {
          plannerUsed: aiRes.planned.plannerUsed,
          aiModelUsed: aiRes.planned.aiModelUsed,
          aiScore: aiRes.metrics.composite,
          deltaVsLocal: Math.round((aiRes.metrics.composite - localRes.metrics.composite) * 10) / 10,
          aiReadyCount: aiRes.metrics.readyCount,
          localReadyCount: localRes.metrics.readyCount,
          aiDirectorAvg: aiRes.planned.validation.avgDirectorQualityScore ?? 0,
          localDirectorAvg: localRes.planned.validation.avgDirectorQualityScore ?? 0,
          calls: telemetry.calls,
          succeeded: telemetry.succeeded,
          totalTokens: telemetry.totalTokens,
          elapsedSec: Math.round((Date.now() - tAi) / 100) / 10,
          aiDegradedReason: aiRes.planned.aiDegradedReason,
        };
      }
    }

    // Check human bad-clip recall when labels are filled
    const badLabels = (drama.clipLabels || []).filter((l) => l.verdict === "bad");
    let humanBadDetected = 0;
    for (const bl of badLabels) {
      const c = localRes.planned.clips.find((x) => x.no === bl.clipNo);
      if (c && c.health && c.health.status !== "pass") humanBadDetected++;
    }

    const blockedDetails = localRes.planned.clips
      .filter((c) => c.health?.status === "blocked")
      .map((c) => `#${c.no}(${(c.health?.blockedReasons || []).join("; ")})`);
    const repairedDetails = localRes.planned.clips
      .filter((c) => c.health?.status === "repaired_warn")
      .map((c) => `#${c.no}(${(c.health?.warnings || []).join("; ")})`);

    caseResults.push({
      id: drama.id,
      name: drama.dramaTitle,
      elapsedSec: Math.round((Date.now() - t0) / 100) / 10,
      clipCount: localRes.planned.clips.length,
      compatibleSplices: analysis.splicePoints.filter((s) => s.compatible).length,
      totalSplices: analysis.splicePoints.length,
      humanVerdict: drama.verdict,
      humanBadCount: badLabels.length,
      humanBadDetected,
      blockedDetails,
      repairedDetails,
      ...localRes.metrics,
      ...(aiCompare ? { aiCompare } : {}),
    });
  }

  if (caseResults.length === 0) {
    throw new Error("No real drama folders found in golden/labels.json");
  }
  const avgScore =
    Math.round((caseResults.reduce((a, r) => a + r.composite, 0) / caseResults.length) * 10) / 10;
  const totalBlocked = caseResults.reduce((a, r) => a + r.blockedCount, 0);
  return { mode: "real", avgScore, totalBlocked, cases: caseResults };
}

function buildPortableSeriesInputs(spec) {
  const episodes = [];
  const anchors = [];
  const sampleLines = [
    "这笔十六亿遗产今天当场宣读，谁敢动她一根手指试试！",
    "你以为冒充林家大小姐就能瞒天过海吗？监控早就拍下来了！",
    "签下这份离婚协议，明天我让你知道什么是真正的绝望。",
    "等等！当年换掉病历的真凶，就在今天这间会议室里！",
    "三年来我忍你够久了，现在轮到你们林家跪下来求我！",
    "律师立刻宣布第二份遗嘱，好戏才刚刚开始！",
  ];

  let absCursor = 0;
  let ancIdx = 0;
  for (let epNum = 1; epNum <= spec.episodeCount; epNum++) {
    const dur = spec.episodeDurationSec;
    episodes.push({
      episodeNum: epNum,
      fileName: `${epNum}.mp4`,
      filePath: path.join(ROOT, "golden", "virtual", `${spec.id}_ep${epNum}.mp4`),
      durationSec: dur,
      absStartSec: absCursor,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    });

    for (let localT = 2.5; localT < dur - 5.5; localT += 6.2) {
      ancIdx++;
      const injectLong =
        spec.injectLongTailSilenceEvery > 0 && ancIdx % spec.injectLongTailSilenceEvery === 0;
      const postSil = injectLong ? 1.85 : (spec.defaultPostSilenceSec || 0.45);
      const absStart = Math.round((absCursor + localT) * 100) / 100;
      const absEnd = Math.round((absStart + 3.6) * 100) / 100;
      anchors.push({
        id: `anc_${epNum}_${ancIdx}`,
        episodeNum: epNum,
        absStartSec: absStart,
        absEndSec: absEnd,
        postSilenceSec: postSil,
        nextVoiceAbsSec: Math.round((absEnd + postSil) * 100) / 100,
        text: `${sampleLines[ancIdx % sampleLines.length]}（E${epNum}-${ancIdx}）`,
        hookScore: 7.4 + ((ancIdx * 7) % 24) / 10,
        cliffhangerScore: 7.2 + ((ancIdx * 11) % 26) / 10,
      });
    }
    absCursor += dur;
  }

  return { episodes, anchors, totalDurationSec: absCursor };
}

function scoreSeriesBatch(rows, validation, healthSummary) {
  const total = Math.max(1, rows.length);
  const audioOk = rows.filter(
    (r) => r.health?.checks.find((ch) => ch.gate === "audio_cut_clean")?.status !== "blocked",
  ).length;
  const audioScore = (audioOk / total) * 30;

  const tailOk = rows.filter(
    (r) => r.health?.checks.find((ch) => ch.gate === "tail_silence_black")?.status !== "blocked",
  ).length;
  const tailScore = (tailOk / total) * 20;

  const durOk = rows.filter(
    (r) => r.health?.checks.find((ch) => ch.gate === "duration_bounds")?.status === "pass",
  ).length;
  const durScore = (durOk / total) * 25;

  const uniqueEndRatio = Math.min(1, (validation.uniqueEndings ?? total) / total);
  const openReuseOk = (validation.maxOpeningReuse ?? 1) <= 2 ? 1 : 0.6;
  const avgHealth = (healthSummary?.avgHealthScore ?? 100) / 100;
  const structureScore = (uniqueEndRatio * 0.45 + openReuseOk * 0.2 + avgHealth * 0.35) * 25;

  const composite = Math.round((audioScore + tailScore + durScore + structureScore) * 10) / 10;
  return {
    composite,
    blockedCount: healthSummary?.blockedCount ?? 0,
    repairedCount: healthSummary?.repairedWarnCount ?? 0,
    readyCount: healthSummary?.readyCount ?? total,
  };
}

async function runPortableSeriesEval() {
  if (!fs.existsSync(PORTABLE_SERIES_FIXTURE_PATH)) {
    return { avgScore: 100, totalBlocked: 0, cases: [] };
  }
  const fixture = JSON.parse(fs.readFileSync(PORTABLE_SERIES_FIXTURE_PATH, "utf8"));
  const caseResults = [];

  for (const spec of fixture.cases) {
    const { episodes, anchors, totalDurationSec } = buildPortableSeriesInputs(spec);
    const config = {
      clipCount: spec.clipCount,
      minDurationSec: spec.minDurationSec,
      maxDurationSec: spec.maxDurationSec,
      pacingStrategy: spec.pacingStrategy || "balanced",
    };
    const rows = planWithLocalRules({
      episodes,
      outros: [],
      anchors,
      totalDurationSec,
      config,
    });

    if (simulateRegression && rows[0]) {
      rows[0].endAbsSec = rows[0].startAbsSec + 25;
      rows[0].bodyDurationSec = 25;
      rows[0].totalDurationSec = 25;
    }

    const audited = await auditAndRepairSeriesRows({
      rows,
      episodes,
      audioIndex: [],
      minTotalSec: spec.minDurationSec,
      maxTotalSec: spec.maxDurationSec,
      diffs: [],
      checkVisualTail: false,
    });
    const validation = validateCutPlan(audited.rows, config, totalDurationSec);
    const metrics = scoreSeriesBatch(audited.rows, validation, audited.summary);
    caseResults.push({
      id: spec.id,
      name: spec.name,
      clipCount: audited.rows.length,
      uniqueEndings: validation.uniqueEndings,
      ...metrics,
    });
  }

  const avgScore =
    Math.round((caseResults.reduce((a, r) => a + r.composite, 0) / Math.max(1, caseResults.length)) * 10) / 10;
  const totalBlocked = caseResults.reduce((a, r) => a + r.blockedCount, 0);
  return { avgScore, totalBlocked, cases: caseResults };
}

async function runRealSeriesEval(labels) {
  const seriesList = labels.seriesDramas || [];
  const caseResults = [];

  for (const drama of seriesList) {
    if (!drama.episodesDir || !fs.existsSync(drama.episodesDir)) {
      console.warn(`[SKIP] Missing real series folder: ${drama.episodesDir}`);
      continue;
    }
    const t0 = Date.now();
    const inspection = await inspectDramaInputs({ episodesDir: drama.episodesDir });
    if (!inspection.episodes || inspection.episodes.length < 2) continue;

    const fp = computeDramaFingerprint(inspection.episodes);
    let audioIndex = loadCachedAudioIndex(fp);
    if (!audioIndex || audioIndex.length !== inspection.episodes.length) {
      audioIndex = await buildDramaAudioIndex({ episodes: inspection.episodes });
    }
    const cachedSubs = loadCachedSubtitles(fp);
    const anchors = buildSentenceAnchors({
      episodes: inspection.episodes,
      audioIndex,
      subtitles: cachedSubs?.lines ?? [],
    });
    const config = {
      clipCount: drama.clipCount || 10,
      minDurationSec: drama.minDurationSec || 120,
      maxDurationSec: drama.maxDurationSec || 240,
      pacingStrategy: "balanced",
    };
    const rows = planWithLocalRules({
      episodes: inspection.episodes,
      outros: [],
      anchors,
      totalDurationSec: inspection.totalDurationSec,
      config,
    });
    const audited = await auditAndRepairSeriesRows({
      rows,
      episodes: inspection.episodes,
      audioIndex,
      minTotalSec: config.minDurationSec,
      maxTotalSec: config.maxDurationSec,
      diffs: [],
      checkVisualTail: true,
    });
    const validation = validateCutPlan(audited.rows, config, inspection.totalDurationSec);
    const metrics = scoreSeriesBatch(audited.rows, validation, audited.summary);
    caseResults.push({
      id: drama.id,
      name: drama.dramaTitle,
      elapsedSec: Math.round((Date.now() - t0) / 100) / 10,
      clipCount: audited.rows.length,
      uniqueEndings: validation.uniqueEndings,
      ...metrics,
    });
  }

  if (caseResults.length === 0) return null;
  const avgScore =
    Math.round((caseResults.reduce((a, r) => a + r.composite, 0) / caseResults.length) * 10) / 10;
  const totalBlocked = caseResults.reduce((a, r) => a + r.blockedCount, 0);
  return { avgScore, totalBlocked, cases: caseResults };
}

async function main() {
  const result = useReal ? await runRealEval() : await runPortableEval();
  const labels = fs.existsSync(LABELS_PATH) ? JSON.parse(fs.readFileSync(LABELS_PATH, "utf8")) : {};
  const seriesResult = useReal ? await runRealSeriesEval(labels) : await runPortableSeriesEval();
  if (!useReal && (!result.cases.length || !seriesResult?.cases.length)) {
    throw new Error("Portable Golden Gate requires both Mashup and Series fixtures");
  }

  console.log(`\n=== MUXI Golden Eval · Mashup (${result.mode.toUpperCase()}) ===`);
  for (const c of result.cases) {
    const extra = c.elapsedSec ? ` (${c.elapsedSec}s)` : "";
    console.log(
      `- [${c.id}] ${c.name}${extra}: score=${c.composite}/100 | clips=${c.clipCount} | ready=${c.readyCount} repaired=${c.repairedCount} blocked=${c.blockedCount} | splices=${c.compatibleSplices}/${c.totalSplices}`,
    );
    if (c.blockedDetails && c.blockedDetails.length > 0) {
      console.log(`    BLOCKED: ${c.blockedDetails.join(" | ")}`);
    }
    if (c.repairedDetails && c.repairedDetails.length > 0) {
      console.log(`    REPAIRED: ${c.repairedDetails.slice(0, 4).join(" | ")}`);
    }
    if (c.aiCompare) {
      if (c.aiCompare.skippedReason) {
        console.log(`    AI vs Local: ${c.aiCompare.skippedReason}`);
      } else {
        console.log(
          `    AI vs Local: AI=${c.aiCompare.aiScore} vs Local=${c.composite} (Δ=${c.aiCompare.deltaVsLocal >= 0 ? "+" : ""}${c.aiCompare.deltaVsLocal}) | ready=${c.aiCompare.aiReadyCount}/${c.aiCompare.localReadyCount} | director=${c.aiCompare.aiDirectorAvg}/${c.aiCompare.localDirectorAvg} | calls=${c.aiCompare.succeeded}/${c.aiCompare.calls} | tokens=${c.aiCompare.totalTokens} | ${c.aiCompare.elapsedSec}s | model=${c.aiCompare.aiModelUsed || "none"}`,
        );
      }
    }
  }
  const totalReady = result.cases.reduce((a, r) => a + (r.readyCount || 0), 0);
  const totalClips = result.cases.reduce((a, r) => a + (r.clipCount || 0), 0);
  const greenPct = totalClips > 0 ? Math.round((totalReady / totalClips) * 1000) / 10 : 100;
  console.log(
    `MASHUP AVG SCORE: ${result.avgScore}/100 | DIRECT GREEN: ${totalReady}/${totalClips} (${greenPct}%) | TOTAL BLOCKED: ${result.totalBlocked}`,
  );

  if (compareAi && result.cases.some((c) => c.aiCompare && !c.aiCompare.skippedReason)) {
    console.log("\n| Drama | Local | AI | Delta | Director (L->AI) | AI Calls | Tokens | Elapsed |");
    console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
    for (const c of result.cases) {
      if (!c.aiCompare || c.aiCompare.skippedReason) continue;
      const a = c.aiCompare;
      console.log(
        `| ${c.name} | ${c.composite} | ${a.aiScore} | ${a.deltaVsLocal >= 0 ? "+" : ""}${a.deltaVsLocal} | ${a.localDirectorAvg}->${a.aiDirectorAvg} | ${a.succeeded}/${a.calls} | ${a.totalTokens} | ${a.elapsedSec}s |`,
      );
    }
  }

  if (seriesResult && seriesResult.cases.length > 0) {
    console.log(`\n=== MUXI Golden Eval · Series (${result.mode.toUpperCase()}) ===`);
    for (const sc of seriesResult.cases) {
      const extra = sc.elapsedSec ? ` (${sc.elapsedSec}s)` : "";
      console.log(
        `- [${sc.id}] ${sc.name}${extra}: score=${sc.composite}/100 | clips=${sc.clipCount} | uniqueEnds=${sc.uniqueEndings}/${sc.clipCount} | ready=${sc.readyCount} repaired=${sc.repairedCount} blocked=${sc.blockedCount}`,
      );
    }
    console.log(
      `SERIES AVG SCORE: ${seriesResult.avgScore}/100 | TOTAL BLOCKED: ${seriesResult.totalBlocked}\n`,
    );
  } else {
    console.log("");
  }

  let baseline = {
    tolerance: 0.5,
    portableBaseline: { minScore: 95.0, maxBlocked: 0 },
    realBaseline: { minScore: 92.0, maxBlocked: 0 },
    portableSeriesBaseline: { minScore: 98.0, maxBlocked: 0 },
    realSeriesBaseline: { minScore: 97.0, maxBlocked: 0 },
  };
  if (fs.existsSync(BASELINE_PATH)) {
    baseline = { ...baseline, ...JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) };
  }

  const key = useReal ? "realBaseline" : "portableBaseline";
  const seriesKey = useReal ? "realSeriesBaseline" : "portableSeriesBaseline";
  if (writeBaseline) {
    baseline[key] = {
      minScore: result.avgScore,
      maxBlocked: result.totalBlocked,
      updatedAt: new Date().toISOString(),
    };
    if (seriesResult && seriesResult.cases.length > 0) {
      baseline[seriesKey] = {
        minScore: seriesResult.avgScore,
        maxBlocked: seriesResult.totalBlocked,
        updatedAt: new Date().toISOString(),
      };
    }
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    console.log(`Updated ${key} in golden/baseline-score.json -> minScore=${result.avgScore}, maxBlocked=${result.totalBlocked}`);
    return;
  }

  const target = baseline[key];
  const tolerance = baseline.tolerance ?? 0.5;
  const floorScore = Math.round((target.minScore - tolerance) * 10) / 10;

  if (result.avgScore < floorScore) {
    console.error(
      `[GOLDEN GATE FAIL] Mashup score ${result.avgScore} dropped below baseline floor ${floorScore} (baseline=${target.minScore}, tolerance=${tolerance})`,
    );
    process.exitCode = 1;
    return;
  }
  if (result.totalBlocked > target.maxBlocked) {
    console.error(
      `[GOLDEN GATE FAIL] Mashup blocked clip count ${result.totalBlocked} exceeded baseline maxBlocked=${target.maxBlocked}`,
    );
    process.exitCode = 1;
    return;
  }

  if (seriesResult && seriesResult.cases.length > 0 && baseline[seriesKey]) {
    const sTarget = baseline[seriesKey];
    const sFloor = Math.round((sTarget.minScore - tolerance) * 10) / 10;
    if (seriesResult.avgScore < sFloor) {
      console.error(
        `[GOLDEN GATE FAIL] Series score ${seriesResult.avgScore} dropped below baseline floor ${sFloor} (baseline=${sTarget.minScore}, tolerance=${tolerance})`,
      );
      process.exitCode = 1;
      return;
    }
    if (seriesResult.totalBlocked > sTarget.maxBlocked) {
      console.error(
        `[GOLDEN GATE FAIL] Series blocked clip count ${seriesResult.totalBlocked} exceeded baseline maxBlocked=${sTarget.maxBlocked}`,
      );
      process.exitCode = 1;
      return;
    }
  }

  console.log(
    `[GOLDEN GATE PASS] Mashup ${result.avgScore} >= ${floorScore} (blocked ${result.totalBlocked})${
      seriesResult && seriesResult.cases.length > 0
        ? ` | Series ${seriesResult.avgScore} (blocked ${seriesResult.totalBlocked})`
        : ""
    }`,
  );
}

const sandbox = useReal ? null : fs.mkdtempSync(path.join(os.tmpdir(), "muxi-golden-"));
if (sandbox) {
  process.env.MUXI_USER_DATA_DIR = sandbox;
  process.env.MUXI_TEST_DRAFTS_ROOT = path.join(sandbox, "drafts");
  setStoreDataDirForTests(sandbox);
}
try {
  await main();
} catch (err) {
  console.error("[GOLDEN EVAL ERROR]", err);
  process.exitCode = 1;
} finally {
  if (sandbox) {
    setStoreDataDirForTests(null);
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  }
}
