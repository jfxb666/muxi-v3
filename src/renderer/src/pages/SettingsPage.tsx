import { useEffect, useState } from "react";
import { Plus, Trash2, CheckCircle2, XCircle } from "lucide-react";

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface Provider {
  id: string; display_name: string; base_url: string; default_model: string;
  hasKey: boolean; last_test_ok: number | null; enabled: number;
}

export function SettingsPage() {
  const [tab, setTab] = useState<"system" | "ai">("system");
  const [dbPath, setDbPath] = useState("");
  const [toolPaths, setToolPaths] = useState<{ ffmpeg: string; ffprobe: string } | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ displayName: "", baseUrl: "", apiKey: "", defaultModel: "" });
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  const loadProviders = async () => {
    const res = (await window.muxi.providers.list()) as IpcResult;
    if (res.ok) setProviders((res.data as Provider[]) || []);
  };

  useEffect(() => {
    (async () => {
      const dbRes = (await window.muxi.system.dbPath()) as IpcResult;
      if (dbRes.ok) setDbPath(dbRes.data as string);
      const toolRes = (await window.muxi.system.toolPaths()) as IpcResult;
      if (toolRes.ok) setToolPaths(toolRes.data as { ffmpeg: string; ffprobe: string });
      loadProviders();
    })();
  }, []);

  const handleCreate = async () => {
    setError(null);
    const res = (await window.muxi.providers.create(form)) as IpcResult;
    if (res.ok) { setShowAdd(false); setForm({ displayName: "", baseUrl: "", apiKey: "", defaultModel: "" }); loadProviders(); }
    else setError(res.error || "创建失败");
  };

  const handleTest = async (providerId: string) => {
    setTesting(providerId); setTestResult(null);
    const res = (await window.muxi.providers.test({ providerId })) as IpcResult;
    setTesting(null);
    const data = res.data as { ok: boolean; latencyMs: number; errorSummary?: string } | undefined;
    if (res.ok && data) setTestResult(data.ok ? `连接成功 (${data.latencyMs}ms)` : `连接失败: ${data.errorSummary}`);
    else setTestResult(res.error || "测试失败");
    loadProviders();
  };

  const handleDelete = async (providerId: string) => {
    if (!window.confirm("确定删除该 Provider 吗？")) return;
    const res = (await window.muxi.providers.delete({ providerId })) as IpcResult;
    if (!res.ok) setError(res.error || "删除失败");
    loadProviders();
  };

  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-bold mb-4">设置</h1>
      <div className="flex gap-2 mb-6">
        <button className="px-3 py-1.5 rounded text-sm" onClick={() => setTab("system")}
          style={{ background: tab === "system" ? "var(--color-primary-strong)" : "var(--color-surface-raised)", color: tab === "system" ? "white" : "var(--color-text-muted)" }}>
          系统与存储
        </button>
        <button className="px-3 py-1.5 rounded text-sm" onClick={() => setTab("ai")}
          style={{ background: tab === "ai" ? "var(--color-primary-strong)" : "var(--color-surface-raised)", color: tab === "ai" ? "white" : "var(--color-text-muted)" }}>
          AI 模型接入
        </button>
      </div>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}

      {tab === "ai" && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-medium">Provider 管理</h2>
            <button className="flex items-center gap-1 px-3 py-1.5 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={() => setShowAdd(true)}>
              <Plus size={13} /> 添加
            </button>
          </div>

          {showAdd && (
            <div className="mb-4 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>名称</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="例如：OpenAI 兼容" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>Base URL</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>模型 ID</label>
                  <input className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} placeholder="gpt-4o-mini" />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>API Key（仅存系统加密存储）</label>
                  <input type="password" className="w-full px-3 py-2 rounded text-sm" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                    value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="sk-..." />
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <button className="px-4 py-2 rounded text-sm" onClick={() => setShowAdd(false)} style={{ color: "var(--color-text-muted)" }}>取消</button>
                <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={handleCreate}>保存</button>
              </div>
            </div>
          )}

          {providers.length === 0 ? (
            <div className="text-center py-8 text-sm" style={{ color: "var(--color-text-muted)" }}>
              尚未配置 Provider。添加一个 OpenAI 兼容 API 以启用 AI 分析。
            </div>
          ) : (
            <div className="space-y-2">
              {providers.map((p) => (
                <div key={p.id} className="flex items-center justify-between px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div>
                    <div className="text-sm font-medium flex items-center gap-2">
                      {p.display_name}
                      {p.hasKey
                        ? <CheckCircle2 size={13} style={{ color: "var(--color-mint)" }} />
                        : <XCircle size={13} style={{ color: "var(--color-error)" }} />}
                    </div>
                    <div className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>
                      {p.base_url} · {p.default_model}
                      {p.last_test_ok !== null && (p.last_test_ok === 1 ? " · 最近测试通过" : " · 最近测试失败")}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                      onClick={() => handleTest(p.id)} disabled={testing === p.id}>
                      {testing === p.id ? "测试中…" : "测试"}
                    </button>
                    <button className="p-1.5 rounded" style={{ color: "var(--color-error)" }} onClick={() => handleDelete(p.id)}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {testResult && <div className="mt-3 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)" }}>{testResult}</div>}

          <div className="mt-6 p-4 rounded-lg text-xs" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
            <p className="mb-1 font-medium" style={{ color: "var(--color-text)" }}>隐私说明</p>
            <p>MUXI 使用你配置的 API 模型进行剧情与剪辑策略分析。默认只发送必要的文本和场景元数据；不会自动上传原始视频、音频或导出成片。API Key 通过系统加密存储保存，不写入日志、数据库明文或诊断包。</p>
          </div>
        </div>
      )}

      {tab === "system" && (
        <div className="space-y-4">
          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">本地存储</h2>
            <div className="text-sm space-y-1">
              <div style={{ color: "var(--color-text-muted)" }}>数据库路径</div>
              <div className="text-xs break-all" style={{ color: "var(--color-text)" }}>{dbPath || "加载中…"}</div>
            </div>
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">媒体工具</h2>
            <div className="text-sm space-y-2">
              <div className="flex justify-between">
                <span style={{ color: "var(--color-text-muted)" }}>FFmpeg</span>
                <span>{toolPaths?.ffmpeg || "检测中…"}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "var(--color-text-muted)" }}>FFprobe</span>
                <span>{toolPaths?.ffprobe || "检测中…"}</span>
              </div>
              <p className="text-xs mt-2" style={{ color: "var(--color-text-muted)" }}>
                MUXI 通过系统 PATH 或环境变量 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 查找媒体工具。
              </p>
            </div>
          </section>

          <section className="p-4 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            <h2 className="font-medium mb-3">隐私与安全</h2>
            <div className="text-sm space-y-1.5" style={{ color: "var(--color-text-muted)" }}>
              <p>· 原始视频、音频和导出成片默认留在本机，不上传。</p>
              <p>· API Key 通过系统加密存储保存，不写入日志、数据库明文或诊断包。</p>
              <p>· Renderer 不直接访问文件系统或数据库，所有操作经受控 IPC。</p>
              <p>· AI 剧情理解通过「AI 模型接入」配置 Provider；每次请求前可预览发送范围。</p>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
