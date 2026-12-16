import {
  Brain,
  Check,
  ChevronRight,
  Eye,
  FileDown,
  FolderOpen,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import {
  AI_VENDOR_PRESETS,
  type AiModelInfoDto,
  type AiVendorId,
  type AppSettingsDto,
  type RecentSessionSummaryDto,
} from "../../../shared/duanju-ipc";
import { AppleSheet } from "./AppleUi";

interface SettingsSheetProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettingsDto | null;
  cfgDraftsRoot: string;
  setCfgDraftsRoot: (v: string) => void;
  cfgOutrosDir: string;
  setCfgOutrosDir: (v: string) => void;
  cfgVendor: AiVendorId;
  onSelectVendor: (v: AiVendorId) => void;
  cfgBaseUrl: string;
  setCfgBaseUrl: (v: string) => void;
  cfgModel: string;
  setCfgModel: (v: string) => void;
  cfgApiKey: string;
  setCfgApiKey: (v: string) => void;
  aiTestStatus: string | null;
  fetchedModels: AiModelInfoDto[];
  fetchingModels: boolean;
  onFetchModels: () => Promise<void>;
  onPickDraftsRoot: () => Promise<void>;
  onPickOutrosDir: () => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onTestAi: () => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  onSaveSettings: () => Promise<void>;
}

function modelCapabilityHint(modelId: string, verified: boolean | null): {
  label: string;
  tone: "vision" | "reasoning" | "text";
} {
  const id = modelId.trim().toLowerCase();
  const isVisionName =
    /(gemini-1\.5|gemini-2|gemini-3|gemini-flash|gemini-pro|qwen[\d.]*-?vl|qwen[\d.]*-?omni|doubao.*vision|doubao.*seed|glm-4v|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|kimi-latest|vision)/.test(
      id,
    );
  const isReasonName = /(deepseek-reasoner|deepseek-r1|\br1\b|\bo1\b|\bo3\b|qwq|thinking)/.test(id);

  if (verified === true) {
    return { label: "实测支持视觉直看（自动模式将跳过 OCR）", tone: "vision" };
  }
  if (verified === false) {
    return { label: "实测仅文本模式（将启用 OCR + 两阶段导演思考）", tone: "text" };
  }
  if (isVisionName) {
    return { label: "支持视觉画面直看（免 OCR，点「测试连接」可实测接口）", tone: "vision" };
  }
  if (isReasonName) {
    return { label: "深度推理模型（将走 OCR + 两阶段深度剧情思考）", tone: "reasoning" };
  }
  return { label: "文本剧情模型（将走 OCR + 两阶段深度思考 + 本地静音卡点）", tone: "text" };
}

const VENDOR_SHORT_LABELS: Record<AiVendorId, string> = {
  deepseek: "DeepSeek",
  doubao: "豆包方舟",
  qwen: "通义千问",
  kimi: "Kimi",
  gemini: "Gemini",
  custom: "自定义接口",
};

export function SettingsSheet({
  open,
  onClose,
  settings,
  cfgDraftsRoot,
  setCfgDraftsRoot,
  cfgOutrosDir,
  setCfgOutrosDir,
  cfgVendor,
  onSelectVendor,
  cfgBaseUrl,
  setCfgBaseUrl,
  cfgModel,
  setCfgModel,
  cfgApiKey,
  setCfgApiKey,
  aiTestStatus,
  fetchedModels,
  fetchingModels,
  onFetchModels,
  onPickDraftsRoot,
  onPickOutrosDir,
  onClearApiKey,
  onTestAi,
  onExportDiagnostics,
  onSaveSettings,
}: SettingsSheetProps) {
  const [modelSearch, setModelSearch] = useState("");

  const filteredModels = fetchedModels.filter((m) =>
    modelSearch.trim()
      ? m.id.toLowerCase().includes(modelSearch.trim().toLowerCase()) ||
        m.capabilityLabel.toLowerCase().includes(modelSearch.trim().toLowerCase())
      : true,
  );

  const selectedProfile = settings?.vendorProfiles?.find((p) => p.vendor === cfgVendor);
  const configuredCount = (settings?.vendorProfiles ?? []).filter((p) => p.hasApiKey).length;
  const isSameAsSavedModel = (selectedProfile?.model ?? settings?.aiModel) === cfgModel.trim();
  const capHint = modelCapabilityHint(
    cfgModel,
    isSameAsSavedModel ? selectedProfile?.visionVerified ?? null : null,
  );

  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title="偏好设置与 AI 增强"
      subtitle="支持拉取模型列表与自动检测视频直看能力 · 不填 Key 也能离线出片"
      widthClass="max-w-xl"
      footer={
        <>
          <button
            type="button"
            onClick={() => void onExportDiagnostics()}
            className="ios-btn-glass ios-press mr-auto px-3 py-2 text-[12px] font-medium flex items-center gap-1.5"
            title="导出自动脱敏的诊断日志 JSON（绝不含 API Key），用于快速排查故障"
          >
            <FileDown size={13} />
            <span>导出诊断包</span>
          </button>
          <button
            type="button"
            onClick={() => void onTestAi()}
            className="ios-btn-glass ios-press px-4 py-2 text-[12.5px] font-semibold"
          >
            测试连接 & 探测视觉能力
          </button>
          <button
            type="button"
            onClick={() => void onSaveSettings()}
            className="ios-btn-primary ios-press px-6 py-2 text-[13px] font-semibold"
          >
            保存设置
          </button>
        </>
      }
    >
      {/* 分组 1：本地目录 */}
      <div className="space-y-2">
        <div
          className="text-[11.5px] font-semibold tracking-wide px-1"
          style={{ color: "var(--ios-label-3)" }}
        >
          默认文件夹路径
        </div>

        <div className="ios-subcard overflow-hidden">
          <div className="px-3.5 py-2.5 space-y-1">
            <label
              className="text-[11.5px] font-semibold block"
              style={{ color: "var(--ios-label-2)" }}
            >
              默认剪映草稿目录
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cfgDraftsRoot}
                title={cfgDraftsRoot}
                onChange={(e) => setCfgDraftsRoot(e.target.value)}
                className="ios-input flex-1 min-w-0 px-3 py-1.5 text-[12px] font-mono select-text"
              />
              <button
                type="button"
                onClick={() => void onPickDraftsRoot()}
                className="ios-btn-tinted ios-press px-3 py-1.5 text-[12px] font-semibold flex items-center gap-1 shrink-0"
              >
                <FolderOpen size={13} />
                <span>浏览</span>
              </button>
            </div>
          </div>

          <div className="ios-grouped-divider" />

          <div className="px-3.5 py-2.5 space-y-1">
            <label
              className="text-[11.5px] font-semibold block"
              style={{ color: "var(--ios-label-2)" }}
            >
              常用片尾文件夹（开启首页片尾开关时自动带出）
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cfgOutrosDir}
                title={cfgOutrosDir}
                onChange={(e) => setCfgOutrosDir(e.target.value)}
                className="ios-input flex-1 min-w-0 px-3 py-1.5 text-[12px] font-mono select-text"
              />
              <button
                type="button"
                onClick={() => void onPickOutrosDir()}
                className="ios-btn-tinted ios-press px-3 py-1.5 text-[12px] font-semibold flex items-center gap-1 shrink-0"
              >
                <FolderOpen size={13} />
                <span>浏览</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 分组 2：多供应商 AI 选片与独立 API Key 库 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 ios-squircle ios-icon-ai flex items-center justify-center">
              <Sparkles size={13} />
            </div>
            <span className="text-[12.5px] font-semibold">
              多供应商 AI 模型库（独立保存各自 API Key）
            </span>
          </div>
          <span
            className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full flex items-center gap-1"
            style={
              configuredCount > 0
                ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                : { background: "var(--ios-inset)", color: "var(--ios-label-3)" }
            }
          >
            <KeyRound size={10} />
            <span>已存 {configuredCount} 个密钥</span>
          </span>
        </div>

        <p className="text-[12px] px-1 leading-relaxed" style={{ color: "var(--ios-label-3)" }}>
          每个供应商的 API Key、接口地址与模型名独立加密保存，切换厂商随时复用不覆盖；视觉模型自动跳过 OCR 直看画面。
        </p>

        <div className="ios-subcard overflow-hidden">
          <div className="px-3.5 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                className="text-[11.5px] font-semibold block"
                style={{ color: "var(--ios-label-2)" }}
              >
                选择或切换供应商（绿点表示已存密钥）
              </label>
              {settings?.aiVendor === cfgVendor && selectedProfile?.hasApiKey && (
                <span
                  className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                >
                  当前生效中
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {AI_VENDOR_PRESETS.map((preset) => {
                const profile = settings?.vendorProfiles?.find((p) => p.vendor === preset.id);
                const selected = cfgVendor === preset.id;
                const isActiveVendor = settings?.aiVendor === preset.id && profile?.hasApiKey;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectVendor(preset.id)}
                    aria-pressed={selected}
                    className="ios-press px-2.5 py-1.5 rounded-2xl text-left flex items-center justify-between gap-1.5 transition-all"
                    style={
                      selected
                        ? {
                            background: "var(--ios-blue-tint)",
                            color: "var(--ios-blue-text)",
                            boxShadow: "inset 0 0 0 1.5px var(--ios-blue)",
                          }
                        : {
                            background: "var(--ios-card)",
                            color: "var(--ios-label)",
                            boxShadow: "inset 0 0 0 1px var(--ios-separator)",
                          }
                    }
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          background: profile?.hasApiKey
                            ? "var(--ios-green)"
                            : "var(--ios-separator-strong)",
                        }}
                        title={profile?.hasApiKey ? "已加密保存 API Key" : "尚未保存 API Key"}
                      />
                      <span className="text-[12px] font-semibold truncate">
                        {VENDOR_SHORT_LABELS[preset.id]}
                      </span>
                    </span>
                    {isActiveVendor && (
                      <Check size={12} className="shrink-0" style={{ color: "var(--ios-blue-text)" }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="ios-grouped-divider" />

          <div className="px-3.5 py-2.5 space-y-1">
            <label
              className="text-[11.5px] font-semibold block"
              style={{ color: "var(--ios-label-2)" }}
            >
              {VENDOR_SHORT_LABELS[cfgVendor]} API Key{" "}
              {selectedProfile?.hasApiKey && (
                <span className="font-normal" style={{ color: "var(--ios-green-text)" }}>
                  （已加密保存 {selectedProfile.apiKeyMasked}）
                </span>
              )}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={cfgApiKey}
                onChange={(e) => setCfgApiKey(e.target.value)}
                placeholder={
                  selectedProfile?.hasApiKey
                    ? "留空保持该厂商原密钥，输入新密钥则更新"
                    : `粘贴 ${VENDOR_SHORT_LABELS[cfgVendor]} 的 sk-... 密钥`
                }
                className="ios-input flex-1 min-w-0 px-3 py-1.5 text-[12px] select-text"
              />
              {selectedProfile?.hasApiKey && (
                <button
                  type="button"
                  onClick={() => void onClearApiKey()}
                  className="ios-press px-3 py-1.5 rounded-xl text-[12px] font-semibold shrink-0"
                  style={{
                    background: "var(--ios-red-tint)",
                    color: "var(--ios-red-text)",
                  }}
                >
                  清除此项
                </button>
              )}
            </div>
          </div>

          <div className="ios-grouped-divider" />

          {/* 接口地址 + 模型名称 + 拉取模型列表（统一底线对齐） */}
          <div className="px-3.5 py-2.5 space-y-2">
            <div className="grid grid-cols-12 gap-3 items-end">
              <div className="col-span-7 space-y-1">
                <div className="h-5 flex items-center">
                  <label
                    className="text-[11.5px] font-semibold block"
                    style={{ color: "var(--ios-label-2)" }}
                  >
                    接口地址
                  </label>
                </div>
                <input
                  type="text"
                  value={cfgBaseUrl}
                  title={cfgBaseUrl}
                  onChange={(e) => setCfgBaseUrl(e.target.value)}
                  className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                />
              </div>
              <div className="col-span-5 space-y-1">
                <div className="h-5 flex items-center justify-between gap-1">
                  <label
                    className="text-[11.5px] font-semibold block"
                    style={{ color: "var(--ios-label-2)" }}
                  >
                    模型名称
                  </label>
                  <button
                    type="button"
                    disabled={fetchingModels}
                    onClick={() => void onFetchModels()}
                    className="ios-press text-[11px] font-semibold flex items-center gap-1 shrink-0"
                    style={{ color: "var(--ios-blue-text)" }}
                  >
                    {fetchingModels ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <RefreshCw size={11} />
                    )}
                    <span>{fetchingModels ? "拉取中…" : "获取模型列表"}</span>
                  </button>
                </div>
                <input
                  type="text"
                  value={cfgModel}
                  title={cfgModel}
                  onChange={(e) => setCfgModel(e.target.value)}
                  className="ios-input w-full px-3 py-1.5 text-[11.5px] font-mono select-text"
                />
              </div>
            </div>

            {/* 模型能力识别胶囊 */}
            <div className="flex items-center">
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full"
                style={
                  capHint.tone === "vision"
                    ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                    : capHint.tone === "reasoning"
                    ? { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                    : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                }
              >
                {capHint.tone === "vision" ? <Eye size={12} /> : <Brain size={12} />}
                <span>{capHint.label}</span>
              </span>
            </div>

            {/* 拉取到的远端模型清单（带视频理解标签，支持搜索点击直选） */}
            {fetchedModels.length > 0 && (
              <div
                className="rounded-xl p-2.5 space-y-2"
                style={{
                  background: "var(--ios-card)",
                  border: "1px solid var(--ios-separator)",
                }}
              >
                <div className="relative">
                  <Search
                    size={12}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: "var(--ios-label-3)" }}
                  />
                  <input
                    type="text"
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                    placeholder={`搜索 ${fetchedModels.length} 个可用模型（支持视觉直看的已置顶）…`}
                    className="ios-input w-full pl-7 pr-3 py-1 text-[11.5px]"
                  />
                </div>

                <div className="max-h-40 overflow-y-auto ios-scroll space-y-1">
                  {filteredModels.slice(0, 60).map((m) => {
                    const selected = cfgModel.trim() === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setCfgModel(m.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11.5px] transition-colors"
                        style={{
                          background: selected ? "var(--ios-blue-tint)" : "transparent",
                          color: selected ? "var(--ios-blue-text)" : "var(--ios-label)",
                        }}
                      >
                        <span className="font-mono truncate flex items-center gap-1.5 min-w-0">
                          {selected && <Check size={12} className="shrink-0" />}
                          <span className="truncate">{m.id}</span>
                        </span>
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                          style={
                            m.supportsVision
                              ? {
                                  background: "var(--ios-ai-tint)",
                                  color: "var(--ios-ai-text)",
                                }
                              : m.supportsReasoning
                              ? {
                                  background: "var(--ios-blue-tint)",
                                  color: "var(--ios-blue-text)",
                                }
                              : {
                                  background: "var(--ios-inset)",
                                  color: "var(--ios-label-3)",
                                }
                          }
                        >
                          {m.capabilityLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {aiTestStatus && (
          <div
            className="rounded-xl px-3.5 py-2.5 text-[12px] font-medium leading-relaxed"
            style={{
              background: "var(--ios-blue-tint)",
              color: "var(--ios-blue-text)",
            }}
          >
            {aiTestStatus}
          </div>
        )}
      </div>
    </AppleSheet>
  );
}

interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  recentSessions: RecentSessionSummaryDto[];
  onLoadRecent: (sessionId: string) => Promise<void>;
}

export function HistorySheet({
  open,
  onClose,
  recentSessions,
  onLoadRecent,
}: HistorySheetProps) {
  return (
    <AppleSheet
      open={open}
      onClose={onClose}
      title="最近排片记录"
      subtitle="点击任意记录即可秒速恢复排片方案继续微调或导出"
      widthClass="max-w-lg"
    >
      {recentSessions.length === 0 ? (
        <div className="py-10 text-center space-y-2.5">
          <div
            className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
            style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
          >
            <History size={22} />
          </div>
          <p className="text-[13px] font-medium" style={{ color: "var(--ios-label-2)" }}>
            还没有历史排片记录
          </p>
          <p className="text-[12px]" style={{ color: "var(--ios-label-3)" }}>
            完成一次排片后会自动归档到这里，方便随时复用。
          </p>
        </div>
      ) : (
        <div className="ios-subcard overflow-hidden">
          {recentSessions.map((item, idx) => (
            <div key={item.sessionId}>
              {idx > 0 && <div className="ios-grouped-divider" />}
              <button
                type="button"
                onClick={() => void onLoadRecent(item.sessionId)}
                className="w-full text-left px-4 py-3.5 flex items-center justify-between gap-3 transition-colors hover:bg-[var(--ios-inset)]"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[14px] truncate">
                      《{item.dramaTitle}》
                    </span>
                    <span
                      className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 tabular-nums"
                      style={{
                        background: "var(--ios-blue-tint)",
                        color: "var(--ios-blue-text)",
                      }}
                    >
                      {item.clipCount} 条
                    </span>
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-full shrink-0"
                      style={{
                        background:
                          item.plannerUsed === "cloud_ai"
                            ? "var(--ios-ai-tint)"
                            : "var(--ios-green-tint)",
                        color:
                          item.plannerUsed === "cloud_ai"
                            ? "var(--ios-ai-text)"
                            : "var(--ios-green-text)",
                      }}
                    >
                      {item.plannerUsed === "cloud_ai" ? "AI 增强" : "离线本地"}
                    </span>
                  </div>
                  <div
                    className="text-[11.5px] font-mono truncate"
                    style={{ color: "var(--ios-label-3)" }}
                  >
                    {item.episodesDir}
                  </div>
                  <div className="text-[11px] tabular-nums" style={{ color: "var(--ios-label-4)" }}>
                    {new Date(item.updatedAt).toLocaleString()}
                  </div>
                </div>
                <ChevronRight
                  size={16}
                  style={{ color: "var(--ios-label-3)" }}
                  className="shrink-0"
                />
              </button>
            </div>
          ))}
        </div>
      )}
    </AppleSheet>
  );
}
