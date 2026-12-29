import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { handleTrusted } from "../../src/main/ipc/ipc-helpers";
import { getAppSettings, setStoreDataDirForTests } from "../../src/main/storage/app-store";
import {
  exportDiagnosticBundle, logDiagnostic, readRecentDiagnosticLogs, redactSensitiveText,
} from "../../src/main/storage/diagnostic-log";
import { IPC_CHANNELS, inferUiErrorCode, redactUiMessage, toSafeUiError } from "../../src/shared/duanju-ipc";

let root: string;
type Listener = (event: unknown, input?: unknown) => unknown;
const listeners = new Map<string, Listener>();
vi.mock("electron", () => ({
  app: { isPackaged: true, getAppPath: () => root },
  BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
  ipcMain: {
    removeHandler: (channel: string) => listeners.delete(channel),
    handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
  },
}));

function trustedEvent() {
  const url = pathToFileURL(path.join(root, "dist", "renderer", "index.html")).href;
  const frame = { parent: null, routingId: 1, processId: 1, url };
  return { sender: { mainFrame: frame }, senderFrame: frame };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-lane-d-"));
  setStoreDataDirForTests(root);
});

afterEach(() => {
  listeners.clear();
  setStoreDataDirForTests(null);
  fs.rmSync(root, { recursive: true, force: true });
});

describe("UI error contract", () => {
  it("removes credentials from messages while preserving ordinary error text", () => {
    for (const msg of ["invalid backup", "素材目录不存在，请重新选择。", "任务 skipped_cache"]) {
      expect(redactUiMessage(msg)).toBe(msg);
    }
    const marker = "fixture";
    const credentials = [
      ...["sk-", "rk-", "pk-", "ghp_", "AIza", "Bearer "].map((prefix) => prefix + marker),
      ...["PRIVATE", "RSA PRIVATE", "OPENSSH PRIVATE"].map((kind) =>
        ["-----BEGIN " + kind + " KEY-----", marker, "-----END " + kind + " KEY-----"].join("\n")),
      'password="' + marker + ' with spaces"', "token=" + marker, "apiKey=" + marker,
      '{"api_key":"' + marker + '"}', "Authorization: Basic " + marker, "Cookie: a=1; b=" + marker,
    ];
    for (const credential of credentials) {
      const safe = redactUiMessage("请求失败 " + credential);
      expect(safe).toContain("请求失败");
      expect(safe.includes(marker)).toBe(false);
    }
  });

  it.each([
    ["无法打开素材目录", "source_missing"], ["Source path not found", "source_missing"],
    ["FFmpeg 路径不可用", "environment_missing"], ["Whisper model missing", "environment_missing"],
    ["缺少 OCR 语言包", "environment_missing"], ["剪映草稿目录不存在", "jianying_unavailable"],
    ["覆盖输出目录", "output_path_conflict"], ["Output path conflict", "output_path_conflict"],
    ["没有选中任何要导出的成片", "no_clips"], ["No clips selected", "no_clips"],
    ["质量红线：开头重复", "duplicate_opening"], ["duplicate ending", "duplicate_ending"],
    ["接缝异常", "seam_anomaly"], ["成片质量未通过", "quality_redline"],
    ["尚未体检", "quality_unchecked"], ["质量警告", "quality_warning"],
    ["项目已经更新，请刷新后重新导出", "revision_stale"],
    ["请先确认云端处理授权", "cloud_authorization_unconfirmed"],
    ["已超过预算限额", "task_failed"], ["TASK_CANCELLED", "task_failed"],
    ["请求超时", "task_failed_recoverable"], ["connection timed out", "task_failed_recoverable"],
    ["invalid backup", "unknown"],
  ])("maps %s to the workflow code %s", (message, expected) => {
    expect(inferUiErrorCode(message)).toBe(expected);
  });

  it("creates stable DTOs for errors, plain strings and opaque thrown values", () => {
    expect(toSafeUiError(new Error("请求超时 token=fixture"))).toEqual({
      code: "task_failed_recoverable", retryable: true, diagnosticId: expect.stringMatching(/^diag_[0-9a-f]{12}$/),
      safeMessage: "请求超时 token=[REDACTED]",
    });
    expect(toSafeUiError("invalid backup", { code: "task_failed", retryable: true, diagnosticId: "diag_test" }))
      .toEqual({ code: "task_failed", retryable: true, diagnosticId: "diag_test", safeMessage: "invalid backup" });
    expect(toSafeUiError("timeout", { retryable: false }).retryable).toBe(false);
    const opaque = toSafeUiError({ detail: "fixture", toString() { throw new Error("unexpected conversion"); } });
    expect(opaque).toMatchObject({ code: "unknown", safeMessage: "未知错误", retryable: false });
    expect(toSafeUiError(null).diagnosticId).not.toBe(opaque.diagnosticId);
  });
});

describe("trusted IPC boundary", () => {
  it("keeps the original success value and checks sender and schema before entering a handler", () => {
    const value = { cancelled: true };
    handleTrusted("cancelActiveTask", () => value);
    const invoke = listeners.get(IPC_CHANNELS.cancelActiveTask)!;
    expect(invoke(trustedEvent())).toBe(value);
    expect(() => invoke({ ...trustedEvent(), senderFrame: null }, "extra")).toThrow("拒绝来自非主 Frame");
    expect(() => invoke(trustedEvent(), "extra")).toThrow(ZodError);
    expect(readRecentDiagnosticLogs()).toEqual([]);
  });

  it("links a redacted async handler error to exactly one diagnostic", async () => {
    handleTrusted("getRunLedger", async () => { throw new Error("请求超时 password=fixture"); });
    const invoke = listeners.get(IPC_CHANNELS.getRunLedger)!;
    const result = Promise.resolve(invoke(trustedEvent(), "session"));
    await expect(result).rejects.toThrow("请求超时 password=[REDACTED]");
    const dto = {
      code: "task_failed_recoverable", safeMessage: "请求超时 password=[REDACTED]", retryable: true,
      diagnosticId: expect.stringMatching(/^diag_[0-9a-f]{12}$/),
    };
    await expect(result).rejects.toMatchObject(dto);
    const logs = readRecentDiagnosticLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ scope: "ipc", meta: { channel: "getRunLedger", ...dto } });
    await expect(result).rejects.toHaveProperty("diagnosticId", logs[0].meta?.diagnosticId);
    expect(JSON.stringify(logs)).not.toContain("fixture");
  });

  it("keeps sync exceptions catchable as Error with their original safe message", () => {
    handleTrusted("getSettings", () => { throw "invalid backup"; });
    const invoke = listeners.get(IPC_CHANNELS.getSettings)!;
    expect(() => invoke(trustedEvent())).toThrow(Error);
    expect(readRecentDiagnosticLogs()[0]?.meta).toMatchObject({ code: "unknown", safeMessage: "invalid backup" });
  });
});

describe("diagnostic artifacts", () => {
  it("redacts nested credentials and multiline secrets before serializing valid JSON", () => {
    const block = ["-----BEGIN EC PRIVATE KEY-----", "fixture", "-----END EC PRIVATE KEY-----"].join("\n");
    const raw = JSON.stringify({
      headers: { Authorization: "fixture", Cookie: "fixture" },
      list: [{ password: "fixture", accessToken: "fixture", detail: "token=fixture" }, block],
      totalTokens: 48, status: "skipped_cache",
    });
    const safe = redactSensitiveText(raw);
    expect(JSON.parse(safe)).toMatchObject({ totalTokens: 48, status: "skipped_cache" });
    expect(safe).not.toMatch(/fixture|PRIVATE KEY/);
    expect(redactSensitiveText("请求失败 password=fixture")).toBe("请求失败 password=[REDACTED]");
  });

  it("exports only safe environment, settings and log fields, including legacy log lines", () => {
    const hidden = "private-fixture";
    const headers = { Authorization: hidden, Cookie: hidden };
    logDiagnostic("error", "ipc", "密码错误 password=" + hidden, {
      channel: "getSettings", diagnosticId: "diag_test", stack: hidden, nested: headers,
    });
    const file = path.join(root, "logs", "muxi.log");
    expect(fs.readFileSync(file, "utf8")).not.toContain(hidden);
    fs.appendFileSync(file, JSON.stringify({
      ts: new Date().toISOString(), level: "warn", scope: "legacy", message: "Cookie: " + hidden,
      meta: { ...headers, detail: hidden, other: { raw: hidden } }, extras: hidden,
    }) + "\n");
    const settings = {
      ...getAppSettings(), ...headers, aiBaseUrl: hidden, apiKeyMasked: hidden, httpProxyUrl: hidden,
      draftsRoot: hidden, hasApiKey: true, vendorProfiles: getAppSettings().vendorProfiles.map((vendor) => ({
        ...vendor, ...headers, baseUrl: hidden, apiKeyMasked: hidden,
      })),
    };
    const env = {
      ...headers, appVersion: "1.0", ffmpegPath: hidden, ffmpegAvailable: true, ffprobePath: hidden,
      ffprobeAvailable: true, whisperAvailable: false, ocrAvailable: false, detectedDraftsRoot: hidden,
      jianyingRunning: false, jianyingExePath: hidden, aiConfigured: false, aiCapability: "text_chat" as const,
      aiVendorLabel: "", aiModel: "", aiVisionVerified: null,
    };
    const bundle = exportDiagnosticBundle({ env, settings });
    const raw = fs.readFileSync(bundle.filePath, "utf8");
    expect(raw).not.toMatch(/private-fixture|Authorization|Cookie|httpProxyUrl|stack/i);
    const payload = JSON.parse(raw);
    expect(payload.settings.hasApiKey).toBe(true);
    expect(payload.environment.ffmpegAvailable).toBe(true);
    expect(payload.recentLogs).toHaveLength(2);
    expect(payload.recentLogs[0].meta).toMatchObject({ channel: "getSettings", diagnosticId: "diag_test" });
  });
});
