import { useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, FolderOpen, RefreshCw, Settings, ShieldCheck, Sparkles, XCircle } from "lucide-react";

interface SystemHealth {
  appVersion: string;
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  whisper: { available: boolean; version: string | null };
}

export interface OnboardingWizardProps {
  health: SystemHealth | null;
  checkingHealth: boolean;
  toolsReady: boolean;
  creatingSample: boolean;
  onRecheck: () => void;
  onOpenSettings: () => void;
  onFinish: (action: "sample" | "project" | "skip") => void;
}

const STEPS = [
  { label: "媒体工具", title: "检查本地媒体环境" },
  { label: "本地数据", title: "本地优先的数据与备份" },
  { label: "AI（可选）", title: "AI Provider（可选）" },
  { label: "开始", title: "开始你的第一个项目" },
];

const STEP_SESSION_KEY = "muxi.onboarding.step";

function readInitialStep(): number {
  const raw = Number(sessionStorage.getItem(STEP_SESSION_KEY) || "1");
  return Number.isInteger(raw) && raw >= 1 && raw <= STEPS.length ? raw : 1;
}

function ToolRow({ label, tool, checking }: { label: string; tool: { available: boolean; version: string | null }; checking: boolean }) {
  return (
    <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
      <span className="text-sm flex items-center gap-2">
        {tool.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-error)" }} />}
        {label}
      </span>
      <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
        {checking ? "检测中…" : tool.available ? (tool.version || "可用") : "未找到"}
      </span>
    </div>
  );
}

export function OnboardingWizard(props: OnboardingWizardProps) {
  const { health, checkingHealth, toolsReady, creatingSample, onRecheck, onOpenSettings, onFinish } = props;
  const [step, setStep] = useState(readInitialStep);

  const goTo = (next: number) => {
    setStep(next);
    sessionStorage.setItem(STEP_SESSION_KEY, String(next));
  };

  const current = STEPS[step - 1];

  return (
    <div className="max-w-2xl mx-auto py-10" data-testid="onboarding-wizard">
      <div className="p-6 rounded-xl" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
        <div className="flex items-center gap-2 mb-1">
          <Sparkles size={18} style={{ color: "var(--color-primary)" }} />
          <h2 className="text-lg font-semibold">首次启动</h2>
          <span className="ml-auto text-xs" style={{ color: "var(--color-text-muted)" }}>步骤 {step} / {STEPS.length}</span>
        </div>
        <div className="flex flex-wrap gap-2 mt-3 mb-5">
          {STEPS.map((item, index) => {
            const active = index + 1 === step;
            const done = index + 1 < step;
            return (
              <span
                key={item.label}
                className="text-[11px] px-2 py-0.5 rounded"
                style={{
                  color: active ? "var(--color-primary)" : done ? "var(--color-mint)" : "var(--color-text-muted)",
                  border: `1px solid ${active ? "var(--color-primary)" : "var(--color-border)"}`,
                }}
              >
                {index + 1}. {item.label}
              </span>
            );
          })}
        </div>

        <h3 className="text-base font-semibold mb-2">{current.title}</h3>

        {step === 1 && (
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>
              MUXI 使用本机 FFmpeg / FFprobe 完成媒体探测与渲染，本地 ASR 完成对白转写；原始音视频不会上传。
            </p>
            <div className="space-y-2">
              <ToolRow label="FFmpeg" tool={health?.ffmpeg ?? { available: false, version: null }} checking={checkingHealth} />
              <ToolRow label="FFprobe" tool={health?.ffprobe ?? { available: false, version: null }} checking={checkingHealth} />
              <ToolRow label="本地 ASR（Whisper）" tool={health?.whisper ?? { available: false, version: null }} checking={checkingHealth} />
            </div>
            {health && !health.whisper.available && !checkingHealth && (
              <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                本地 ASR 不可用不影响手工剪辑；需要 AI 读取对白时，运行 npm run setup:whisper 后重启应用。
              </div>
            )}
            {!toolsReady && !checkingHealth && (
              <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-warning)", color: "#2a1b05" }}>
                未检测到可用的媒体工具。请安装 FFmpeg 并确保 ffmpeg / ffprobe 在 PATH 中，或设置
                MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 后重启应用。
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                className="flex items-center gap-1.5 px-3 py-2 rounded text-sm"
                style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                onClick={onRecheck}
                disabled={checkingHealth}
              >
                <RefreshCw size={14} /> 重新检测
              </button>
              <button
                className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white disabled:opacity-50"
                style={{ background: "var(--color-primary-strong)" }}
                onClick={() => goTo(2)}
                disabled={!toolsReady}
              >
                下一步 <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <ul className="text-sm space-y-2" style={{ color: "var(--color-text-muted)" }}>
              <li className="flex items-start gap-2"><ShieldCheck size={15} className="mt-0.5" style={{ color: "var(--color-mint)" }} />
                项目数据库、任务记录与 QA 结果保存在本机应用数据目录，不上传云端。</li>
              <li className="flex items-start gap-2"><FolderOpen size={15} className="mt-0.5" style={{ color: "var(--color-primary)" }} />
                素材默认只记录引用路径，不复制原始文件；源文件移动或删除后会显示“文件缺失”。</li>
              <li className="flex items-start gap-2"><ShieldCheck size={15} className="mt-0.5" style={{ color: "var(--color-mint)" }} />
                备份与恢复在设置页操作，目录留空时使用应用数据目录下的默认备份位置。</li>
            </ul>
            <div className="flex flex-wrap gap-2">
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }} onClick={() => goTo(1)}>
                <ChevronLeft size={14} /> 上一步
              </button>
              <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={() => goTo(3)}>
                下一步 <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <ul className="text-sm space-y-2" style={{ color: "var(--color-text-muted)" }}>
              <li>• AI 用于剧情理解与高光建议，可稍后配置；未配置不影响导入、剪辑与本地渲染。</li>
              <li>• API Key 使用系统安全存储，不写入日志或导出包。</li>
              <li>• 每次云端请求前会展示将要发送的字段，原始视频默认不上传。</li>
            </ul>
            <div className="flex flex-wrap gap-2">
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }} onClick={() => goTo(2)}>
                <ChevronLeft size={14} /> 上一步
              </button>
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-primary)", color: "var(--color-primary)" }} onClick={onOpenSettings}>
                <Settings size={14} /> 去设置页配置
              </button>
              <button className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={() => goTo(4)}>
                稍后配置 <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>
              可以先用样例项目验证完整链路，或直接创建空白项目导入自己的素材。
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className="flex items-center gap-1.5 px-4 py-2 rounded text-sm text-white disabled:opacity-50"
                style={{ background: "var(--color-primary-strong)" }}
                onClick={() => onFinish("sample")}
                disabled={creatingSample || !toolsReady}
              >
                <Sparkles size={15} /> {creatingSample ? "生成样例中…" : "创建样例项目"}
              </button>
              <button
                className="flex items-center gap-1.5 px-4 py-2 rounded text-sm"
                style={{ border: "1px solid var(--color-primary)", color: "var(--color-primary)" }}
                onClick={() => onFinish("project")}
              >
                新建空白项目
              </button>
            </div>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>
              样例项目由本机 FFmpeg 生成 12 秒测试画面，不包含外部版权素材。
            </p>
            <div className="flex flex-wrap gap-2">
              <button className="flex items-center gap-1.5 px-3 py-2 rounded text-sm" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }} onClick={() => goTo(3)}>
                <ChevronLeft size={14} /> 上一步
              </button>
              <button className="px-3 py-2 rounded text-sm" style={{ color: "var(--color-text-muted)" }} onClick={() => onFinish("skip")}>
                跳过向导
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
