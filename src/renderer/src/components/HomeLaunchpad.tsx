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

interface HomeLaunchpadProps {
  env: EnvironmentStatusDto | null;
  recentSessions: RecentSessionSummaryDto[];
  jobs: BackgroundJobDto[];
  hookGeneCount?: number;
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

  return (
    <div className="space-y-6 ios-page-enter" data-testid="home-launchpad">
      {/* Hero Banner */}
      <section className="ios-card p-6 relative overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <button
              type="button"
              onClick={() => onOpenUpdateCenter?.()}
              className="ios-press inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full cursor-pointer"
              style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
              title="点击检查 GitHub 新版本并查看完整版本更新日志"
            >
              <Sparkles size={11} />
              <span>MUXI v{env?.appVersion || "2.0.0"} · MCN 商业旗舰短剧与混剪工作台</span>
              {hasUpdateAvailable && (
                <span className="ml-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold bg-[var(--ios-purple)] text-white">
                  有更新
                </span>
              )}
            </button>
            <h1 className="text-[24px] font-bold tracking-tight leading-snug">
              选择今天的工作流，一键批量出片
            </h1>
            <p className="text-[13px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
              支持「原片短剧高光切片」与「多源同行素材爆款混剪」双引擎并行运转；任务可随时缩小到后台，多部剧并发排队不卡顿。
            </p>
          </div>

          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              <span
                className="text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1"
                style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
              >
                <ShieldCheck size={12} />
                <span>04 原片 PCM 闸门就绪</span>
              </span>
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
      </section>

      {/* Dual Entry Cards */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Entry 1: Original Short Drama Slicer */}
        <button
          type="button"
          data-testid="launch-series-btn"
          onClick={onEnterSeries}
          className="ios-card ios-press text-left p-6 flex flex-col justify-between gap-5 group transition-all hover:scale-[1.008]"
          style={{ border: "1px solid var(--ios-separator-strong)" }}
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm"
                style={{
                  background: "linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)",
                  color: "#FFFFFF",
                }}
              >
                <Scissors size={22} />
              </div>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
              >
                入口 1 · 经典成熟产线
              </span>
            </div>

            <div className="space-y-1.5">
              <h2 className="text-[18px] font-bold tracking-tight">原片短剧切片</h2>
              <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                适合拿到几十集干净短剧原片（`1.mp4…N.mp4`），由 AI 全剧分层通读或视觉直看，按「高光开头 + 悬念断章 + 真静音戛然而止」批量产出 15 条成片。
              </p>
            </div>

            <ul className="space-y-1 text-[12px]" style={{ color: "var(--ios-label-3)" }}>
              <li>• 二刷防撞库 + 单卡锁定局部重排 + 总目录多剧通宵入队</li>
              <li>• Step 2 5 秒真实音画试看 + 0.02s 可视 PCM 音频波形精修</li>
              <li>• 爆款海报压字封面 + 剪映可编辑台词字幕轨 + 运营表 .csv</li>
            </ul>
          </div>

          <div
            className="flex items-center justify-between pt-3 border-t text-[13px] font-semibold"
            style={{ borderColor: "var(--ios-separator)", color: "var(--ios-blue-text)" }}
          >
            <span>进入原片短剧切片</span>
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
          </div>
        </button>

        {/* Entry 2: Multi-Source Mashup Remixer */}
        <button
          type="button"
          data-testid="launch-mashup-btn"
          onClick={onEnterMashup}
          className="ios-card ios-press text-left p-6 flex flex-col justify-between gap-5 group transition-all hover:scale-[1.008]"
          style={{ border: "1.5px solid var(--ios-purple)" }}
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm"
                style={{
                  background: "linear-gradient(135deg, #7C3AED 0%, #EC4899 100%)",
                  color: "#FFFFFF",
                }}
              >
                <Layers size={22} />
              </div>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{ background: "var(--ios-ai-tint)", color: "var(--ios-ai-text)" }}
              >
                入口 2 · 全新过原创混剪
              </span>
            </div>

            <div className="space-y-1.5">
              <h2 className="text-[18px] font-bold tracking-tight">多源爆款混剪</h2>
              <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ios-label-2)" }}>
                适合拖入同剧多条抖音素材（或整目录 10 部剧批量入队）：自动去重下载、去双黑边、跨源对齐扒前贴、剥离同行片尾、三档过原创深度混剪。
              </p>
            </div>

            <ul className="space-y-1 text-[12px]" style={{ color: "var(--ios-label-3)" }}>
              <li>• 深度过原创三板斧 + 跨源响度拉齐 + 切点防残影闪帧</li>
              <li>• 零 Key 3 秒悬念配音前贴 + 自动闪避 BGM + 4 套花字预设</li>
              <li>• 爆款海报压字封面 + 投流基因库飞轮 + 剪映可编辑字幕轨</li>
            </ul>
          </div>

          <div
            className="flex items-center justify-between pt-3 border-t text-[13px] font-semibold"
            style={{ borderColor: "var(--ios-separator)", color: "var(--ios-ai-text)" }}
          >
            <span>进入多源爆款混剪</span>
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
          </div>
        </button>
      </section>

      {/* Active Background Jobs summary if any */}
      {runningJobs.length > 0 && (
        <section className="ios-card p-4 space-y-2">
          <div className="text-[12.5px] font-semibold flex items-center gap-2">
            <Film size={14} style={{ color: "var(--ios-blue-text)" }} />
            <span>后台并发任务进行中（{runningJobs.length}）</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {runningJobs.map((j) => (
              <div
                key={j.jobId}
                className="ios-subcard px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
              >
                <span className="font-semibold truncate">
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
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <div className="text-[13px] font-semibold flex items-center gap-1.5">
            <Clock size={14} style={{ color: "var(--ios-label-3)" }} />
            <span>最近项目（点击秒回审片与导出）</span>
          </div>
          <span className="text-[11.5px]" style={{ color: "var(--ios-label-3)" }}>
            共 {recentSessions.length} 条记录
          </span>
        </div>

        {recentSessions.length === 0 ? (
          <div className="ios-card p-6 text-center text-[12.5px]" style={{ color: "var(--ios-label-3)" }}>
            还没有历史项目，点击上方任一入口开始第一部短剧切片或爆款混剪吧！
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
                  className="ios-card ios-press p-3.5 text-left space-y-2 transition-all hover:-translate-y-0.5 hover:shadow-md"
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
                  <div className="font-semibold text-[13.5px] truncate">《{item.dramaTitle}》</div>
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
