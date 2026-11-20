import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const state = vi.hoisted(() => ({
  appPath: "",
  window: { isDestroyed: () => false } as { isDestroyed: () => boolean } | null,
}));

vi.mock("electron", () => ({
  app: { getAppPath: () => state.appPath },
  BrowserWindow: { fromWebContents: () => state.window },
}));

import { assertTrustedIpcSender, isTrustedRendererUrl } from "../src/main/ipc/trusted-sender";

beforeEach(() => {
  state.appPath = path.join(process.cwd(), "dist", "app.asar");
  state.window = { isDestroyed: () => false };
  delete process.env.VITE_DEV_SERVER_URL;
});

function frame(url: string, options: {
  parent?: unknown;
  processId?: number;
  routingId?: number;
} = {}) {
  return {
    url,
    parent: options.parent ?? null,
    processId: options.processId ?? 1,
    routingId: options.routingId ?? 2,
  };
}

function event(frameValue: unknown, mainFrameValue: unknown) {
  return {
    sender: { mainFrame: mainFrameValue },
    senderFrame: frameValue,
  } as never;
}

describe("trusted IPC sender", () => {
  it("accepts the packaged renderer entry path including hash routes", () => {
    const entry = path.join(state.appPath, "dist", "renderer", "index.html");
    const url = pathToFileURL(entry).href;
    expect(isTrustedRendererUrl(url)).toBe(true);
    expect(isTrustedRendererUrl(`${url}#/settings`)).toBe(true);
  });

  it("accepts the E2E layout where appPath points at dist/main", () => {
    const appRoot = path.join(process.cwd(), "dist");
    state.appPath = path.join(appRoot, "main");
    const entry = path.join(appRoot, "renderer", "index.html");
    expect(isTrustedRendererUrl(pathToFileURL(entry).href)).toBe(true);
    expect(isTrustedRendererUrl(pathToFileURL(path.join(appRoot, "main", "renderer", "index.html")).href)).toBe(false);
  });

  it("rejects file URLs outside the renderer entry", () => {
    expect(isTrustedRendererUrl(pathToFileURL(path.join(os.tmpdir(), "evil.html")).href)).toBe(false);
    expect(isTrustedRendererUrl(pathToFileURL(path.join(state.appPath, "dist", "renderer", "other.html")).href)).toBe(false);
  });

  it("accepts only the configured dev server origin", () => {
    process.env.VITE_DEV_SERVER_URL = "http://127.0.0.1:5173/";
    expect(isTrustedRendererUrl("http://127.0.0.1:5173/#/settings")).toBe(true);
    expect(isTrustedRendererUrl("http://127.0.0.1:5173/assets/index.js")).toBe(true);
    expect(isTrustedRendererUrl("http://127.0.0.1:5174/")).toBe(false);
    expect(isTrustedRendererUrl("https://127.0.0.1:5173/")).toBe(false);
    expect(isTrustedRendererUrl("http://localhost:5173/")).toBe(false);
  });

  it("rejects empty, malformed and non-app protocols", () => {
    expect(isTrustedRendererUrl("")).toBe(false);
    expect(isTrustedRendererUrl("not a url")).toBe(false);
    expect(isTrustedRendererUrl("about:blank")).toBe(false);
    expect(isTrustedRendererUrl("javascript:alert(1)")).toBe(false);
  });

  it("accepts a main frame with a trusted URL", () => {
    const entry = path.join(state.appPath, "dist", "renderer", "index.html");
    const mainFrame = frame(pathToFileURL(entry).href);
    const senderFrame = frame(pathToFileURL(entry).href);
    expect(() => assertTrustedIpcSender(event(senderFrame, mainFrame))).not.toThrow();
  });

  it("rejects iframe, mismatched frame, untrusted URL and destroyed window", () => {
    const entry = path.join(state.appPath, "dist", "renderer", "index.html");
    const trustedUrl = pathToFileURL(entry).href;
    const mainFrame = frame(trustedUrl);

    expect(() => assertTrustedIpcSender(event(frame(trustedUrl, { parent: {} }), mainFrame)))
      .toThrow(/非主 Frame/);
    expect(() => assertTrustedIpcSender(event(frame(trustedUrl, { processId: 9 }), mainFrame)))
      .toThrow(/非主 Frame/);
    expect(() => assertTrustedIpcSender(event(frame("https://evil.example/"), mainFrame)))
      .toThrow(/非受信任页面/);
    expect(() => assertTrustedIpcSender(event(null, mainFrame)))
      .toThrow(/非主 Frame/);

    state.window = { isDestroyed: () => true };
    expect(() => assertTrustedIpcSender(event(frame(trustedUrl), mainFrame)))
      .toThrow(/非应用窗口/);
  });
});
