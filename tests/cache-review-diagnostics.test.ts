import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setAiGatewayTestTransport } from "../src/main/duanju/ai-gateway";
import {
  createDemoDrama,
  exportAppDiagnostics,
  generateCutPlanSession,
  previewSessionClipFrame,
  swapSessionClipEnding,
} from "../src/main/duanju/cut-series";
import {
  closeAppStore,
  getAppSettings,
  getRawApiKey,
  saveAppSettings,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";
import { logDiagnostic, redactSensitiveText } from "../src/main/storage/diagnostic-log";

function chatJsonResponse(payload: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("AnalysisCache, Vision Batch Resume, Step 2 HD Frame/Swap & Redacted Diagnostics", () => {
  let sharedDemoRoot = "";
  let sharedDemoEpisodesDir = "";
  let tempRoot = "";

  beforeAll(async () => {
    sharedDemoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v05-shared-demo-"));
    const demo = await createDemoDrama(sharedDemoRoot);
    sharedDemoEpisodesDir = demo.episodesDir;
  });

  afterAll(() => {
    if (sharedDemoRoot && fs.existsSync(sharedDemoRoot)) {
      fs.rmSync(sharedDemoRoot, { recursive: true, force: true });
    }
  });

  function copySharedDemoEpisodes(targetDir: string, count = 4): string {
    fs.mkdirSync(targetDir, { recursive: true });
    const srcFiles = fs.readdirSync(sharedDemoEpisodesDir).sort();
    for (let i = 0; i < count; i++) {
      fs.copyFileSync(
        path.join(sharedDemoEpisodesDir, srcFiles[i % srcFiles.length]),
        path.join(targetDir, `${i + 1}.mp4`),
      );
    }
    return targetDir;
  }

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v05-test-"));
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

  it("caches 20ms RMS audio index by drama fingerprint and invalidates automatically when any episode changes", async () => {
    const episodesDir = copySharedDemoEpisodes(path.join(tempRoot, "demo-cache"), 4);

    // Run 1: cold miss
    const s1 = await generateCutPlanSession({
      episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 3,
      minDurationSec: 25,
      maxDurationSec: 65,
      skipOcr: true,
    });
    expect(s1.cacheHits?.audio).toBe(false);
    expect(s1.execution).toEqual({ mode: "local_offline" });

    // Run 2: parameter change (clipCount + pacingStrategy) hits audio cache instantly
    const s2 = await generateCutPlanSession({
      episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 2,
      minDurationSec: 25,
      maxDurationSec: 65,
      pacingStrategy: "front_70_30",
      skipOcr: true,
    });
    expect(s2.cacheHits?.audio).toBe(true);
    expect(s2.rows.length).toBe(2);

    // Touch episode #1 mtime (+10s) -> fingerprint changes -> cache invalidates cleanly
    const ep1Path = s1.inspection.episodes[0].filePath;
    const st = fs.statSync(ep1Path);
    const bumped = new Date(st.mtimeMs + 10_000);
    fs.utimesSync(ep1Path, bumped, bumped);

    const s3 = await generateCutPlanSession({
      episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 2,
      minDurationSec: 25,
      maxDurationSec: 65,
      skipOcr: true,
    });
    expect(s3.cacheHits?.audio).toBe(false);
  });

  it("resumes Vision Director from saved batch checkpoints without re-spending tokens on finished batches", async () => {
    const twelveEpDir = copySharedDemoEpisodes(path.join(tempRoot, "12月16日 (测试续跑)"), 12);

    saveAppSettings({
      aiVendor: "gemini",
      aiBaseUrl: "https://example.test/v1",
      aiModel: "gemini-2.5-flash",
      aiVisionVerified: true,
      apiKey: "sk-resume-test",
    });

    // Attempt 1: Batch 1 (EP1-EP6) succeeds & saves checkpoint; Batch 2 (EP7-EP12) fails with 500
    let attempt1Calls = 0;
    setAiGatewayTestTransport(async () => {
      attempt1Calls++;
      if (attempt1Calls === 1) {
        return chatJsonResponse({
          detectedTitle: "断点续跑真剧名",
          summary: "前六集铺垫豪门冲突。",
          opens: [{ absSec: 2, quote: "Opening hook from batch 1!", score: 9.4, reason: "首集冲突" }],
          ends: [{ absSec: 46, quote: "Cliffhanger from batch 1?", score: 9.2, reason: "前段悬念" }],
        });
      }
      return new Response("upstream 500", { status: 500 });
    }, 0);

    const failedFallback = await generateCutPlanSession({
      episodesDir: twelveEpDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 2,
      minDurationSec: 25,
      maxDurationSec: 65,
      analysisMode: "vision_direct",
      visionQuality: "director",
    });
    // Graceful fallback after batch 2 failure
    expect(failedFallback.analysisModeUsed).toBe("local_offline");
    expect(attempt1Calls).toBeGreaterThanOrEqual(2);

    // Attempt 2: Batch 1 must be reused from checkpoint! Only Batch 2 + Stage 2 synth + Stage 3 verify = 3 calls
    let attempt2Calls = 0;
    setAiGatewayTestTransport(async () => {
      attempt2Calls++;
      if (attempt2Calls === 1) {
        // Batch 2 (EP7-EP12)
        return chatJsonResponse({
          detectedTitle: "",
          summary: "后六集揭晓幕后真凶。",
          opens: [{ absSec: 100, quote: "Opening hook from batch 2!", score: 9.1, reason: "中段反转" }],
          ends: [{ absSec: 150, quote: "Cliffhanger from batch 2?", score: 9.6, reason: "终极真相" }],
        });
      }
      if (attempt2Calls === 2) {
        // Stage 2 global synthesis
        return chatJsonResponse({
          dramaSummary: "断点续跑成功汇总全剧高光。",
          clips: [
            {
              startAbsSec: 2,
              endAbsSec: 46,
              title: "前段高能开局",
              openText: "Opening hook from batch 1!",
              endText: "Cliffhanger from batch 1?",
              openScore: 9.4,
              endScore: 9.2,
            },
            {
              startAbsSec: 100,
              endAbsSec: 150,
              title: "后段反转真相",
              openText: "Opening hook from batch 2!",
              endText: "Cliffhanger from batch 2?",
              openScore: 9.1,
              endScore: 9.6,
            },
          ],
        });
      }
      // Stage 3 secondary visual verification
      return chatJsonResponse({
        items: [
          { no: 1, openQuote: "Opening hook from batch 1!", endQuote: "Cliffhanger from batch 1?", openScore: 9.5, endScore: 9.3, endNote: "核验通过" },
          { no: 2, openQuote: "Opening hook from batch 2!", endQuote: "Cliffhanger from batch 2?", openScore: 9.2, endScore: 9.7, endNote: "核验通过" },
        ],
      });
    }, 0);

    const resumed = await generateCutPlanSession({
      episodesDir: twelveEpDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 2,
      minDurationSec: 25,
      maxDurationSec: 65,
      analysisMode: "vision_direct",
      visionQuality: "director",
    });

    expect(attempt2Calls).toBe(3); // Batch 1 skipped via checkpoint!
    expect(resumed.cacheHits?.audio).toBe(true);
    expect(resumed.cacheHits?.directorBatches).toBe(1);
    expect(resumed.dramaTitle).toBe("断点续跑真剧名");
    expect(resumed.execution).toEqual({
      mode: "vision_direct",
      model: "gemini-2.5-flash",
      visionQuality: "director",
    });
  });

  it("swaps a clip ending to a new unique clean-silence hook and extracts 540x960 HD Lightbox frames", async () => {
    const episodesDir = copySharedDemoEpisodes(path.join(tempRoot, "demo-swap"), 4);
    const session = await generateCutPlanSession({
      episodesDir,
      enableTemplate: false,
      enableOutro: false,
      clipCount: 3,
      minDurationSec: 25,
      maxDurationSec: 65,
      skipOcr: true,
    });

    const originalEndId = session.rows[0].endAnchorId;
    const swapped = await swapSessionClipEnding({
      sessionId: session.sessionId,
      clipNo: 1,
    });
    expect(swapped.rows.length).toBe(3);
    expect(swapped.rows[0].endAnchorId).not.toBe(originalEndId);
    expect(swapped.validation.uniqueEndings).toBe(3);
    expect(swapped.rows[0].endThumbDataUrl?.startsWith("data:image/jpeg;base64,")).toBe(true);

    const openHd = await previewSessionClipFrame({
      sessionId: swapped.sessionId,
      clipNo: 1,
      part: "open",
    });
    const endHd = await previewSessionClipFrame({
      sessionId: swapped.sessionId,
      clipNo: 1,
      part: "end",
    });
    expect(openHd.imageDataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(openHd.imageDataUrl.length).toBeGreaterThan(1500);
    expect(openHd.episodeNum).toBeGreaterThanOrEqual(1);
    expect(endHd.imageDataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("strictly redacts all API keys and Bearer tokens from diagnostic logs and exported bundles", () => {
    const rawSecret = "sk-live-superSecretToken987654321";
    const googleSecret = "AIzaSyD-TopSecretKey1234567890";
    expect(redactSensitiveText(`Bearer ${rawSecret}`)).not.toContain(rawSecret);
    expect(redactSensitiveText(`key=${googleSecret}`)).not.toContain(googleSecret);

    saveAppSettings({
      aiVendor: "deepseek",
      aiBaseUrl: "https://api.deepseek.com/v1",
      aiModel: "deepseek-chat",
      apiKey: rawSecret,
    });
    logDiagnostic("error", "test.redaction", `Request failed with Bearer ${rawSecret}`, {
      apiKey: rawSecret,
      nested: { authorization: `Bearer ${googleSecret}` },
    });

    const diagDir = path.join(tempRoot, "diag-out");
    const exported = exportAppDiagnostics(diagDir, "0.4.0");
    expect(fs.existsSync(exported.filePath)).toBe(true);
    expect(exported.entryCount).toBeGreaterThanOrEqual(1);

    const bundleText = fs.readFileSync(exported.filePath, "utf8");
    expect(bundleText).not.toContain(rawSecret);
    expect(bundleText).not.toContain(googleSecret);
    expect(bundleText).toContain("[REDACTED]");
  });

  it("stores independent encrypted API keys per vendor without overwriting other vendors on switch or clear", () => {
    saveAppSettings({
      aiVendor: "deepseek",
      aiBaseUrl: "https://api.deepseek.com/v1",
      aiModel: "deepseek-chat",
      apiKey: "sk-deepseek-11112222",
    });

    const afterGemini = saveAppSettings({
      aiVendor: "gemini",
      aiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      aiModel: "gemini-2.5-flash",
      apiKey: "AIza-gemini-33334444",
    });

    expect(afterGemini.aiVendor).toBe("gemini");
    expect(afterGemini.hasApiKey).toBe(true);
    expect(getRawApiKey("gemini")).toBe("AIza-gemini-33334444");
    expect(getRawApiKey("deepseek")).toBe("sk-deepseek-11112222");

    const dsProfile = afterGemini.vendorProfiles.find((p) => p.vendor === "deepseek");
    const gmProfile = afterGemini.vendorProfiles.find((p) => p.vendor === "gemini");
    expect(dsProfile?.hasApiKey).toBe(true);
    expect(gmProfile?.hasApiKey).toBe(true);

    // Clearing Gemini key must NOT erase DeepSeek key
    const afterClearGemini = saveAppSettings({ aiVendor: "gemini", apiKey: "__CLEAR__" });
    expect(afterClearGemini.hasApiKey).toBe(false);
    expect(getRawApiKey("gemini")).toBe("");
    expect(getRawApiKey("deepseek")).toBe("sk-deepseek-11112222");

    // Switching back to DeepSeek restores its saved key & model immediately
    const backToDs = saveAppSettings({ aiVendor: "deepseek" });
    expect(backToDs.aiVendor).toBe("deepseek");
    expect(backToDs.hasApiKey).toBe(true);
    expect(backToDs.aiModel).toBe("deepseek-chat");
    expect(getAppSettings().vendorProfiles.filter((p) => p.hasApiKey).length).toBe(1);
  });
});
