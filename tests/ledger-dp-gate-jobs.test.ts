import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  SentenceAnchorDto,
} from "../src/shared/duanju-ipc";
import { setAiGatewayTestTransport } from "../src/main/duanju/ai-gateway";
import { buildDramaAudioIndex } from "../src/main/duanju/audio-envelope";
import { verifyAndRepairCutPlanAudioGate } from "../src/main/duanju/audio-gate-verifier";
import {
  createDemoDrama,
  exportSessionAuditBundle,
  generateCutPlanSession,
  getSessionRunLedger,
} from "../src/main/duanju/cut-series";
import { buildNearbyRejectedOpenCandidates, solveOptimalClipPairs } from "../src/main/duanju/dp-pair-solver";
import { JobManager } from "../src/main/duanju/job-manager";
import { planWithCloudAi } from "../src/main/duanju/planner-text-ai";
import { verifyAndEnrichRationales } from "../src/main/duanju/planner-shared";
import { RunLedgerBuilder } from "../src/main/duanju/run-ledger";
import { cleanOcrSubtitleText } from "../src/main/duanju/subtitle-extractor";
import { runFfmpeg } from "../src/main/media/ffmpeg";
import {
  closeAppStore,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

function chatJsonResponse(payload: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function makeSynthetic20Eps(): { episodes: EpisodeItemDto[]; anchors: SentenceAnchorDto[] } {
  const episodes: EpisodeItemDto[] = Array.from({ length: 20 }, (_, i) => ({
    episodeNum: i + 1,
    fileName: `${i + 1}.mp4`,
    filePath: `D:\\fake\\${i + 1}.mp4`,
    durationSec: 75,
    absStartSec: i * 75,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
  }));
  const sampleSubjects = [
    "la boda secreta", "el testamento", "la grabación", "el anillo",
    "el accidente", "el policía", "la mansión", "la deuda",
    "el hospital", "el contrato", "la cárcel", "la venganza",
  ];
  const sampleVerbs = [
    "revela toda la verdad sobre", "destruye las pruebas de", "confiesa quién pagó por",
    "acusa sin piedad frente a", "exige justicia hoy por", "rompe el silencio sobre",
    "amenaza a los testigos de",
  ];
  const anchors: SentenceAnchorDto[] = [];
  let seq = 1;
  for (const ep of episodes) {
    for (let k = 0; k < 28; k++) {
      const s = ep.absStartSec + k * 2.5;
      const e = s + 1.9;
      const subj = sampleSubjects[(ep.episodeNum * 5 + k) % sampleSubjects.length];
      const verb = sampleVerbs[(ep.episodeNum * 3 + k) % sampleVerbs.length];
      anchors.push({
        id: `anc_${seq++}`,
        episodeNum: ep.episodeNum,
        absStartSec: Math.round(s * 100) / 100,
        absEndSec: Math.round(e * 100) / 100,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: Math.round((e + 0.6) * 100) / 100,
        text: `Capítulo ${ep.episodeNum}, escena ${k + 1}: ${verb} ${subj} (${seq}).`,
        hookScore: 60 + ((ep.episodeNum * 7 + k * 3) % 35),
        cliffhangerScore: 55 + ((ep.episodeNum * 5 + k * 11) % 40),
      });
    }
  }
  return { episodes, anchors };
}

describe("MUXI v0.5: RunLedger, OCR clean, 20-ep chunked AI, DP solver, 04 PCM gate, JobManager & Bundle", () => {
  let tempRoot = "";

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v05-suite-"));
    setStoreDataDirForTests(path.join(tempRoot, "userdata"));
    setAiGatewayTestTransport(null, 0);
  });

  afterEach(() => {
    setAiGatewayTestTransport(null, null);
    closeAppStore();
    setStoreDataDirForTests(null);
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("cleans Latin OCR CJK garbage aggressively while keeping Spanish accents intact", () => {
    const noisy = "iEs 彐 Cuervo! 丆 《El tirano de todo el inframundo latinoamericano!》 • ¿Qué más?";
    const cleaned = cleanOcrSubtitleText(noisy, "latin");
    expect(cleaned.filteredCount).toBeGreaterThanOrEqual(4);
    expect(/[\u4e00-\u9fff]/.test(cleaned.text)).toBe(false);
    expect(cleaned.text).toContain("Cuervo");
    expect(cleaned.text).toContain("¿Qué más?");

    // Repeated duplicate phrase deduplication
    const dup = "Diez millones de dólares en efectivo Diez millones de dólares en efectivo";
    const dedup = cleanOcrSubtitleText(dup, "latin");
    expect(dedup.text).toBe("Diez millones de dólares en efectivo");
  });

  it("reads ALL 20 episodes (560 anchors) in chunked Map-Reduce without tail truncation and detects real drama title", async () => {
    const { episodes, anchors } = makeSynthetic20Eps();
    expect(anchors.length).toBe(560); // Old code sliced at 280 -> EP14..20 lost!

    const seenPromptTexts: string[] = [];
    setAiGatewayTestTransport(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userText = body.messages?.find((m) => m.role === "user")?.content ?? "";
      seenPromptTexts.push(userText);

      // Pass 1 chunks (contains "EPx–EPy")
      if (userText.includes("请勿忽略本段末尾高潮")) {
        const ids = [...userText.matchAll(/\b(anc_\d+)\|/g)].map((m) => m[1]);
        const isFirst = userText.includes("EP1–EP6");
        return chatJsonResponse({
          detectedTitle: isFirst ? "乌鸦归来" : "",
          chunkSummary: `覆盖 ${ids[0]} 到 ${ids[ids.length - 1]}`,
          characters: ["Alex（乌鸦）", "Valentina"],
          climaxNotes: [`本段高潮 ${ids[ids.length - 1]}`],
          topOpens: ids.slice(0, 6).map((id, i) => ({
            id,
            score: 9.4 - i * 0.1,
            hookCategory: "身份反转",
            zhTranslation: `高光开头 ${id}`,
            whyWorks: "前3秒冲突明确、有身份反差",
          })),
          topEnds: ids.slice(-6).map((id, i) => ({
            id,
            score: 9.5 - i * 0.1,
            zhTranslation: `悬念结尾 ${id}`,
            whyWorks: "话未说完留下强烈悬念缺口",
          })),
        });
      }

      // Pass 2 global synthesis — return partial clips so DP solver completes the rest cleanly!
      return chatJsonResponse({
        detectedTitle: "乌鸦归来",
        dramaSummary: "男主出狱后以乌鸦身份展开全面清算。",
        mainPlot: "被妻陷害入狱三年，归来后揭穿婚礼与肇事真相。",
        pacingRationale: "全剧 20 集均匀覆盖，开头唯一。",
        clips: [],
      });
    }, 0);

    const res = await planWithCloudAi({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-secret-must-not-leak",
      model: "deepseek-chat",
      dramaTitle: "12月23日",
      episodes,
      outros: [],
      anchors,
      totalDurationSec: 1500,
      config: { clipCount: 15, minDurationSec: 180, maxDurationSec: 360, pacingStrategy: "balanced" },
      thinkingDepth: "deep",
    });

    // 20 eps / 6 eps per chunk = 4 Pass 1 chunks + 1 Pass 2 synthesis = 5 calls
    expect(seenPromptTexts.length).toBe(5);
    expect(res.aiReadEpisodes).toBe(20);
    expect(res.detectedDramaTitle).toBe("乌鸦归来");
    // Verify EP20 anchors actually reached the AI prompt!
    expect(seenPromptTexts.some((t) => t.includes("EP20|") || t.includes("EP20@"))).toBe(true);
    expect(res.rows.length).toBe(15);
    // Strict default opening uniqueness + peak coverage <= 5
    expect(new Set(res.rows.map((r) => r.startAnchorId)).size).toBe(15);
    expect(new Set(res.rows.map((r) => r.endAnchorId)).size).toBe(15);
    // Every row has verified rejected candidates
    for (const r of res.rows) {
      expect(r.rationale?.rejectedOpenCandidates.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("solves 15 clips deterministically with 15/15 unique openings, 15/15 unique endings, and peak coverage <= 5", () => {
    const { episodes, anchors } = makeSynthetic20Eps();
    const res = solveOptimalClipPairs({
      scoredOpens: anchors
        .filter((_, idx) => idx % 4 === 0)
        .map((a, i) => ({ anchor: a, score: 8.0 + (i % 15) * 0.1 })),
      scoredEnds: anchors
        .filter((_, idx) => idx % 4 === 2)
        .map((a, i) => ({ anchor: a, score: 8.2 + (i % 12) * 0.1 })),
      allAnchors: anchors,
      episodes,
      totalDurationSec: 1500,
      clipCount: 15,
      minBody: 180,
      maxBody: 360,
      pacingStrategy: "balanced",
      maxSecondCoverage: 5,
    });

    expect(res.pairs.length).toBe(15);
    expect(new Set(res.pairs.map((p) => p.startAnchor.id)).size).toBe(15);
    expect(new Set(res.pairs.map((p) => p.endAnchor.id)).size).toBe(15);
    expect(res.peakSecondCoverage).toBeLessThanOrEqual(5);
  });

  it("strips hallucinated rejected anchorIds and replaces them with real nearby anchors", () => {
    const { episodes, anchors } = makeSynthetic20Eps();
    const row: CutRowDto = {
      no: 1,
      title: "测试条",
      startAbsSec: 10,
      endAbsSec: 210,
      bodyDurationSec: 200,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 200,
      startEpisodeNum: 1,
      startLocalSec: 10,
      endEpisodeNum: 3,
      endLocalSec: 60,
      openText: anchors[4].text,
      endText: anchors[80].text,
      startAnchorId: anchors[4].id,
      endAnchorId: anchors[80].id,
      postSpeechGapSec: 0.6,
      startLeadSec: 0.06,
      audioCheckOk: true,
      audioNote: "ok",
      openScore: 9.2,
      endScore: 9.0,
      rationale: {
        hookCategory: "反转",
        whyOpenWorks: "强冲突",
        whyBetterThanAlternatives: "更好",
        whyEndCliffhanger: "断崖",
        rejectedOpenCandidates: [
          {
            anchorId: "anc_HALLUCINATED_9999",
            episodeNum: 1,
            localSec: 999,
            absSec: 999,
            quote: "编造的假台词",
            score: 3.1,
            whyWeaker: "假的",
          },
        ],
      },
    };
    const out = verifyAndEnrichRationales({ rows: [row], anchors, episodes });
    expect(out.strippedHallucinations).toBe(1);
    const rejs = out.rows[0].rationale?.rejectedOpenCandidates ?? [];
    expect(rejs.length).toBeGreaterThanOrEqual(1);
    expect(rejs.some((r) => r.anchorId === "anc_HALLUCINATED_9999")).toBe(false);
    expect(rejs.every((r) => anchors.some((a) => a.id === r.anchorId))).toBe(true);
  });

  it("catches an injected audio spike at the cut point via raw PCM 04 gate and repairs it with a logged diff", async () => {
    const vidPath = path.join(tempRoot, "spike_ep.mp4");
    // 10s video: low -35dB noise bed; loud 440Hz burst at 0..3.0s AND a short spike at 3.30..3.45s, then silence 3.45..6.0s!
    const aexpr =
      "0.015*sin(2*PI*180*t) + if(lt(t\\,3.0)\\,0.45*sin(2*PI*440*t)\\,0) + if(between(t\\,3.30\\,3.45)\\,0.45*sin(2*PI*600*t)\\,0)";
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=0x1e293b:s=360x640:r=30:d=10",
      "-f", "lavfi", "-i", `aevalsrc='${aexpr}':s=16000:d=10`,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-shortest", vidPath,
    ]);

    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "1.mp4",
      filePath: vidPath,
      durationSec: 10,
      absStartSec: 0,
      width: 360,
      height: 640,
      fps: 30,
      hasAudio: true,
    };
    const audioIndex = await buildDramaAudioIndex({ episodes: [ep] });

    // Place a deceptive row cutting RIGHT inside the 3.38s spike (claiming audioCheckOk=true!)
    const row: CutRowDto = {
      no: 1,
      title: "伪装通过",
      startAbsSec: 0.0,
      endAbsSec: 3.38,
      bodyDurationSec: 3.38,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 3.38,
      startEpisodeNum: 1,
      startLocalSec: 0.0,
      endEpisodeNum: 1,
      endLocalSec: 3.38,
      openText: "开场台词",
      endText: "被突刺污染的结尾",
      startAnchorId: "anc_1",
      endAnchorId: "anc_2",
      postSpeechGapSec: 0.38,
      startLeadSec: 0.05,
      audioCheckOk: true,
      audioNote: "虚假通过",
      origin: "ai_selected",
    };

    const cleanAnc: SentenceAnchorDto = {
      id: "anc_clean",
      episodeNum: 1,
      absStartSec: 0.2,
      absEndSec: 5.0,
      postSilenceSec: 1.5,
      nextVoiceAbsSec: 7.0,
      text: "真正干净的悬念句尾！",
      hookScore: 80,
      cliffhangerScore: 95,
    };

    const gate = await verifyAndRepairCutPlanAudioGate({
      rows: [row],
      episodes: [ep],
      audioIndex,
      anchors: [cleanAnc],
      minBody: 2,
      maxBody: 8,
      maxRounds: 3,
    });

    expect(gate.initialViolations).toBe(1);
    expect(gate.remainingViolations).toBe(0);
    expect(gate.diffs.length).toBeGreaterThanOrEqual(1);
    expect(gate.rows[0].endAbsSec).toBeGreaterThan(3.7);
    expect(gate.rows[0].audioCheckOk).toBe(true);
    expect(gate.rows[0].origin).toBe("audio_gate_repaired");
  });

  it("enforces JobManager concurrency isolation: cancelling job B never interrupts job A", async () => {
    const jm = new JobManager(2, 1);
    let aFinished = false;
    let bAborted = false;

    const makeDummySession = (title: string): CutPlanSessionDto => ({
      sessionId: `ses_${title}`,
      createdAt: new Date().toISOString(),
      dramaTitle: title,
      episodesDir: `D:\\${title}`,
      templatePngPath: null,
      outrosDir: null,
      draftName: title,
      clipCountTarget: 1,
      minDurationSec: 10,
      maxDurationSec: 60,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: `D:\\${title}`,
        dramaTitle: title,
        episodes: [],
        totalDurationSec: 60,
        dominantWidth: 1080,
        dominantHeight: 1920,
        dominantFps: 30,
        missingEpisodes: [],
        resolutionWarnings: [],
        outrosDir: null,
        outros: [],
      },
      overlay: null,
      anchors: [],
      rows: [],
      validation: {
        passed: true,
        clipCount: 0,
        minTotalSec: 0,
        maxTotalSec: 0,
        uniqueOpenings: 0,
        uniqueEndings: 0,
        maxOpeningReuse: 0,
        peakSecondCoverage: 0,
        audioPassCount: 0,
        violations: [],
        warnings: [],
      },
    });

    const jobA = jm.enqueuePlanJob(
      { episodesDir: "D:\\dramaA" },
      async ({ signal }) => {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 120);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("TASK_CANCELLED"));
          });
        });
        aFinished = true;
        return makeDummySession("dramaA");
      },
    );

    const jobB = jm.enqueuePlanJob(
      { episodesDir: "D:\\dramaB" },
      async ({ signal }) => {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 200);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            bAborted = true;
            reject(new Error("TASK_CANCELLED"));
          });
        });
        return makeDummySession("dramaB");
      },
    );

    expect(jm.cancelJob(jobB.jobId)).toBe(true);
    await new Promise((r) => setTimeout(r, 240));
    expect(bAborted).toBe(true);
    expect(aFinished).toBe(true);
    const states = jm.listJobs();
    expect(states.find((j) => j.jobId === jobA.jobId)?.status).toBe("completed");
    expect(states.find((j) => j.jobId === jobB.jobId)?.status).toBe("cancelled");
  });

  it("persists redacted RunLedger and exports full delivery bundle with MD, TSV, QC contact sheet, and valid ZIP", async () => {
    const demo = await createDemoDrama(path.join(tempRoot, "demo-bundle"));
    const session = await generateCutPlanSession({
      episodesDir: demo.episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 3,
      minDurationSec: 20,
      maxDurationSec: 65,
      skipOcr: true,
    });

    const ledger = getSessionRunLedger(session.sessionId);
    expect(ledger).not.toBeNull();
    expect(ledger!.stages.length).toBeGreaterThanOrEqual(4);
    expect(ledger!.markdownReport).toContain("结果总览");
    expect(ledger!.markdownReport).toContain("Diff 账本");

    // Verify redaction on RunLedgerBuilder directly without corrupting stage enum "skipped_cache"
    const lb = new RunLedgerBuilder("job_redact");
    lb.startStage("whisper");
    lb.endStage("whisper", "skipped_cache", "命中本地 v2 字幕缓存（388 句）");
    lb.addWarning("bad token Bearer eyJhbGciOiJIUzI1NiJ9.abcdef and sk-live1234567890abcdef");
    const redacted = lb.finalize(session).ledger;
    expect(redacted.markdownReport).not.toContain("sk-live1234567890abcdef");
    expect(redacted.markdownReport).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redacted.markdownReport).toContain("[REDACTED]");
    expect(redacted.stages.find((s) => s.stage === "whisper")?.status).toBe("skipped_cache");
    expect(redacted.markdownReport).toContain("⚡ 命中缓存");
    expect(redacted.markdownReport).not.toContain("❌ 失败");

    const bundleOut = path.join(tempRoot, "delivery-out");
    const res = await exportSessionAuditBundle({
      sessionId: session.sessionId,
      targetDir: bundleOut,
      includeContactSheets: true,
    });
    expect(fs.existsSync(res.zipPath)).toBe(true);
    const zipMagic = fs.readFileSync(res.zipPath).subarray(0, 4);
    expect(zipMagic.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(res.contactSheets.length).toBeGreaterThanOrEqual(1);
    expect(res.files.some((f) => f.endsWith("完整运行日志.md"))).toBe(true);
    expect(res.files.some((f) => f.endsWith("plan.tsv"))).toBe(true);
    expect(res.files.some((f) => f.endsWith("排片表.md"))).toBe(true);
  });

  it("deduplicates self-duplicate and repeated quotes in rejectedOpenCandidates across DP solver and verifier", () => {
    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "1.mp4",
      filePath: "D:\\fake\\1.mp4",
      durationSec: 60,
      absStartSec: 0,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    };
    const anchors: SentenceAnchorDto[] = [
      {
        id: "a1",
        episodeNum: 1,
        absStartSec: 2,
        absEndSec: 4,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 5,
        text: "- ¿Ataque juntos? ¡Mátenlo!",
        hookScore: 88,
        cliffhangerScore: 70,
      },
      {
        id: "a2",
        episodeNum: 1,
        absStartSec: 4.5,
        absEndSec: 6.5,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 7.5,
        text: "¿Ataque juntos? ¡Mátenlo!",
        hookScore: 85,
        cliffhangerScore: 68,
      },
      {
        id: "a3",
        episodeNum: 1,
        absStartSec: 8,
        absEndSec: 10,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 11,
        text: "Nadie saldrá vivo de esta mansión esta noche.",
        hookScore: 72,
        cliffhangerScore: 65,
      },
      {
        id: "a4",
        episodeNum: 1,
        absStartSec: 11,
        absEndSec: 13,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 14,
        text: "Nadie saldrá vivo de esta mansión esta noche",
        hookScore: 70,
        cliffhangerScore: 64,
      },
      {
        id: "a5",
        episodeNum: 1,
        absStartSec: 15,
        absEndSec: 17,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 18,
        text: "Mira el contrato que firmó tu hermano ayer.",
        hookScore: 66,
        cliffhangerScore: 60,
      },
      {
        id: "a6",
        episodeNum: 1,
        absStartSec: 19,
        absEndSec: 21,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 22,
        text: "¿Ataque juntos? ¡Mátenlo! El gran joven maestro llegó a la puerta.",
        hookScore: 65,
        cliffhangerScore: 60,
      },
      {
        id: "a7",
        episodeNum: 1,
        absStartSec: 23,
        absEndSec: 25,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 26,
        text: "Yo fui quien atropelló a la anciana. Que asumirás la culpa, eso fue idea de Mateo.",
        hookScore: 64,
        cliffhangerScore: 60,
      },
      {
        id: "a8",
        episodeNum: 1,
        absStartSec: 27,
        absEndSec: 29,
        postSilenceSec: 0.6,
        nextVoiceAbsSec: 30,
        text: "Que asumirás la culpa, eso fue idea de Mateo. Las palabras que te dijo fueron ensayo.",
        hookScore: 63,
        cliffhangerScore: 60,
      },
    ];

    const dpRejs = buildNearbyRejectedOpenCandidates(
      anchors[0],
      9.0,
      anchors.map((a) => ({ anchor: a, score: 8.0 })),
      anchors,
      [ep],
      new Set(["a1"]),
      4,
    );
    // a2 = exact dup of a1; a6 = short containment of a1; a4 = dup of a3; a8 = sliding-window dup of a7
    expect(dpRejs.map((r) => r.anchorId)).toEqual(["a3", "a5", "a7"]);

    const row: CutRowDto = {
      no: 1,
      title: "去重测试",
      startAbsSec: 2,
      endAbsSec: 45,
      bodyDurationSec: 43,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 43,
      startEpisodeNum: 1,
      startLocalSec: 2,
      endEpisodeNum: 1,
      endLocalSec: 45,
      openText: anchors[0].text,
      endText: "终局台词",
      startAnchorId: "a1",
      endAnchorId: "end1",
      postSpeechGapSec: 0.42,
      startLeadSec: 0.05,
      audioCheckOk: true,
      audioNote: "ok",
      openScore: 9.0,
      endScore: 8.5,
      rationale: {
        hookCategory: "冲突",
        whyOpenWorks: "强开局",
        whyBetterThanAlternatives: "更好",
        whyEndCliffhanger: "断崖（当前实测句尾留白 +0.38s，卡点自然无拖尾）",
        rejectedOpenCandidates: [
          {
            anchorId: "a2",
            episodeNum: 1,
            localSec: 4.5,
            absSec: 4.5,
            quote: anchors[1].text,
            score: 8.2,
            whyWeaker: "重复",
          },
          {
            anchorId: "a6",
            episodeNum: 1,
            localSec: 19,
            absSec: 19,
            quote: anchors[5].text,
            score: 7.4,
            whyWeaker: "短包含重复",
          },
        ],
      },
    };
    const verified = verifyAndEnrichRationales({ rows: [row], anchors, episodes: [ep] });
    const rejs = verified.rows[0].rationale?.rejectedOpenCandidates ?? [];
    expect(rejs.map((r) => r.anchorId)).toEqual(["a3", "a5"]);
    expect(verified.rows[0].rationale?.whyEndCliffhanger).toContain("+0.42s");
  });

  it("never lets 04 gate Strategy B shrink a row below effMinBody", async () => {
    const vidPath = path.join(tempRoot, "gate_min_body.mp4");
    // 10s video: low bed, loud burst 0..3.0s AND 3.2..3.6s (so cut at 3.4s is inside active audio!), then silence 3.6..10s
    const aexpr =
      "0.015*sin(2*PI*180*t) + if(lt(t\\,3.0)\\,0.45*sin(2*PI*440*t)\\,0) + if(between(t\\,3.20\\,3.60)\\,0.45*sin(2*PI*520*t)\\,0)";
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=0x1e293b:s=360x640:r=30:d=10",
      "-f", "lavfi", "-i", `aevalsrc='${aexpr}':s=16000:d=10`,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-shortest", vidPath,
    ]);

    const ep: EpisodeItemDto = {
      episodeNum: 1,
      fileName: "1.mp4",
      filePath: vidPath,
      durationSec: 10,
      absStartSec: 0,
      width: 360,
      height: 640,
      fps: 30,
      hasAudio: true,
    };
    const audioIndex = await buildDramaAudioIndex({ episodes: [ep] });

    const row: CutRowDto = {
      no: 1,
      title: "下限保护测试",
      startAbsSec: 0.0,
      endAbsSec: 3.4,
      bodyDurationSec: 3.4,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 3.4,
      startEpisodeNum: 1,
      startLocalSec: 0.0,
      endEpisodeNum: 1,
      endLocalSec: 3.4,
      openText: "开场台词",
      endText: "原句尾",
      startAnchorId: "anc_1",
      endAnchorId: "anc_2",
      postSpeechGapSec: 0.35,
      startLeadSec: 0.05,
      audioCheckOk: true,
      audioNote: "虚假通过",
      origin: "ai_selected",
      rationale: {
        hookCategory: "冲突",
        whyOpenWorks: "开场",
        whyBetterThanAlternatives: "对比",
        whyEndCliffhanger: "旧结尾（当前实测句尾留白 +0.35s）",
        rejectedOpenCandidates: [],
      },
    };

    const tooShortAnc: SentenceAnchorDto = {
      id: "anc_too_short",
      episodeNum: 1,
      absStartSec: 0.2,
      absEndSec: 3.7, // +0.40 = 4.10 < effMinBody (4.5)
      postSilenceSec: 1.5,
      nextVoiceAbsSec: 9.0,
      text: "过短候选句（应跳过）",
      hookScore: 80,
      cliffhangerScore: 99,
    };
    const validAnc: SentenceAnchorDto = {
      id: "anc_valid",
      episodeNum: 1,
      absStartSec: 0.2,
      absEndSec: 5.0, // +0.40 = 5.40 >= effMinBody (4.5)
      postSilenceSec: 1.5,
      nextVoiceAbsSec: 9.0,
      text: "满足时长下限的干净句尾！",
      hookScore: 80,
      cliffhangerScore: 88,
    };

    const gate = await verifyAndRepairCutPlanAudioGate({
      rows: [row],
      episodes: [ep],
      audioIndex,
      anchors: [tooShortAnc, validAnc],
      minBody: 4.5,
      maxBody: 8.5,
      maxRounds: 3,
    });

    expect(gate.remainingViolations).toBe(0);
    expect(gate.rows[0].endAnchorId).toBe("anc_valid");
    expect(gate.rows[0].bodyDurationSec).toBeGreaterThanOrEqual(4.5);
    expect(gate.rows[0].rationale?.whyEndCliffhanger).toContain("满足时长下限的干净句尾");
  });
});
