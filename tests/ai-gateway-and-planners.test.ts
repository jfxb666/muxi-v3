import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EpisodeItemDto, SentenceAnchorDto } from "../src/shared/duanju-ipc";
import {
  aiChatCompletionText,
  setAiGatewayTestTransport,
} from "../src/main/duanju/ai-gateway";
import {
  fetchAvailableAiModels,
  probeModelVisionSupport,
} from "../src/main/duanju/ai-models";
import { planWithCloudAi } from "../src/main/duanju/cut-planner";
import {
  createDemoDrama,
  generateCutPlanSession,
} from "../src/main/duanju/cut-series";
import {
  closeAppStore,
  saveAppSettings,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatJsonResponse(payload: unknown): Response {
  return jsonResponse({
    choices: [{ message: { content: JSON.stringify(payload) } }],
  });
}

describe("AiGateway Seam, Cloud/Vision Planners & Bilingual OCR Contract", () => {
  let tempRoot = "";

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-ai-test-"));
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

  it("retries transient HTTP 429 and translates HTTP 401 into clear Chinese guidance", async () => {
    let attempts = 0;
    const text = await aiChatCompletionText({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "deepseek-chat",
      messages: [{ role: "user", content: "hi" }],
      maxRetries: 2,
      fetchImpl: async () => {
        attempts++;
        if (attempts === 1) {
          return new Response("rate limited", { status: 429 });
        }
        return jsonResponse({ choices: [{ message: { content: "OK" } }] });
      },
    });
    expect(attempts).toBe(2);
    expect(text).toBe("OK");

    await expect(
      aiChatCompletionText({
        baseUrl: "https://example.test/v1",
        apiKey: "sk-bad",
        model: "deepseek-chat",
        messages: [{ role: "user", content: "hi" }],
        maxRetries: 0,
        fetchImpl: async () => new Response("invalid api key", { status: 401 }),
      }),
    ).rejects.toThrow(/API Key 无效或已过期 \(HTTP 401\)/);
  });

  it("filters non-chat models, ranks video_native first, and probes vision capability accurately", async () => {
    const modelsRes = await fetchAvailableAiModels({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      fetchImpl: async () =>
        jsonResponse({
          data: [
            { id: "text-embedding-3-large" },
            { id: "whisper-1" },
            { id: "deepseek-chat" },
            { id: "gpt-4o" },
            { id: "gemini-2.5-flash" },
          ],
        }),
    });

    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models.map((m) => m.id)).toEqual([
      "gemini-2.5-flash",
      "gpt-4o",
      "deepseek-chat",
    ]);
    expect(modelsRes.recommendedModelId).toBe("gemini-2.5-flash");

    const textOnlyProbe = await probeModelVisionSupport({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "deepseek-chat",
      fetchImpl: async () => new Response("image_url not supported", { status: 400 }),
    });
    expect(textOnlyProbe.ok).toBe(true);
    expect(textOnlyProbe.visionSupported).toBe(false);

    const visionProbe = await probeModelVisionSupport({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "gemini-2.5-flash",
      fetchImpl: async () => jsonResponse({ choices: [{ message: { content: "OK" } }] }),
    });
    expect(visionProbe.ok).toBe(true);
    expect(visionProbe.visionSupported).toBe(true);
  });

  it("runs 2-pass deep thinking planWithCloudAi and snaps tight-silence AI endings to >=0.35s anchors", async () => {
    const episodes: EpisodeItemDto[] = Array.from({ length: 6 }, (_, i) => ({
      episodeNum: i + 1,
      fileName: `${i + 1}.mp4`,
      filePath: `D:\\drama\\${i + 1}.mp4`,
      durationSec: 60,
      absStartSec: i * 60,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    }));

    const anchors: SentenceAnchorDto[] = [];
    let seq = 1;
    for (const ep of episodes) {
      for (let local = 2; local <= 52; local += 10) {
        const start = ep.absStartSec + local;
        const end = start + 3.0;
        // Intentionally make anc_15 have tight 0.12s silence, while anc_16 right after (+3s) has clean 0.6s silence!
        const tight = seq === 15;
        anchors.push({
          id: `anc_${seq}`,
          episodeNum: ep.episodeNum,
          absStartSec: start,
          absEndSec: end,
          postSilenceSec: tight ? 0.12 : 0.6,
          nextVoiceAbsSec: end + (tight ? 0.12 : 0.6),
          text: tight ? "这句停顿太短了" : `第${ep.episodeNum}集高能台词_${seq}？`,
          hookScore: 80,
          cliffhangerScore: 85,
        });
        seq++;
      }
    }
    // Place a clean-silence anchor 2.8s after anc_15 so snap search finds it within <=4.5s
    const anc15 = anchors.find((a) => a.id === "anc_15")!;
    anchors.splice(15, 0, {
      id: "anc_15_clean",
      episodeNum: anc15.episodeNum,
      absStartSec: anc15.absEndSec + 0.15,
      absEndSec: anc15.absEndSec + 2.5,
      postSilenceSec: 0.72,
      nextVoiceAbsSec: anc15.absEndSec + 3.22,
      text: "真相竟然就在你身后！",
      hookScore: 70,
      cliffhangerScore: 95,
    });

    let callCount = 0;
    setAiGatewayTestTransport(async () => {
      callCount++;
      if (callCount === 1) {
        return chatJsonResponse({
          dramaSummary: "替嫁新娘当场反杀渣男并揭开豪门血案真相。",
          topOpens: [{ id: "anc_1", score: 9.4, tag: "婚礼当众退婚" }],
          topEnds: [{ id: "anc_15", score: 9.5, tag: "真相揭晓前" }],
        });
      }
      return chatJsonResponse({
        dramaSummary: "两阶段精排完成。",
        clips: [
          {
            startId: "anc_1",
            endId: "anc_15",
            title: "婚礼当众退婚反杀",
            openScore: 9.3,
            openReason: "首秒强冲突抓留存",
            endScore: 9.5,
            endReason: "反转揭晓前悬念拉满",
            storyArc: "受辱反击到真相逼近",
          },
          {
            startId: "anc_8",
            endId: "anc_24",
            title: "监控铁证打脸全场",
            openScore: 8.9,
            openReason: "质问开局直入主题",
            endScore: 9.1,
            endReason: "反派身份突然曝光",
            storyArc: "对峙到证据翻盘",
          },
        ],
      });
    }, 0);

    const res = await planWithCloudAi({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "deepseek-chat",
      dramaTitle: "测试豪门剧",
      episodes,
      outros: [],
      anchors,
      totalDurationSec: 360,
      config: { clipCount: 2, minDurationSec: 120, maxDurationSec: 200 },
      thinkingDepth: "deep",
    });

    expect(callCount).toBe(2);
    expect(res.aiSummary).toContain("替嫁新娘");
    expect(res.rows.length).toBe(2);
    // Tight anc_15 was snapped automatically to clean anc_15_clean (>=0.35s silence!)
    expect(res.rows[0].endAnchorId).toBe("anc_15_clean");
    expect(res.rows[0].audioCheckOk).toBe(true);
    expect(res.rows[0].openScore).toBe(9.3);
    expect(res.rows[0].storyArc).toBe("受辱反击到真相逼近");
  });

  it("runs 3-stage Vision Director mode via generateCutPlanSession, skips OCR, and upgrades date folder name to detectedDramaTitle", async () => {
    const demoDir = path.join(tempRoot, "demo-src");
    const demo = await createDemoDrama(demoDir);
    // Build a 6-episode date-like folder ("12月15日 (2)") so Vision Director runs all 3 stages!
    const dateFolder = path.join(tempRoot, "12月15日 (2)");
    fs.mkdirSync(dateFolder, { recursive: true });
    const srcFiles = fs.readdirSync(demo.episodesDir).sort();
    for (let i = 0; i < 6; i++) {
      const src = path.join(demo.episodesDir, srcFiles[i % srcFiles.length]);
      fs.copyFileSync(src, path.join(dateFolder, `12月15日 (2)-${i + 1}.mp4`));
    }

    saveAppSettings({
      aiVendor: "gemini",
      aiBaseUrl: "https://example.test/v1",
      aiModel: "gemini-2.5-flash",
      aiVisionVerified: true,
      apiKey: "sk-vision-test",
    });

    let callIdx = 0;
    setAiGatewayTestTransport(async () => {
      callIdx++;
      if (callIdx === 1) {
        // Stage 1: Director batch reading (exact contract: detectedTitle, summary, opens, ends)
        return chatJsonResponse({
          detectedTitle: "没人相信的目击者",
          summary: "女主目击凶案却遭全家与医生联手封口。",
          opens: [
            { absSec: 2, quote: "She broke in! He killed him!", score: 9.5, reason: "开场命案冲突" },
            { absSec: 36, quote: "Do not let her leave this room!", score: 9.1, reason: "病房围堵危机" },
          ],
          ends: [
            { absSec: 46, quote: "Where did Reed take the body?", score: 9.4, reason: "尸体去向悬念" },
            { absSec: 88, quote: "This is disposal batch #7.", score: 9.6, reason: "销毁印章反转" },
          ],
        });
      }
      if (callIdx === 2) {
        // Stage 2: Global synthesis (exact contract: dramaSummary, clips with openText/endText)
        return chatJsonResponse({
          dramaSummary: "海外悬疑反转剧，全程高能反转不断。",
          clips: [
            {
              startAbsSec: 2,
              endAbsSec: 46,
              title: "目击命案遭全家封口",
              openText: "She broke in! He killed him!",
              endText: "Where did Reed take the body?",
              openScore: 9.4,
              openReason: "命案控诉直接入戏",
              endScore: 9.3,
              endReason: "追问藏尸去向断崖",
              storyArc: "控诉被质疑到逼问真相",
            },
            {
              startAbsSec: 36,
              endAbsSec: 88,
              title: "七号销毁批号曝光",
              openText: "Do not let her leave this room!",
              endText: "This is disposal batch #7.",
              openScore: 9.0,
              openReason: "强硬拦截冲突拉满",
              endScore: 9.6,
              endReason: "关键销毁印章揭晓",
              storyArc: "被软禁到发现销毁证据",
            },
          ],
        });
      }
      // Stage 3: Cut-point secondary visual verification (exact contract: items)
      return chatJsonResponse({
        items: [
          {
            no: 1,
            openQuote: "She broke in! He killed him!",
            endQuote: "Where did Reed take the body?",
            openScore: 9.6,
            endScore: 9.5,
            endNote: "烧录字幕核验准确",
          },
          {
            no: 2,
            openQuote: "Do not let her leave this room!",
            endQuote: "This is disposal batch #7.",
            openScore: 9.2,
            endScore: 9.7,
            endNote: "印章悬念冲击力强",
          },
        ],
      });
    }, 0);

    const session = await generateCutPlanSession({
      episodesDir: dateFolder,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 2,
      minDurationSec: 25,
      maxDurationSec: 65,
      analysisMode: "vision_direct",
      visionQuality: "director",
      pacingStrategy: "front_70_30",
    });

    expect(callIdx).toBe(3); // Stage 1 (6 eps = 1 batch) + Stage 2 synth + Stage 3 verify!
    expect(session.analysisModeUsed).toBe("vision_direct");
    expect(session.visionQualityUsed).toBe("director");
    expect(session.subtitleSource).toBe("vision_direct");
    expect(session.dramaTitle).toBe("没人相信的目击者");
    expect(session.draftName).toContain("没人相信的目击者");
    expect(session.rows.length).toBe(2);
    expect(session.rows[0].openText).toBe("She broke in! He killed him!");
    expect(session.rows[1].endText).toBe("This is disposal batch #7.");
    expect(session.rows[1].endReason).toContain("二次视觉复核");
    expect(session.rows[0].openThumbDataUrl?.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("preserves English word spacing while collapsing CJK gaps in win-ocr-batch.ps1 Normalize-OcrText", () => {
    if (process.platform !== "win32") return;
    const ps1Path = path.resolve(process.cwd(), "resources/ocr/win-ocr-batch.ps1");
    const scriptText = fs.readFileSync(ps1Path, "utf8");
    const fnMatch = scriptText.match(/function Normalize-OcrText[\s\S]*?\r?\n\}/);
    expect(fnMatch).not.toBeNull();

    const probePs = `
${fnMatch![0]}
$en = Normalize-OcrText "She   broke   in!   He killed him!"
$zh = Normalize-OcrText "温 见 月  我 今 天  缺 个 新 娘"
$mix = Normalize-OcrText "第 15 集  Evidence  Room  #7"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
ConvertTo-Json @{ en = $en; zh = $zh; mix = $mix } -Compress
`;
    const run = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", probePs],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    const out = JSON.parse(run.stdout.trim()) as { en: string; zh: string; mix: string };
    expect(out.en).toBe("She broke in! He killed him!");
    expect(out.zh).toBe("温见月我今天缺个新娘");
    expect(out.mix).toBe("第 15 集 Evidence Room #7");
  });
});
