import { useEffect, useMemo, useState } from "react";
import { Bot, CheckCircle2, Code2, Clapperboard, RefreshCw, Save, Settings2, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/ui";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
type Provider = { id: string; display_name: string; enabled: number; hasKey: boolean; default_model: string };
type Model = { provider_id: string; model_id: string; display_name: string | null; source: string };
type Binding = { providerId: string; model: string };
type RoleKey = "agent_production_primary" | "agent_production_vision" | "agent_production_fast" | "agent_developer_primary" | "agent_developer_code" | "agent_developer_fast";
type RoleMeta = { key: RoleKey; label: string; description: string };
const PRODUCTION: RoleMeta[] = [
  { key: "agent_production_primary", label: "主模型", description: "任务理解、生产规划与工具调度" },
  { key: "agent_production_vision", label: "视觉模型", description: "关键帧、图片与视觉证据理解" },
  { key: "agent_production_fast", label: "快速模型", description: "分类、摘要和轻量任务" },
];
const DEVELOPMENT: RoleMeta[] = [
  { key: "agent_developer_primary", label: "主模型", description: "代码库理解、任务拆解与技术决策" },
  { key: "agent_developer_code", label: "代码模型", description: "代码生成、修改建议与审查" },
  { key: "agent_developer_fast", label: "快速模型", description: "快速检索、摘要与简单检查" },
];

export function AgentWorkbenchPage() {
  const [mode, setMode] = useState<"production" | "development">("production");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Record<string, Model[]>>({});
  const [bindings, setBindings] = useState<Partial<Record<RoleKey, Binding>>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const roles = mode === "production" ? PRODUCTION : DEVELOPMENT;
  const configuredCount = useMemo(() => roles.filter((role) => !!bindings[role.key]).length, [roles, bindings]);

  async function load() {
    setLoading(true);
    setNotice("");
    try {
      const [providerResult, ...roleResults] = await Promise.all([
        window.muxi.providers.list() as Promise<Result<Provider[]>>,
        ...[...PRODUCTION, ...DEVELOPMENT].map((role) => window.muxi.providers.getRole({ role: role.key }) as Promise<Result<{ providerId: string; model: string } | null>>),
      ]);
      if (!providerResult.ok) throw new Error(providerResult.error);
      const nextProviders = providerResult.data || [];
      setProviders(nextProviders);
      const nextBindings: Partial<Record<RoleKey, Binding>> = {};
      [...PRODUCTION, ...DEVELOPMENT].forEach((role, index) => {
        const result = roleResults[index];
        if (result.ok && result.data) nextBindings[role.key] = result.data;
      });
      setBindings(nextBindings);
      const modelEntries = await Promise.all(nextProviders.map(async (provider) => {
        const result = await window.muxi.providers.models({ providerId: provider.id, refresh: false }) as Result<{ stored?: Model[] }>;
        return [provider.id, result.ok ? result.data.stored || [] : []] as const;
      }));
      setModels(Object.fromEntries(modelEntries));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "加载 Agent 配置失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function saveRole(role: RoleMeta) {
    const binding = bindings[role.key];
    if (!binding?.providerId || !binding.model) {
      setNotice("请先选择 Provider 和模型");
      return;
    }
    setBusy(role.key);
    setNotice("");
    try {
      const result = await window.muxi.providers.setRole({ role: role.key, ...binding }) as Result<null>;
      if (!result.ok) throw new Error(result.error);
      setNotice(role.label + "配置已保存");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(null);
    }
  }

  async function refreshModels(providerId: string) {
    setBusy(providerId);
    try {
      const result = await window.muxi.providers.models({ providerId, refresh: true }) as Result<{ stored?: Model[] }>;
      if (!result.ok) throw new Error(result.error);
      setModels((current) => ({ ...current, [providerId]: result.data.stored || [] }));
      setNotice("模型列表已刷新");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "模型列表刷新失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mui-page">
      <PageHeader title="Agent 工作台" description="独立于项目的智能体入口。生产与开发角色使用独立模型绑定和权限边界。" />
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-5">
        <section className="space-y-4 min-w-0">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Agent 角色">
            <button type="button" role="tab" aria-selected={mode === "production"} onClick={() => setMode("production")} className={`mui-button ${mode === "production" ? "mui-button-primary" : "mui-button-secondary"}`}>
              <Clapperboard size={16} /> 生产助手
            </button>
            <button type="button" role="tab" aria-selected={mode === "development"} onClick={() => setMode("development")} className={`mui-button ${mode === "development" ? "mui-button-primary" : "mui-button-secondary"}`}>
              <Code2 size={16} /> 开发工程师
            </button>
          </div>

          <div className="mui-card p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2">{mode === "production" ? <Clapperboard size={19} /> : <Code2 size={19} />}{mode === "production" ? "MUXI 智能生产助手" : "开发工程师"}</h2>
                <p className="text-sm mt-1" style={{ color: "var(--color-text-dim)" }}>{mode === "production" ? "负责项目理解、素材分析、剧情策划和生产工作流调度。" : "独立配置代码任务模型。代码仓库读取、受控命令执行与文件变更审查执行宿主尚未接通，当前不会伪装成可执行的 Coding Agent。"}</p>
              </div>
              <span className="text-xs rounded-full px-2 py-1" style={{ background: "var(--glass-bg-soft)", color: "var(--color-text-dim)" }}>{configuredCount}/3 已配置</span>
            </div>
            {loading ? <div className="py-8 text-sm" style={{ color: "var(--color-text-dim)" }}>正在读取模型配置…</div> : roles.map((role) => {
              const binding = bindings[role.key] || { providerId: "", model: "" };
              const availableModels = models[binding.providerId] || [];
              return <div key={role.key} className="rounded-xl p-4 space-y-3" style={{ border: "1px solid var(--color-border)" }}>
                <div><div className="font-medium">{role.label}</div><div className="text-xs mt-1" style={{ color: "var(--color-text-dim)" }}>{role.description}</div></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="text-sm space-y-1 block">Provider
                    <select className="mui-input w-full" value={binding.providerId} onChange={(event) => setBindings((current) => ({ ...current, [role.key]: { providerId: event.target.value, model: "" } }))}>
                      <option value="">选择服务商</option>
                      {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.display_name}{provider.enabled && provider.hasKey ? "" : "（不可用）"}</option>)}
                    </select>
                  </label>
                  <label className="text-sm space-y-1 block">模型
                    <select className="mui-input w-full" value={binding.model} onChange={(event) => setBindings((current) => ({ ...current, [role.key]: { ...binding, model: event.target.value } }))} disabled={!binding.providerId}>
                      <option value="">选择模型</option>
                      {availableModels.map((model) => <option key={model.model_id} value={model.model_id}>{model.display_name || model.model_id}</option>)}
                      {binding.model && !availableModels.some((model) => model.model_id === binding.model) && <option value={binding.model}>{binding.model}（已绑定）</option>}
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="mui-button mui-button-secondary" disabled={!binding.providerId || busy === binding.providerId} onClick={() => void refreshModels(binding.providerId)}><RefreshCw size={14} />刷新模型</button>
                  <button type="button" className="mui-button mui-button-primary" disabled={!binding.providerId || !binding.model || busy === role.key} onClick={() => void saveRole(role)}><Save size={14} />{busy === role.key ? "保存中…" : "保存绑定"}</button>
                </div>
              </div>;
            })}
            {!loading && providers.length === 0 && <div className="rounded-lg p-4 text-sm" style={{ background: "var(--glass-bg-soft)" }}>尚未配置模型服务商。请先到<Link className="underline mx-1" to="/settings">设置 → AI 服务商</Link>添加 Provider 并保存 API Key。</div>}
            {notice && <div role="status" className="text-sm rounded-lg p-3" style={{ background: "var(--glass-bg-soft)" }}>{notice}</div>}
          </div>

          {mode === "production" ? <div className="mui-card p-5 space-y-3">
            <h3 className="font-semibold flex items-center gap-2"><Sparkles size={17} />生产助手执行入口</h3>
            <p className="text-sm" style={{ color: "var(--color-text-dim)" }}>现有生产对话仍需明确选择项目，避免全局入口误操作项目数据。选择项目后进入项目 Agent，可继续使用当前已实现的本地扫描、证据准备和工作流能力。</p>
            <Link className="mui-button mui-button-primary inline-flex items-center gap-2" to="/projects">选择项目并开始生产任务</Link>
          </div> : <div className="mui-card p-5 space-y-2">
            <h3 className="font-semibold flex items-center gap-2"><Bot size={17} />开发执行宿主状态</h3>
            <p className="text-sm" style={{ color: "var(--color-text-dim)" }}>当前版本仅完成开发角色独立模型绑定。安全沙箱、仓库工具、命令白名单、审批、Diff 审查、执行日志和测试闭环仍需实现后才能开放代码执行。</p>
            <div className="text-xs flex items-center gap-2" style={{ color: "var(--color-warning, var(--color-text-dim))" }}><Settings2 size={14} />尚未开放执行，不会运行未经授权的系统命令。</div>
          </div>}
        </section>

        <aside className="space-y-4">
          <div className="mui-card p-4 space-y-3">
            <h3 className="font-semibold">模型配置概览</h3>
            <div className="text-sm flex justify-between"><span>已连接 Provider</span><strong>{providers.filter((provider) => provider.enabled && provider.hasKey).length}</strong></div>
            <div className="text-sm flex justify-between"><span>已登记模型</span><strong>{Object.values(models).reduce((sum, rows) => sum + rows.length, 0)}</strong></div>
            <div className="text-sm flex justify-between"><span>当前角色模型</span><strong>{configuredCount}/3</strong></div>
            <Link to="/settings" className="text-sm underline inline-flex items-center gap-1">管理服务商和密钥 <CheckCircle2 size={14} /></Link>
          </div>
          <div className="mui-card p-4 space-y-2">
            <h3 className="font-semibold">权限隔离原则</h3>
            <p className="text-sm" style={{ color: "var(--color-text-dim)" }}>生产角色只开放 MUXI 生产业务工具；开发角色独立配置，未来仅通过受控执行宿主访问仓库和命令。两类工具不会因为共享模型服务商而共享权限。</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
