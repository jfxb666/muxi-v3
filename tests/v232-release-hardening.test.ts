import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportProvidersRedactedJson, getAiProviderRegistry, upsertAiProvider } from "../src/main/duanju/ai-provider-registry";
import {
  checkForGitHubUpdates,
  downloadAndLaunchGitHubUpdate,
  extractExpectedSha256,
  isAllowedGitHubReleasePageUrl,
  selectInstallerAsset,
  verifyWindowsInstaller,
} from "../src/main/updater/github-updater";
import { closeAppStore, setStoreDataDirForTests } from "../src/main/storage/app-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows may release a SQLite handle shortly after the test finishes.
    }
  }
});

describe("v2.3.2 release hardening", () => {
  it("only offers automatic installation when official SHA-256 sources agree", async () => {
    const name = "MUXI-Setup-2.3.2.exe";
    const prefix = "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/";
    const hash = "a".repeat(64);
    const check = async (digest: string, sums: string) => {
      const release = {
        tag_name: "v2.3.2",
        body: name + " sha256: " + hash,
        assets: [
          { name, browser_download_url: prefix + name, digest },
          { name: "SHA256SUMS.txt", browser_download_url: prefix + "SHA256SUMS.txt" },
        ],
      };
      const result = await checkForGitHubUpdates("2.3.1", async (url) =>
        String(url).endsWith("SHA256SUMS.txt") ? new Response(sums) : Response.json(release),
      );
      expect(result.hasUpdate).toBe(true);
      return result.installerAsset?.expectedSha256;
    };
    const valid = hash + "  " + name;
    expect(await check("sha256:" + hash, valid)).toBe(hash);
    expect(await check("sha256:" + "b".repeat(64), valid)).toBeNull();
    expect(await check("sha256:" + hash, "")).toBeNull();
    expect(await check("sha256:" + hash, valid + "\n" + "b".repeat(64) + "  " + name)).toBeNull();
  });

  it.runIf(process.platform === "win32")("blocks an unsigned Windows executable before launch", async () => {
    const dir = makeTempDir("muxi-signing-");
    setStoreDataDirForTests(dir);
    const file = path.join(dir, "unsigned [test].exe");
    fs.writeFileSync(file, "MZ test");
    await expect(verifyWindowsInstaller(file)).rejects.toThrow(/Authenticode/);
  });

  it("only accepts complete checksums for the selected installer and rejects off-site redirects", async () => {
    setStoreDataDirForTests(makeTempDir("muxi-release-"));
    const fileName = "MUXI-Setup-2.3.2.exe";
    const hash = "a".repeat(64);
    expect(extractExpectedSha256(undefined, fileName, hash + "  other.exe")).toBeNull();
    expect(extractExpectedSha256(fileName + " sha256: " + hash + "1", fileName)).toBeNull();
    expect(extractExpectedSha256(fileName + " sha256: " + hash, fileName)).toBe(hash);
    await expect(downloadAndLaunchGitHubUpdate({
      downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/" + fileName,
      fileName,
      expectedSha256: hash,
      fetchImpl: async () => Response.redirect("https://example.org/installer.exe"),
      launchFile: async () => { throw new Error("Unexpected installer launch"); },
    })).rejects.toThrow(/重定向/);
  });

  it("binds release pages and installers to the official repository, tag and filename", () => {
    const repo = "https://github.com/jfxb666/muxi-v3";
    const name = "MUXI-Setup-2.3.2.exe";
    expect(isAllowedGitHubReleasePageUrl(repo + "/releases/tag/v2.3.2")).toBe(true);
    expect(isAllowedGitHubReleasePageUrl(repo + "-fork/releases")).toBe(false);
    for (const browser_download_url of [
      repo + "-fork/releases/download/v2.3.2/" + name,
      repo + "/releases/download/v2.3.1/" + name,
      repo + "/releases/download/v2.3.2/other.exe",
    ]) {
      expect(selectInstallerAsset([{ name, browser_download_url }])).toBeNull();
    }
  });

  it("ships a production CSP without inline scripts", () => {
    const html = fs.readFileSync(path.join(process.cwd(), "src/renderer/index.html"), "utf8");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).not.toMatch(/<script>\s*\(\(\) =>/);
  });

  it("requires code signing in the release electron-builder profile", () => {
    const config = fs.readFileSync(path.join(process.cwd(), "electron-builder.release.config.cjs"), "utf8");
    expect(config).toContain("forceCodeSigning: true");
  });

  it("sets the output directory only in the release profile to avoid merging build arrays twice", () => {
    const workflow = fs.readFileSync(".github/workflows/release.yml", "utf8");
    const config = fs.readFileSync("electron-builder.release.config.cjs", "utf8");
    expect(workflow).toContain("--config electron-builder.release.config.cjs");
    expect(workflow).not.toContain("--config.directories.output");

    const build = {
      directories: { output: "default", buildResources: "icons" },
      files: ["dist/**"],
      extraResources: ["whisper"],
      publish: [{ provider: "github" }],
      win: { target: "nsis" },
    };
    const loadPackage = (name: string) => {
      expect(name).toBe("./package.json");
      return { build };
    };
    const profile = { exports: {}, require: loadPackage };
    runInNewContext(config, { module: profile, require: loadPackage });
    expect(profile.exports).toEqual({
      ...build,
      directories: { output: "out-release", buildResources: "icons" },
      win: { target: "nsis", forceCodeSigning: true },
    });
  });

  it("uses an exact changelog tag, workspace paths and a newline-terminated checksum", () => {
    const workflow = fs.readFileSync(".github/workflows/release.yml", "utf8");
    expect(workflow).toContain("## $escapedTag(?:\\s|$)");
    expect(workflow).toContain('Join-Path $PWD "CHANGELOG.md"');
    expect(workflow).toContain('Join-Path $PWD "out-release/RELEASE_NOTES.md"');
    expect(workflow).not.toMatch(/SHA256SUMS\.txt[^\n]*-NoNewline/);
  });

  it("redacts sensitive provider headers without changing the stored headers", () => {
    const dir = makeTempDir("muxi-provider-export-");
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    setStoreDataDirForTests(dir);
    const names = ["Authorization", "X-Api-Key", "x-TOKEN", "X-Secret-Id", "Cookie", "X-Signature"];
    const customHeaders = {
      ...Object.fromEntries(names.map((name) => [name, "test-value-alpha"])),
      "X-Region": "west",
    };
    upsertAiProvider({
      id: "headers-test",
      name: "Header export",
      kind: "custom",
      apiFormat: "openai_chat",
      baseUrl: "https://example.org/v1",
      keys: [],
      models: [],
      customHeaders,
      enabled: true,
    });
    const { json } = exportProvidersRedactedJson();
    expect(json).not.toContain("test-value-alpha");
    const { providers } = JSON.parse(json);
    expect(providers.find((p: { id: string }) => p.id === "headers-test").headers).toEqual({
      ...Object.fromEntries(names.map((name) => [name, "[REDACTED]"])),
      "X-Region": "west",
    });
    const stored = getAiProviderRegistry().providers.find((p) => p.id === "headers-test");
    expect(stored?.customHeaders).toEqual(customHeaders);
  });

  it("refuses to launch an installer when the release has no expected SHA-256", async () => {
    const dataDir = makeTempDir("muxi-v232-updater-");
    setStoreDataDirForTests(dataDir);
    const payload = Buffer.from("MZ-test-installer", "utf8");
    let launched = false;

    await expect(
      downloadAndLaunchGitHubUpdate({
        downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/MUXI-Setup-2.3.2.exe",
        fileName: "MUXI-Setup-2.3.2.exe",
        fetchImpl: async () =>
          new Response(new Uint8Array(payload), {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
        launchFile: async () => {
          launched = true;
          return "";
        },
      }),
    ).rejects.toThrow(/SHA-256 校验值缺失/);

    expect(launched).toBe(false);
  });

  it("refuses to launch an installer when the expected SHA-256 is malformed", async () => {
    const dataDir = makeTempDir("muxi-v232-updater-");
    setStoreDataDirForTests(dataDir);
    const payload = Buffer.from("MZ-test-installer", "utf8");
    const validHash = crypto.createHash("sha256").update(payload).digest("hex");
    let launched = false;

    await expect(
      downloadAndLaunchGitHubUpdate({
        downloadUrl: "https://github.com/jfxb666/muxi-v3/releases/download/v2.3.2/MUXI-Setup-2.3.2.exe",
        fileName: "MUXI-Setup-2.3.2.exe",
        expectedSha256: validHash.slice(0, 63) + "z",
        fetchImpl: async () =>
          new Response(new Uint8Array(payload), {
            status: 200,
            headers: { "content-length": String(payload.byteLength) },
          }),
        launchFile: async () => {
          launched = true;
          return "";
        },
      }),
    ).rejects.toThrow(/SHA-256 校验值格式无效/);

    expect(launched).toBe(false);
  });
});
