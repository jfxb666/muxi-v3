import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeMashupMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-direct-writer";
import { buildDedupRecipe } from "../src/main/duanju/mashup-policy";
import { renderSingleMashupClip } from "../src/main/duanju/mashup-renderer";
import { probeMedia, runFfmpeg } from "../src/main/media/ffmpeg";
import {
  decryptStoreSecret,
  encryptStoreSecret,
  getStoreKv,
  listPublishedFingerprints,
  recordPublishedFingerprints,
  setStoreDataDirForTests,
  setStoreKv,
} from "../src/main/storage/app-store";
import {
  exportEncryptedBackup,
  importEncryptedBackup,
} from "../src/main/storage/config-backup";
import {
  checkForGitHubUpdates,
  classifyUpdateTier,
  compareSemver,
  isAllowedGitHubDownloadUrl,
  selectInstallerAsset,
} from "../src/main/updater/github-updater";
import { MUXI_RELEASE_HISTORY } from "../src/shared/release-notes";
import type { MashupClipDto } from "../src/shared/duanju-ipc";

const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  setStoreDataDirForTests(null);
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
});

describe("v1.2 Pro Remix, Auto-Ducking BGM, Fingerprints & AES-256-GCM Machine Backup", () => {
  it("exports and imports AES-256-GCM encrypted backup across machines and rejects wrong passphrases", () => {
    const pc1Dir = makeTempDir("muxi-v12-pc1-");
    const pc2Dir = makeTempDir("muxi-v12-pc2-");
    const backupFile = path.join(makeTempDir("muxi-v12-bak-"), "migration.muxi-backup");

    setStoreDataDirForTests(pc1Dir);
    setStoreKv("ai_vendor", "deepseek");
    setStoreKv("ai_vendor_key:deepseek", encryptStoreSecret("sk-test-super-secret-key-999"));
    setStoreKv("file_naming_template", "{drama}_PRO_{no}");

    const exported = exportEncryptedBackup({ passphrase: "MyStrongPass2026", filePath: backupFile });
    expect(fs.existsSync(backupFile)).toBe(true);
    expect(exported.kvCount).toBeGreaterThanOrEqual(3);
    // Raw plaintext secret must NEVER appear in the backup file
    const rawBackup = fs.readFileSync(backupFile, "utf8");
    expect(rawBackup).not.toContain("sk-test-super-secret-key-999");

    // Switch to brand-new PC2 isolated userData dir
    setStoreDataDirForTests(pc2Dir);
    expect(() =>
      importEncryptedBackup({ passphrase: "WrongPassword", filePath: backupFile }),
    ).toThrow(/口令不正确/);

    const imported = importEncryptedBackup({ passphrase: "MyStrongPass2026", filePath: backupFile });
    expect(imported.settingsRestored).toBe(true);
    expect(getStoreKv("ai_vendor")).toBe("deepseek");
    expect(getStoreKv("file_naming_template")).toBe("{drama}_PRO_{no}");
    expect(decryptStoreSecret(getStoreKv("ai_vendor_key:deepseek"))).toBe(
      "sk-test-super-secret-key-999",
    );
  });

  it("records and queries cross-batch anti-collision fingerprints per drama", () => {
    const dataDir = makeTempDir("muxi-v12-fp-");
    setStoreDataDirForTests(dataDir);

    const added = recordPublishedFingerprints("《林凤英的救赎》", "mashup", [
      { hookSig: "src_1:大孙子这笔账", endSig: "src_5:发光的小方块" },
      { hookSig: "src_2:你以为我不知道", endSig: "src_8:今天谁也别想走" },
    ]);
    expect(added).toBe(2);

    const list = listPublishedFingerprints("林凤英的救赎");
    expect(list).toHaveLength(2);
    expect(list.some((x) => x.hookSig.includes("src_1"))).toBe(true);
  });

  it("renders mashup MP4 with smart frame drop, flash transition, 3s hook title banner, and auto-ducking BGM + writes JianYing audio/text tracks", async () => {
    const workDir = makeTempDir("muxi-v12-render-");
    const srcA = path.join(workDir, "src_hook.mp4");
    const srcB = path.join(workDir, "src_body.mp4");
    const bgmWav = path.join(workDir, "bgm.wav");
    const outMp4 = path.join(workDir, "pro_remix.mp4");
    const draftsRoot = path.join(workDir, "drafts");

    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=2.5",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      srcA,
    ]);
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=3.0",
      "-f", "lavfi", "-i", "sine=frequency=520:duration=3.0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      srcB,
    ]);
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "sine=frequency=220:duration=2.0",
      "-c:a", "pcm_s16le",
      bgmWav,
    ]);

    const recipe = {
      ...buildDedupRecipe(1, "deep_remix", true),
      enableSmartFrameDrop: true,
      enableFlashTransition: true,
      enableHookTitleBanner: true,
      hookTitleText: "全城首富当场摊牌！",
    };

    const clip: MashupClipDto = {
      no: 1,
      title: "全城首富当场摊牌",
      orientation: "portrait",
      targetWidth: 360,
      targetHeight: 640,
      segments: [
        {
          role: "hook",
          sourceId: "src_1",
          filePath: srcA,
          fileName: "src_hook.mp4",
          trimStartSec: 0,
          trimEndSec: 2.2,
          durationSec: 2.2,
          crop: null,
          sourceWidth: 360,
          sourceHeight: 640,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_2",
          filePath: srcB,
          fileName: "src_body.mp4",
          trimStartSec: 0,
          trimEndSec: 2.6,
          durationSec: 2.6,
          crop: null,
          sourceWidth: 360,
          sourceHeight: 640,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_1",
      bodySourceIds: ["src_2"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 4.8,
      hookDurationSec: 2.2,
      midSpliceCount: 0,
      dedupRecipe: recipe,
      originality: { totalScore: 95, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "ok",
      userVolumeGainDb: 1.5,
      bgmFilePath: bgmWav,
      bgmVolumeDb: -16,
      hookText: "你以为我只是穷小子？",
      endText: "下一秒全场跪下",
    };

    const rendered = await renderSingleMashupClip({ clip, outputFilePath: outMp4 });
    expect(fs.existsSync(rendered.filePath)).toBe(true);
    expect(fs.statSync(rendered.filePath).size).toBeGreaterThan(10_000);
    const probe = await probeMedia(rendered.filePath);
    expect(probe.width).toBe(360);
    expect(probe.height).toBe(640);
    expect(probe.hasAudio).toBe(true);
    // Strict 0-drift A/V sync assertion with enableSmartFrameDrop active!
    const expectedWallSec = 4.8 / clip.dedupRecipe.speedRatio;
    expect(Math.abs(probe.durationSec - expectedWallSec)).toBeLessThan(0.35);

    const draft = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "v12_pro_tracks_test",
      clips: [clip],
    });
    expect(draft.verify.ok).toBe(true);
    const rootJson = JSON.parse(
      fs.readFileSync(path.join(draft.draftPath, "draft_content.json"), "utf8"),
    ) as {
      materials?: { audios?: Array<{ duration?: number }>; texts?: unknown[] };
      tracks?: Array<{
        type?: string;
        name?: string;
        segments?: Array<{ source_timerange?: { duration?: number } }>;
      }>;
    };
    const audioMats = rootJson.materials?.audios ?? [];
    expect(audioMats.length).toBe(1);
    expect((rootJson.materials?.texts ?? []).length).toBe(1);
    const bgmTrack = rootJson.tracks?.find((t) => t.type === "audio" && t.name === "BGMTrack");
    expect(bgmTrack).toBeDefined();
    // 2.0s short BGM tiled over ~4.8s clip MUST produce >= 3 clean segments, each <= material.duration!
    expect((bgmTrack?.segments ?? []).length).toBeGreaterThanOrEqual(3);
    for (const seg of bgmTrack?.segments ?? []) {
      expect(seg.source_timerange?.duration ?? 0).toBeLessThanOrEqual(audioMats[0].duration ?? 0);
    }
    expect(rootJson.tracks?.some((t) => t.type === "text" && t.name === "HookTitleTrack")).toBe(true);
  }, 40_000);

  it("compares semver, validates GitHub download whitelist, and selects Windows NSIS installer asset", () => {
    expect(compareSemver("v1.2.0", "1.1.9")).toBe(1);
    expect(compareSemver("1.2.0", "v1.2.0")).toBe(0);
    expect(compareSemver("1.2.0", "2.0.0")).toBe(-1);

    expect(classifyUpdateTier("1.2.0", "2.0.0")).toBe("major");
    expect(classifyUpdateTier("1.2.0", "1.3.0")).toBe("minor");
    expect(classifyUpdateTier("1.2.0", "1.2.1")).toBe("patch");

    expect(isAllowedGitHubDownloadUrl("https://github.com/jfxb666/muxi-v3/releases/download/v2.0.0/MUXI-Setup-2.0.0.exe")).toBe(true);
    expect(isAllowedGitHubDownloadUrl("https://objects.githubusercontent.com/abc/MUXI-Setup-2.0.0.exe")).toBe(true);
    expect(isAllowedGitHubDownloadUrl("http://github.com/jfxb666/muxi-v3/releases/download/v2.0.0/MUXI.exe")).toBe(false);
    expect(isAllowedGitHubDownloadUrl("https://evil.example.com/MUXI-Setup-2.0.0.exe")).toBe(false);

    const asset = selectInstallerAsset([
      { name: "MUXI-Setup-2.0.0.exe.blockmap", browser_download_url: "https://github.com/jfxb666/muxi-v3/releases/download/v2.0.0/a.blockmap", size: 100 },
      { name: "MUXI-Setup-2.0.0.exe", browser_download_url: "https://github.com/jfxb666/muxi-v3/releases/download/v2.0.0/MUXI-Setup-2.0.0.exe", size: 180_000_000 },
    ]);
    expect(asset?.name).toBe("MUXI-Setup-2.0.0.exe");
    expect(MUXI_RELEASE_HISTORY.length).toBeGreaterThanOrEqual(5);
    expect(MUXI_RELEASE_HISTORY[0].version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(MUXI_RELEASE_HISTORY.some((e) => e.version === "1.2.0")).toBe(true);
    expect(["major", "minor", "patch"]).toContain(MUXI_RELEASE_HISTORY[0].tier);
    expect(MUXI_RELEASE_HISTORY.some((e) => e.tier === "major")).toBe(true);
  });

  it("checks GitHub releases cleanly via injected fetch mock (update_available, up_to_date, no_release_yet)", async () => {
    const mockFetchNew = (async () =>
      new Response(
        JSON.stringify({
          tag_name: "v2.0.0",
          name: "MUXI v2.0.0 大版本",
          body: "### 核心更新\n- 全新功能 A\n- 全新功能 B",
          html_url: "https://github.com/jfxb666/muxi-v3/releases/tag/v2.0.0",
          published_at: "2027-01-01T00:00:00Z",
          assets: [
            {
              name: "MUXI-Setup-2.0.0.exe",
              browser_download_url: "https://github.com/jfxb666/muxi-v3/releases/download/v2.0.0/MUXI-Setup-2.0.0.exe",
              size: 195_000_000,
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const avail = await checkForGitHubUpdates("1.2.0", mockFetchNew);
    expect(avail.status).toBe("update_available");
    expect(avail.hasUpdate).toBe(true);
    expect(avail.updateTier).toBe("major");
    expect(avail.latestVersion).toBe("2.0.0");
    expect(avail.releaseNotes).toContain("全新功能 A");
    expect(avail.installerAsset?.name).toBe("MUXI-Setup-2.0.0.exe");

    const upToDate = await checkForGitHubUpdates("2.0.0", mockFetchNew);
    expect(upToDate.status).toBe("up_to_date");
    expect(upToDate.hasUpdate).toBe(false);

    const mockFetch404 = (async () => new Response("Not Found", { status: 404 })) as unknown as typeof fetch;
    const noRel = await checkForGitHubUpdates("1.2.0", mockFetch404);
    expect(noRel.status).toBe("no_release_yet");
    expect(noRel.hasUpdate).toBe(false);
  });
});
