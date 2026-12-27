import { app, BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";

function normalizeComparePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function trustedRendererPaths(): string[] {
  const moduleDir = typeof __dirname === "string" ? __dirname : process.cwd();
  const appPath = app.getAppPath();
  return [
    // Packaged: app.asar/dist/renderer/index.html
    path.join(appPath, "dist", "renderer", "index.html"),
    // electron dist/main/index.js: appPath is dist/main, renderer is a sibling
    path.join(appPath, "..", "renderer", "index.html"),
    // dist/main/ipc -> dist/renderer/index.html
    path.join(moduleDir, "..", "..", "renderer", "index.html"),
    // Defensive legacy layout: <moduleDir>/../renderer/index.html
    path.join(moduleDir, "..", "renderer", "index.html"),
  ].map(normalizeComparePath);
}

export function isTrustedRendererUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === "file:") {
    try {
      return trustedRendererPaths().includes(normalizeComparePath(fileURLToPath(parsed)));
    } catch {
      return false;
    }
  }

  const configuredDevUrl = process.env.VITE_DEV_SERVER_URL;
  if (app.isPackaged || !configuredDevUrl) return false;
  try {
    const expected = new URL(configuredDevUrl);
    return parsed.protocol === expected.protocol && parsed.origin === expected.origin;
  } catch {
    return false;
  }
}

export function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) throw new Error("拒绝来自非应用窗口的 IPC 调用");

  const mainFrame = event.sender.mainFrame;
  const frame = event.senderFrame;
  if (!mainFrame || !frame || frame.parent !== null
    || frame.processId !== mainFrame.processId
    || frame.routingId !== mainFrame.routingId) {
    throw new Error("拒绝来自非主 Frame 的 IPC 调用");
  }
  if (!isTrustedRendererUrl(frame.url)) throw new Error("拒绝来自非受信任页面的 IPC 调用");
}
