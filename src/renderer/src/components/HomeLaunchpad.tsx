import {
  ArrowRight,
  BarChart3,
  Clock,
  Command,
  Cpu,
  Film,
  Layers,
  Scissors,
  Settings,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import type {
  BackgroundJobDto,
  EnvironmentStatusDto,
  RecentSessionSummaryDto,
} from "../../../shared/duanju-ipc";
import type { WorkflowStepId } from "@shared/workflow-state";

type ResumePoint = { title: string; step: WorkflowStepId };

function entryLabel(fallback: string, resume?: ResumePoint) {
  if (!resume) return fallback;
  const action = resume.step === 1 ? "继续设置" : resume.step === 2 ? "继续审片" : "继续交付";
  return resume.title.trim() ? `${action} · ${resume.title}` : action;
}

interface HomeLaunchpadProps {
  env: EnvironmentStatusDto | null;
  recentSessions: RecentSessionSummaryDto[];
  jobs: BackgroundJobDto[];
  hookGeneCount?: number;
  seriesResume?: ResumePoint;
  mashupResume?: ResumePoint;
  onEnterSeries: () => void;
  onEnterMashup: () => void;
  onOpenRecent: (item: RecentSessionSummaryDto) => void;
  onOpenSettings: () => void;
  onOpenAnalytics?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenEnvSetup: () => void;
  onOpenUpdateCenter?: () => void;
  hasUpdateAvailable?: boolean;
}

export function HomeLaunchpad({
  env,
  recentSessions,
  jobs,
  hookGeneCount = 0,
  seriesResume,
  mashupResume,
  onEnterSeries,
  onEnterMashup,
  onOpenRecent,
  onOpenSettings,
  onOpenAnalytics,
  onOpenCommandPalette,
  onOpenEnvSetup,
  onOpenUpdateCenter,
  hasUpdateAvailable,
}: HomeLaunchpadProps) {
  const runningJobs = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const mediaReady = Boolean(env?.ffmpegAvailable && env.ffprobeAvailable);

  return (
    <div className="home-launchpad space-y-6 ios-page-enter" data-testid="home-launchpad">
      {/* Hero Banner */}
      <section className="home-hero ios-card relative overflow-hidden">
        <div className="home-hero-glow home-hero-glow-blue" aria-hidden="true" />
        <div className="home-hero-glow home-hero-glow-purple" aria-hidden="true" />
        <div className="home-hero-grid" aria-hidden="true" />
        <div className="home-hero-content">
          <div className="space-y-3 max-w-2xl relative">
            <button
              type="button"
              onClick={() => onOpenUpdateCenter?.()}
              className="home-eyebrow ios-press inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full cursor-pointer"
              style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
              title="点击检查 GitHub 新版本并查看完整版本更新日志"
            >
              <Sparkles size={11} />
              <span>MUXI {env?.appVersion ? `v${env.appVersion}` : "工作台"}</span>
              {hasUpdateAvailable && (
                <span className="ml-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold bg-[var(--ios-purple)] text-white">
                  有更新
                </span>
              )}
            </button>
            <h1 className="text-[clamp(26px,3vw,38px)] font-bold tracking-[-0.035em] leading-[1.12]">
              从哪种素材开始？
            </h1>
            <p className="max-w-xl text-[13.5px] leading-[1.75]" style={{ color: "var(--ios-label-2)" }}>
              按素材选择工作流，审片后可写入剪映草稿或导出 MP4。
            </p>
            <div className="home-hero-note flex items-center gap-2 text-[11px]" style={{ color: "var(--ios-label-3)" }}>
              <span className="home-live-dot" aria-hidden="true" />
              <span>{runningJobs.length ? `后台正在处理 ${runningJobs.length} 个任务，可继续新建项目` : "支持本地离线排片，生成后可继续微调"}</span>
            </div>
          </div>

          <div className="home-hero-actions flex flex-col items-end gap-3 relative">
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {env?.ffmpegAvailable && (
              <span
                className="text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <ShieldCheck size={12} />
                <span>FFmpeg 就绪</span>
              </span>
              )}
              {env?.whisperAvailable && (
                <span
                  className="text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1"
                  style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                >
                  <Cpu size={12} />
                  <span>内置离线 Whisper 就绪</span>
                </span>
              )}
              {env?.hardwareEncoderLabel && (
                <span
                  className="text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1"
                  style={
                    env.hardwareEncoder && env.hardwareEncoder !== "libx264"
                      ? { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }
                      : { background: "var(--ios-inset)", color: "var(--ios-label-2)" }
                  }
                >
                  <span>{env.hardwareEncoderLabel}</span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {onOpenCommandPalette && (
                <button
                  type="button"
                  onClick={onOpenCommandPalette}
                  className="ios-btn-glass ios-press px-3 py-1.5 rounded-full text-[11.5px] font-medium flex items-center gap-1.5"
                  title="打开全局快速命令面板 (Ctrl+K)"
                >
                  <Command size={12} />
                  <span>快速跳转</span>
                  <kbd className="font-mono text-[10px] opacity-75">Ctrl+K</kbd>
                </button>
              )}
              {onOpenAnalytics && (
                <button
                  type="button"
                  onClick={onOpenAnalytics}
                  className="ios-btn-tinted ios-press px-3 py-1.5 rounded-full text-[11.5px] font-semibold flex items-center gap-1.5"
                  title="导入抖音/快手投流复盘 CSV，自动提炼爆款钩子基因反哺 AI 导演"
                >
                  <BarChart3 size={12} />
                  <span>{hookGeneCount > 0 ? `投流基因库 (${hookGeneCount})` : "投流数据飞轮"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onOpenEnvSetup}
                className="ios-btn-glass ios-press px-3 py-1.5 rounded-full text-[11.5px] font-medium flex items-center gap-1.5"
                title="体检 FFmpeg / Whisper / OCR / 显卡硬编并一键自动补齐缺失组件"
              >
                <Wrench size={12} />
                <span>环境体检 / 自动安装</span>
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="ios-btn-glass ios-press px-3 py-1.5 rounded-full text-[11.5px] font-medium flex items-center gap-1.5"
              >
                <Settings size={12} />
                <span>
                  {env?.aiConfigured
                    ? `当前 AI：${env.activeProviderName || env.aiVendorLabel} / ${env.aiModel}`
                    : "配置 Magpie 风格多自定义 AI 模型（也可纯离线出片）"}
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="home-metrics" aria-label="工作台概览">
          <div className="home-metric">
            <span className="home-metric-value">{recentSessions.length}</span>
            <span className="home-metric-label">历史项目</span>
          </div>
          <div className="home-metric">
            <span className="home-metric-value">{runningJobs.length}</span>
            <span className="home-metric-label">进行中任务</span>
          </div>
          <div className="home-metric">
            <span className="home-metric-value">{hookGeneCount}</span>
            <span className="home-metric-label">投流基因</span>
          </div>
          <div className="home-metric home-metric-status" data-ready={mediaReady}>
            <span className="home-metric-status-dot" aria-hidden="true" />
            <span className="home-metric-value home-metric-status-value">{!env ? "检测中" : mediaReady ? "就绪" : "待配置"}</span>
            <span className="home-metric-label">本地引擎</span>
          </div>
        </div>
      </section>

      {/* Dual Entry Cards */}
      <section className="home-workflows grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Entry 1: Original Short Drama Slicer */}
        <button
          type="button"
          data-testid="launch-series-btn"
          onClick={onEnterSeries}
          className="home-workflow-card home-workflow-card-blue ios-card ios-press text-left p-6 flex flex-col justify-between gap-5 group transition-all"
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div
                className="home-workflow-icon w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm"
              >
                <Scissors size={22} />
              </div>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                按集编号的原片
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <h2 className="text-[20px] font-bold tracking-tight">原片短剧切片</h2>
                <span className="home-workflow-arrow" aria-hidden="true"><ArrowRight size={14} /></span>
              </div>
              <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                导入整部剧的分集目录，沿剧情顺序截取高光开头与悬念结尾。
              </p>
            </div>

            <ul className="home-feature-list space-y-2 text-[12px]" style={{ color: "var(--ios-label-3)" }}>
              <li><span>01</span>识别分集顺序和总时长，按需叠加模板与片尾</li>
              <li><span>02</span>试听开头与结尾，用波形微调人声切点</li>
              <li><span>03</span>锁定满意的片段，重新生成其余方案</li>
            </ul>
          </div>

          <div
            className="flex items-center justify-between pt-3 border-t text-[13px] font-semibold"
            style={{ borderColor: "var(--ios-separator)", color: "var(--ios-blue-text)" }}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{entryLabel("进入原片短剧切片", seriesResume)}</span>
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
          </div>
        </button>

        {/* Entry 2: Multi-Source Mashup Remixer */}
        <button
          type="button"
          data-testid="launch-mashup-btn"
          onClick={onEnterMashup}
          className="home-workflow-card home-workflow-card-purple ios-card ios-press text-left p-6 flex flex-col justify-between gap-5 group transition-all"
          style={{ border: "1.5px solid var(--ios-purple)" }}
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div
                className="home-workflow-icon w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm"
              >
                <Layers size={22} />
              </div>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
              >
                同一部剧的多个视频
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <h2 className="text-[20px] font-bold tracking-tight">多源爆款混剪</h2>
                <span className="home-workflow-arrow" aria-hidden="true"><ArrowRight size={14} /></span>
              </div>
              <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                导入同剧的多个版本，匹配前贴和正片，在相同剧情处切换素材。
              </p>
            </div>

            <ul className="home-feature-list space-y-2 text-[12px]" style={{ color: "var(--ios-label-3)" }}>
              <li><span>01</span>检查画幅和可用时长，识别素材之间的重合片段</li>
              <li><span>02</span>核对换源点、音量变化和结尾，切换备选方案</li>
              <li><span>03</span>添加标题、配音或音乐，逐条检查成片</li>
            </ul>
          </div>

          <div
            className="flex items-center justify-between pt-3 border-t text-[13px] font-semibold"
            style={{ borderColor: "var(--ios-separator)", color: "var(--ios-ai-text)" }}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{entryLabel("进入多源爆款混剪", mashupResume)}</span>
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
          </div>
        </button>
      </section>

      {/* Active Background Jobs summary if any */}
      {runningJobs.length > 0 && (
        <section className="home-jobs ios-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="text-[12.5px] font-semibold flex items-center gap-2">
            <Film size={14} style={{ color: "var(--ios-blue-text)" }} />
            <span>后台并发任务进行中（{runningJobs.length}）</span>
            </div>
            <span className="text-[10.5px] font-medium" style={{ color: "var(--ios-label-3)" }}>实时同步</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {runningJobs.map((j) => (
              <div
                key={j.jobId}
                className="home-job-row ios-subcard px-3 py-2.5 flex items-center justify-between gap-3 text-[12px]"
              >
                <span className="home-job-pulse" aria-hidden="true" />
                <span className="font-semibold truncate flex-1">
                  {j.kind.startsWith("mashup") ? "[混剪] " : "[短剧] "}
                  {j.dramaTitle}
                </span>
                <span className="tabular-nums font-semibold shrink-0" style={{ color: "var(--ios-blue-text)" }}>
                  {j.percent}%
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recent Projects across both workflows */}
      <section className="home-recent space-y-2.5">
        <div className="flex items-end justify-between px-1">
          <div className="text-[13px] font-semibold flex items-center gap-1.5">
            <Clock size={14} style={{ color: "var(--ios-label-3)" }} />
            <span>最近项目</span>
          </div>
          <span className="text-[11.5px]" style={{ color: "var(--ios-label-3)" }}>
            共 {recentSessions.length} 条记录
          </span>
        </div>

        {recentSessions.length === 0 ? (
          <div className="muxi-empty">
            <strong>还没有项目</strong>
            <span>完成首次排片后，可从这里继续审片或导出。</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {recentSessions.slice(0, 6).map((item) => {
              const isMashup = item.workflowKind === "mashup";
              return (
                <button
                  key={item.sessionId}
                  type="button"
                  onClick={() => onOpenRecent(item)}
                  className="home-recent-card ios-card ios-press p-4 text-left space-y-2.5 transition-all"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
                      style={
                        isMashup
                          ? { background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }
                          : { background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }
                      }
                    >
                      {isMashup ? "多源混剪" : "短剧切片"}
                    </span>
                    <span className="text-[11px] font-semibold tabular-nums" style={{ color: "var(--ios-label-2)" }}>
                      {item.clipCount} 条
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="home-recent-icon" aria-hidden="true"><Film size={13} /></div>
                    <div className="font-semibold text-[13.5px] truncate">《{item.dramaTitle}》</div>
                  </div>
                  <div className="text-[11px] font-mono truncate" style={{ color: "var(--ios-label-3)" }}>
                    {item.episodesDir}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
