import { useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, FolderOpen, RefreshCw, Settings, ShieldCheck, Sparkles, XCircle } from "lucide-react";
import { Button } from "./ui";

interface SystemHealth {
  appVersion: string;
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  whisper: { available: boolean; version: string | null };
}

export interface EnvironmentItem {
  id: string;
  label: string;
  level: "required" | "optional";
  available: boolean;
  detail: string | null;
  guidance: string | null;
}

export interface OnboardingWizardProps {
  health: SystemHealth | null;
  environmentItems: EnvironmentItem[] | null;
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

function ToolRow({ label, tool, checking, required }: { label: string; tool: { available: boolean; version: string | null }; checking: boolean; required?: boolean }) {
  return (
    <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
      <span className="text-sm flex items-center gap-2">
        {tool.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-error)" }} />}
        {label}
        <span
          className="text-[10.5px] px-1.5 py-0.5 rounded-full flex-shrink-0 font-medium"
          style={{
            color: required ? "var(--color-warning)" : "var(--color-text-dim)",
            border: `1px solid ${required ? "var(--notice-border-warning)" : "var(--color-border)"}`,
            background: required ? "var(--notice-bg-warning)" : "var(--color-surface)",
          }}
        >
          {required ? "必需" : "可选"}
        </span>
      </span>
      <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
        {checking ? "检测中…" : tool.available ? (tool.version || "可用") : "未找到"}
      </span>
    </div>
  );
}

export function OnboardingWizard(props: OnboardingWizardProps) {
  const { health, environmentItems, checkingHealth, toolsReady, creatingSample, onRecheck, onOpenSettings, onFinish } = props;
  const jianyingItem = environmentItems?.find((item) => item.id === "jianying") ?? null;
  const [step, setStep] = useState(readInitialStep);

  const goTo = (next: number) => {
    setStep(next);
    sessionStorage.setItem(STEP_SESSION_KEY, String(next));
  };

  const current = STEPS[step - 1];

  return (
    <div className="mui-onboarding max-w-2xl mx-auto py-10" data-testid="onboarding-wizard">
      <div className="mui-onboarding-panel p-6 rounded-xl" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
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
                className="mui-onboarding-step text-[11px] px-2 py-0.5 rounded"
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
              FFmpeg 与 FFprobe 是创建项目、扫描和渲染的<b style={{ color: "var(--color-text)" }}>必需工具</b>；ASR 是可选增强。
            </p>
            <div className="space-y-2">
              <ToolRow label="FFmpeg" tool={health?.ffmpeg ?? { available: false, version: null }} checking={checkingHealth} required />
              <ToolRow label="FFprobe" tool={health?.ffprobe ?? { available: false, version: null }} checking={checkingHealth} required />
              <ToolRow label="本地 ASR（Whisper）" tool={health?.whisper ?? { available: false, version: null }} checking={checkingHealth} />
              <div className="flex items-center justify-between px-3 py-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <span className="text-sm flex items-center gap-2">
                  {jianyingItem?.available ? <CheckCircle2 size={15} style={{ color: "var(--color-mint)" }} /> : <XCircle size={15} style={{ color: "var(--color-warning)" }} />}
                  剪映草稿库
                  <span className="text-[10px] px-1.5 py-0.5 rounded flex-shrink-0"
                    style={{ color: "var(--color-text-dim)", border: "1px solid var(--color-border)" }}>交付时需要</span>
                </span>
                <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                  {checkingHealth ? "检测中…" : jianyingItem?.available ? (jianyingItem.detail || "可用") : "未检测到"}
                </span>
              </div>
            </div>
            {health && !health.whisper.available && !checkingHealth && (
              <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                本地 ASR 不可用不影响手工剪辑；需要 AI 读取对白时，运行 npm run setup:whisper 后重启应用。
              </div>
            )}
            {!toolsReady && !checkingHealth && (
              <div className="px-3.5 py-2.5 rounded-lg text-xs leading-relaxed" style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning-strong)", color: "var(--color-warning)" }}>
                未检测到可用的媒体工具。请安装 FFmpeg 并确保 ffmpeg / ffprobe 在 PATH 中，或设置
                MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 后重启应用。
              </div>
            )}
            {jianyingItem && !jianyingItem.available && !checkingHealth && jianyingItem.guidance && (
              <div className="px-3 py-2 rounded text-xs" style={{ background: "var(--color-surface-raised)", color: "var(--color-text-muted)" }}>
                {jianyingItem.guidance}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                icon={RefreshCw}
                onClick={onRecheck}
                loading={checkingHealth}
              >
                {checkingHealth ? "检测中…" : "重新检测"}
              </Button>
              <Button
                variant="primary"
                iconAfter={ChevronRight}
                onClick={() => goTo(2)}
                disabled={!toolsReady}
              >
                下一步
              </Button>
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
              <li className="flex items-start gap-2"><FolderOpen size={15} className="mt-0.5" style={{ color: "var(--color-primary)" }} />
                换机或移动素材目录后，到「项目总览 → 更新工作目录」；MUXI 会先预览哪些素材能按相对路径迁移，你确认后才改写路径。</li>
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button icon={ChevronLeft} onClick={() => goTo(1)}>上一步</Button>
              <Button variant="primary" iconAfter={ChevronRight} onClick={() => goTo(3)}>下一步</Button>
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
              <Button icon={ChevronLeft} onClick={() => goTo(2)}>上一步</Button>
              <Button icon={Settings} onClick={onOpenSettings}>去设置页配置</Button>
              <Button variant="primary" iconAfter={ChevronRight} onClick={() => goTo(4)}>稍后配置</Button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>
              可以先用样例项目验证完整链路，或直接创建空白项目导入自己的素材。
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-lg p-3" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                <div className="flex items-center gap-1.5 text-sm font-medium" style={{ color: "var(--color-text)" }}>
                  <Sparkles size={14} style={{ color: "var(--color-primary)" }} /> 样例项目
                </div>
                <ul className="text-xs mt-2 space-y-1" style={{ color: "var(--color-text-muted)" }}>
                  <li>· 本机 FFmpeg 生成 12 秒真实测试画面（无外部版权素材）</li>
                  <li>· 自动扫描入库，并带 3 个预置片段</li>
                  <li>· 适合先走完审核→编排→渲染→导出全流程</li>
                </ul>
                <Button
                  variant="primary"
                  icon={Sparkles}
                  loading={creatingSample}
                  className="mt-3 w-full"
                  onClick={() => onFinish("sample")}
                  disabled={!toolsReady}
                >
                  {creatingSample ? "生成样例中…" : "创建样例项目"}
                </Button>
              </div>
              <div className="rounded-lg p-3" style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                <div className="flex items-center gap-1.5 text-sm font-medium" style={{ color: "var(--color-text)" }}>
                  <FolderOpen size={14} style={{ color: "var(--color-mint)" }} /> 空白项目
                </div>
                <ul className="text-xs mt-2 space-y-1" style={{ color: "var(--color-text-muted)" }}>
                  <li>· 引导你选择自己的素材目录并确认授权</li>
                  <li>· 创建后自动递归扫描该目录中的视频</li>
                  <li>· 适合已经准备好真实素材的情况</li>
                </ul>
                <Button className="mt-3 w-full" onClick={() => onFinish("project")}>
                  新建空白项目
                </Button>
              </div>
            </div>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>
              两条路径都不会上传素材；也可以直接跳过向导，稍后在项目总览开始。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button icon={ChevronLeft} onClick={() => goTo(3)}>上一步</Button>
              <Button variant="ghost" onClick={() => onFinish("skip")}>
                跳过向导
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
