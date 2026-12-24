/**
 * 系统代理透明感知网络层（System-Aware Fetch）：
 * - 在 Electron 主进程且 app.isReady() 后优先使用 electron.net.fetch，自动继承 Windows 系统代理（如 Clash 127.0.0.1:7890 / PAC）；
 * - 在 Vitest / 纯 Node CLI 环境下无缝回退至原生 globalThis.fetch；
 * - 支持在设置页填写自定义代理地址（留空自动回退系统代理）。
 */

interface ElectronRuntimeLite {
  app?: { isReady?: () => boolean };
  net?: { fetch?: (input: string, init?: RequestInit) => Promise<Response> };
  session?: {
    defaultSession?: {
      setProxy?: (config: { proxyRules?: string; mode?: "system" | "direct" | "fixed_servers" }) => Promise<void>;
    };
  };
}

function getElectronRuntime(): ElectronRuntimeLite | null {
  if (!process.versions?.electron) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("electron") as ElectronRuntimeLite;
  } catch {
    return null;
  }
}

export async function systemFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const elec = getElectronRuntime();
  if (elec?.app?.isReady?.() && typeof elec.net?.fetch === "function") {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return elec.net.fetch(urlStr, init);
  }
  return globalThis.fetch(input, init);
}

export async function applyCustomProxyToElectronSession(proxyUrl?: string | null): Promise<void> {
  const elec = getElectronRuntime();
  if (!elec?.app?.isReady?.() || typeof elec.session?.defaultSession?.setProxy !== "function") {
    return;
  }
  const trimmed = (proxyUrl ?? "").trim();
  try {
    if (trimmed) {
      await elec.session.defaultSession.setProxy({ proxyRules: trimmed });
    } else {
      await elec.session.defaultSession.setProxy({ mode: "system" });
    }
  } catch {
    // Ignore proxy set errors so app startup / settings save never crashes
  }
}
