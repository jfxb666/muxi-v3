import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aiChatCompletionWithFallback, setAiGatewayTestTransport } from "../src/main/duanju/ai-gateway";
import {
  detectLocalMagpieConfig,
  exportProvidersRedactedJson,
  getAiProviderRegistry,
  importFromLocalMagpie,
  importProvidersFromPayload,
  resolveAiRouteCandidates,
  saveAiRouting,
  upsertAiProvider,
} from "../src/main/duanju/ai-provider-registry";
import {
  detectVideoActiveCrop,
  guessDramaTitleFromFolder,
  scanMashupBatchRoot,
} from "../src/main/duanju/mashup-analyzer";
import {
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  generateMashupPlanSession,
  removeAssetBankEntry,
  saveNewAssetBankEntry,
  updateMashupClip,
} from "../src/main/duanju/mashup-series";
import { probeMedia, runFfmpeg } from "../src/main/media/ffmpeg";
import {
  closeAppStore,
  listAssetBankEntries,
  listRecentPlanSessions,
  saveAppSettings,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

describe("MUXI v0.6: Magpie Multi-Provider Registry, Failover, Mashup Analyzer/Planner/Renderer & Asset Bank", () => {
  let tempRoot = "";

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v06-suite-"));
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

  it("migrates legacy 6 vendor slots losslessly and supports unlimited custom providers + multi-model manual import", () => {
    saveAppSettings({
      aiVendor: "deepseek",
      aiBaseUrl: "https://api.deepseek.com/v1",
      aiModel: "deepseek-chat",
      apiKey: "sk-legacy-1234567890abcdef",
    });

    const initial = getAiProviderRegistry();
    const ds = initial.providers.find((p) => p.id === "deepseek");
    expect(ds?.keys.some((k) => k.hasKey)).toBe(true);
    expect(initial.routing.primaryText).toBe("deepseek::deepseek-chat");

    // Add TWO completely separate custom relay providers with multiple custom models each
    upsertAiProvider({
      id: "relay_one",
      name: "中转1",
      kind: "custom",
      baseUrl: "https://relay-one.example.test/v1",
      keys: [{ id: "k1", label: "主密钥", apiKey: "sk-relay-one-secret12345", enabled: true }],
      models: [
        { id: "DeepSeek-V4.1-Flash 小力孩AI", enabled: true, supportsVision: true, supportsReasoning: "auto" },
        { id: "claude-sonnet-custom", enabled: true, supportsVision: "auto", supportsReasoning: "auto" },
      ],
    });
    const afterTwo = upsertAiProvider({
      id: "relay_opc",
      name: "opc",
      kind: "custom",
      baseUrl: "https://opc.example.test/v1",
      keys: [{ id: "k1", label: "work", apiKey: "sk-opc-secret987654321", enabled: true }],
      models: [
        { id: "gemini-3.8-flash", enabled: true, supportsVision: true, supportsReasoning: "auto" },
        { id: "glm-5.3-flash", enabled: true, supportsVision: false, supportsReasoning: "auto" },
      ],
    });

    const r1 = afterTwo.providers.find((p) => p.id === "relay_one");
    const r2 = afterTwo.providers.find((p) => p.id === "relay_opc");
    expect(r1?.models.length).toBe(2);
    expect(r2?.models.length).toBe(2);
    expect(r1?.keys[0].hasKey).toBe(true);
    expect(r2?.keys[0].hasKey).toBe(true);

    // Exported redacted JSON must NEVER contain any raw API keys!
    const exported = exportProvidersRedactedJson();
    expect(exported.providerCount).toBeGreaterThanOrEqual(7);
    expect(exported.json).not.toContain("sk-legacy-1234567890abcdef");
    expect(exported.json).not.toContain("sk-relay-one-secret12345");
    expect(exported.json).not.toContain("sk-opc-secret987654321");
  });

  it("imports from Magpie share links, JSON payloads, and read-only local Magpie config without mutating source", () => {
    // 1. Magpie share link import
    const linkRes = importProvidersFromPayload(
      "https://usemagpie.ai/import#name=LinkRelay&chat=https://link-relay.test/v1&key=sk-linkkey1234567890&models=model-alpha,model-beta",
    );
    expect(linkRes.ok).toBe(true);
    expect(linkRes.importedProviders).toBe(1);
    expect(linkRes.importedModels).toBe(2);

    // 2. Simulated local Magpie config directory (read-only)
    const fakeMagpieDir = path.join(tempRoot, "fake-magpie");
    fs.mkdirSync(fakeMagpieDir, { recursive: true });
    const providersPath = path.join(fakeMagpieDir, "providers.json");
    const settingsPath = path.join(fakeMagpieDir, "settings.json");
    const origProvidersJson = JSON.stringify(
      {
        providers: [
          {
            id: "plugin-only-no-url",
            name: "PluginOnly",
            key: "",
            models: ["x"],
          },
          {
            id: "77625",
            name: "77625中转",
            chat: "https://77625.example.test/v1",
            key: "sk-77625-supersecret1234",
            models: ["gemini-4-a", "x-deepseek-v4"],
          },
        ],
      },
      null,
      2,
    );
    fs.writeFileSync(providersPath, origProvidersJson, "utf8");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ modelImages: { "77625/gemini-4-a": true } }),
      "utf8",
    );

    const detected = detectLocalMagpieConfig(providersPath);
    expect(detected.found).toBe(true);
    expect(detected.providers.length).toBe(1); // plugin-only entry skipped
    expect(detected.providers[0].id).toBe("77625");
    expect(detected.providers[0].visionModels).toEqual(["gemini-4-a"]);
    expect(detected.providers[0].keyMasked).not.toContain("supersecret1234");

    const impRes = importFromLocalMagpie(["77625"], providersPath);
    expect(impRes.ok).toBe(true);
    expect(impRes.importedProviders).toBe(1);
    expect(impRes.importedModels).toBe(2);
    // Source file strictly untouched
    expect(fs.readFileSync(providersPath, "utf8")).toBe(origProvidersJson);

    const importedProv = impRes.registry.providers.find((p) => p.id === "magpie_77625");
    expect(importedProv?.models.find((m) => m.id === "gemini-4-a")?.supportsVision).toBe(true);
  });

  it("automatically fails over to fallbackChain provider when primary returns HTTP 429", async () => {
    upsertAiProvider({
      id: "p_primary",
      name: "主中转站",
      kind: "custom",
      baseUrl: "https://primary.test/v1",
      keys: [{ id: "k1", label: "k1", apiKey: "sk-primary-1234567890", enabled: true }],
      models: [{ id: "m-primary", enabled: true, supportsVision: false, supportsReasoning: "auto" }],
    });
    upsertAiProvider({
      id: "p_backup",
      name: "备用中转站",
      kind: "custom",
      baseUrl: "https://backup.test/v1",
      keys: [{ id: "k1", label: "k1", apiKey: "sk-backup-1234567890", enabled: true }],
      models: [{ id: "m-backup", enabled: true, supportsVision: false, supportsReasoning: "auto" }],
    });
    saveAiRouting({
      primaryText: "p_primary::m-primary",
      primaryVision: null,
      fallbackChain: ["p_backup::m-backup"],
    });

    const hitUrls: string[] = [];
    setAiGatewayTestTransport(async (url) => {
      hitUrls.push(url);
      if (url.includes("primary.test")) {
        return new Response("rate limited", { status: 429 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }, 0);

    const cands = resolveAiRouteCandidates("text");
    expect(cands.map((c) => c.providerId)).toEqual(["p_primary", "p_backup"]);

    const res = await aiChatCompletionWithFallback({
      candidates: cands,
      messages: [{ role: "user", content: "ping" }],
      maxRetriesPerCandidate: 0,
    });
    expect(res.usedProviderId).toBe("p_backup");
    expect(res.usedModel).toBe("m-backup");
    expect(res.failoverLogs.length).toBe(1);
    expect(hitUrls.some((u) => u.includes("primary.test"))).toBe(true);
    expect(hitUrls.some((u) => u.includes("backup.test"))).toBe(true);
  });

  it("scans parent batch folders and guesses real drama titles from numeric directories", () => {
    const batchRoot = path.join(tempRoot, "batch-root");
    fs.mkdirSync(path.join(batchRoot, "10"), { recursive: true });
    fs.mkdirSync(path.join(batchRoot, "6"), { recursive: true });
    fs.writeFileSync(path.join(batchRoot, "10", "左卫门剧场_#五块钱的修路风波 #短剧推荐.mp4"), "fake");
    fs.writeFileSync(path.join(batchRoot, "10", "爆爆火_#五块钱的修路风波.mp4"), "fake");
    fs.writeFileSync(path.join(batchRoot, "6", "十年_《八零姐妹：生恩养恩都是恩》.mp4"), "fake");

    const list = scanMashupBatchRoot(batchRoot);
    expect(list.length).toBe(2);
    expect(list.find((x) => x.folderName === "10")?.guessedDramaTitle).toBe("五块钱的修路风波");
    expect(list.find((x) => x.folderName === "6")?.guessedDramaTitle).toBe("八零姐妹：生恩养恩都是恩");
    expect(guessDramaTitleFromFolder("D:\\抖音素材下载\\9", ["启瑞_#风雪花棚手艺立身#新剧来袭.mp4"])).toBe(
      "风雪花棚手艺立身",
    );
  });

  it("deduplicates downloads, detects & fixes double-letterbox black bars, renders clean MP4 + JianYing draft, and persists Asset Bank", async () => {
    const srcDir = path.join(tempRoot, "mashup-src");
    fs.mkdirSync(srcDir, { recursive: true });

    const srcA = path.join(srcDir, "a_portrait_#测试修路.mp4");
    const srcACopy = path.join(srcDir, "a_portrait_dup_#测试修路.mp4");
    const srcBLetterboxed = path.join(srcDir, "b_fake_portrait_16x9_#测试修路.mp4");

    // 1. Portrait 360x640 full-frame blue video (10s)
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=0x2563eb:s=360x640:r=30:d=10",
      "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:duration=10",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-shortest", srcA,
    ]);
    // 2. Exact duplicate download of srcA
    fs.copyFileSync(srcA, srcACopy);

    // 3. Letterboxed portrait container (360x640) holding a centered 16:9 360x202 orange picture (reproduces 狩猎北大荒-5/-6!)
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=0xf97316:s=360x202:r=30:d=10",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=10",
      "-vf", "pad=360:640:0:219:black",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-shortest", srcBLetterboxed,
    ]);

    const session = await generateMashupPlanSession({
      sourcesDir: srcDir,
      clipCount: 2,
      minDurationSec: 5,
      maxDurationSec: 12,
      depthMode: "deep_remix",
      orientationMode: "auto_group",
      useAiRanking: false,
      skipWhisper: true,
      enableTransitionWhoosh: true,
    });

    expect(session.workflowKind).toBe("mashup");
    expect(session.validation.duplicateSourcesSkipped).toBe(1);
    expect(session.validation.blackBarSourcesFixed).toBe(1);
    const letterSrc = session.sources.find((s) => s.fileName.includes("b_fake_portrait"));
    expect(letterSrc?.activeCrop).not.toBeNull();
    expect(letterSrc?.effectiveOrientation).toBe("landscape");
    expect(session.clips.length).toBeGreaterThanOrEqual(2);
    expect(session.clips.every((c) => c.dedupRecipe.horizontalFlip === false)).toBe(true);
    expect(session.clips.every((c) => c.dedupRecipe.speedRatio !== 1.0)).toBe(true);

    // Verify recent sessions list shows workflowKind === "mashup"
    const recents = listRecentPlanSessions();
    expect(recents.some((r) => r.sessionId === session.sessionId && r.workflowKind === "mashup")).toBe(true);

    // Verify updateMashupClip mutates title cleanly
    const updated = await updateMashupClip({ sessionId: session.sessionId, clipNo: 1, title: "手动改名混剪01" });
    expect(updated.clips[0].title).toBe("手动改名混剪01");

    // Export JianYing multi-timeline mashup draft
    const draftsRoot = path.join(tempRoot, "drafts");
    const draftRes = await exportMashupSessionToJianyingDraft({
      sessionId: session.sessionId,
      draftsRoot,
      includeAuditBundle: true,
    });
    expect(draftRes.verify.ok).toBe(true);
    expect(draftRes.timelineCount).toBe(session.clips.length);
    expect(draftRes.auditBundleDir && fs.existsSync(draftRes.auditBundleDir)).toBe(true);

    // Export rendered MP4 for the landscape clip (formerly letterboxed!) and verify ZERO double-letterbox!
    const landscapeClip = session.clips.find((c) => c.orientation === "landscape")!;
    expect(landscapeClip).toBeDefined();
    const mp4Out = path.join(tempRoot, "mp4-out");
    const mp4Res = await exportMashupSessionToMp4({
      sessionId: session.sessionId,
      outputDir: mp4Out,
      clipNumbers: [landscapeClip.no],
      includeAuditBundle: true,
    });
    expect(mp4Res.exportedFiles.length).toBe(1);
    const outFile = mp4Res.exportedFiles[0].filePath;
    expect(fs.existsSync(outFile)).toBe(true);
    const probe = await probeMedia(outFile);
    expect(probe.width).toBe(1920);
    expect(probe.height).toBe(1080);
    const afterCrop = await detectVideoActiveCrop(outFile, probe.durationSec, probe.width, probe.height);
    expect(afterCrop).toBeNull(); // ZERO double-letterbox black void!

    // Asset Bank CRUD
    const savedBank = await saveNewAssetBankEntry({
      kind: "hook",
      label: "测试爆款前贴",
      filePath: srcA,
    });
    expect(savedBank.length).toBe(1);
    expect(savedBank[0].orientation).toBe("portrait");
    expect(listAssetBankEntries().length).toBe(1);
    const afterDel = removeAssetBankEntry(savedBank[0].id);
    expect(afterDel.length).toBe(0);
  });
});
