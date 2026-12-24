import { Check, ChevronDown, Sparkles } from "lucide-react";
import { useState } from "react";
import type { AiProviderRegistryDto } from "../../../shared/duanju-ipc";

interface QuickModelSwitcherProps {
  registry: AiProviderRegistryDto | null;
  onSelectPrimaryModel: (ref: string) => Promise<void>;
  onOpenSettings: () => void;
}

export function QuickModelSwitcher({
  registry,
  onSelectPrimaryModel,
  onOpenSettings,
}: QuickModelSwitcherProps) {
  const [open, setOpen] = useState(false);

  const activeRef = registry?.routing.primaryText || registry?.routing.primaryVision || null;
  const activeParts = activeRef ? activeRef.split("::") : [];
  const activeProv = registry?.providers.find((p) => p.id === activeParts[0]);
  const activeLabel = activeProv && activeParts[1]
    ? `${activeProv.name.slice(0, 8)}/${activeParts[1]}`
    : "离线模式";

  const availableGroups = (registry?.providers ?? []).filter(
    (p) => p.enabled && p.baseUrl && p.keys.some((k) => k.hasKey) && p.models.some((m) => m.enabled),
  );

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="ios-btn-glass ios-press h-8 px-2.5 rounded-full text-[11px] font-medium flex items-center gap-1 max-w-[136px]"
        title={`快捷切换当前 AI 提供商与模型（当前：${activeLabel}）`}
      >
        <Sparkles size={12} style={{ color: activeRef ? "var(--ios-purple)" : "var(--ios-label-3)" }} className="shrink-0" />
        <span className="truncate font-mono text-[11px]">{activeLabel}</span>
        <ChevronDown size={11} className="shrink-0 opacity-70" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            className="absolute right-0 mt-1.5 w-72 rounded-2xl p-2 z-50 shadow-xl space-y-1.5 max-h-80 overflow-y-auto ios-scroll"
            style={{
              background: "var(--ios-card)",
              border: "1px solid var(--ios-separator-strong)",
            }}
          >
            {availableGroups.length === 0 ? (
              <div className="p-3 text-center space-y-2">
                <p className="text-[11.5px]" style={{ color: "var(--ios-label-2)" }}>
                  暂未配置带密钥的 AI 模型（可纯离线出片）
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                  className="ios-btn-primary px-3 py-1 text-[11.5px] font-semibold"
                >
                  去导入 Magpie / 自定义模型
                </button>
              </div>
            ) : (
              availableGroups.map((prov) => (
                <div key={prov.id} className="space-y-0.5">
                  <div
                    className="px-2 py-0.5 text-[10.5px] font-semibold truncate"
                    style={{ color: "var(--ios-label-3)" }}
                  >
                    {prov.name}
                  </div>
                  {prov.models
                    .filter((m) => m.enabled)
                    .map((m) => {
                      const ref = `${prov.id}::${m.id}`;
                      const isCur = activeRef === ref;
                      return (
                        <button
                          key={ref}
                          type="button"
                          onClick={async () => {
                            setOpen(false);
                            await onSelectPrimaryModel(ref);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11.5px]"
                          style={{
                            background: isCur ? "var(--ios-blue-tint)" : "transparent",
                            color: isCur ? "var(--ios-blue-text)" : "var(--ios-label)",
                          }}
                        >
                          <span className="font-mono truncate">{m.id}</span>
                          {isCur && <Check size={12} className="shrink-0" />}
                        </button>
                      );
                    })}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
