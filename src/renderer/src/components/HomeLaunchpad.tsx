import {
  ArrowRight, ArrowUpRight, BarChart3, ChevronRight, Clock, Command, Film, FolderOpen,
  Layers, Library, MonitorPlay, PanelsTopLeft, Scissors, Sparkles, Zap, type LucideIcon,
} from "lucide-react";
import {
  SCENARIO_PRESETS,
  type BackgroundJobDto,
  type EnvironmentStatusDto,
  type RecentSessionSummaryDto,
  type ScenarioPresetId,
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
  onStartWithPreset?: (presetId: string) => void;
}

const presetIcons = {
  douyin_ad_burst: Zap,
  kuaishou_matrix_remix: PanelsTopLeft,
  channels_story_long: MonitorPlay,
  jianying_clean_master: Library,
} satisfies Record<ScenarioPresetId, LucideIcon>;

function WorkflowEntry({ mashup = false, resume }: { mashup?: boolean; resume?: ResumePoint }) {
  const Icon = mashup ? Layers : Scissors;
  const name = mashup ? "多源爆款混剪" : "原片短剧切片";
  return (
    <>
      <span className="home-workflow-heading">
        <span className="home-workflow-icon"><Icon size={21} aria-hidden="true" /></span>
        <span className="home-workflow-name">{name}</span>
        <span className="home-track" aria-hidden="true"><i /><i /><i /></span>
      </span>
      <span className="home-workflow-description">
        {mashup
          ? "导入同一部剧的多个版本，匹配高光开头，在相同剧情处切换素材。"
          : "导入按集编号的原片，顺着剧情选取高光开头和悬念结尾。"}
      </span>
      <span className="home-workflow-next">
        <span>{entryLabel(`进入${name}`, resume)}</span>
        <span className="home-workflow-arrow"><ArrowRight size={16} aria-hidden="true" /></span>
      </span>
    </>
  );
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
  onStartWithPreset,
}: HomeLaunchpadProps) {
  const runningJobs = jobs.filter((job) => job.status === "running" || job.status === "queued");
  const mediaReady = Boolean(env?.ffmpegAvailable && env.ffprobeAvailable);
  const engineStatus = !env ? "检测中" : mediaReady ? "就绪" : "待配置";
  const version = env?.appVersion ? `v${env.appVersion}` : null;

  return (
    <div className="home-launchpad ios-page-enter" data-testid="home-launchpad">
      <section className="studio-cockpit-hero home-hero ios-card" aria-label="工作台概览">
        <div className="home-hero-content">
          <h1 className="muxi-page-title">剪辑工作台</h1>
          <div className="home-hero-note">
            <button
              type="button"
              className="home-metric-status ios-press"
              data-ready={env ? mediaReady : undefined}
              onClick={onOpenEnvSetup}
              title={["打开环境体检与安装", env?.whisperAvailable && "离线语音识别可用", env?.hardwareEncoderLabel].filter(Boolean).join(" · ")}
            >
              <span className="home-metric-status-dot" aria-hidden="true" />
              <span role="status">本地引擎{engineStatus}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            {onOpenUpdateCenter ? (
              <button
                type="button"
                className="home-eyebrow ios-press"
                onClick={onOpenUpdateCenter}
                title="检查更新并查看版本记录"
              >
                {version && <span>{version}</span>}
                <span>{hasUpdateAvailable ? "有更新" : "检查更新"}</span>
              </button>
            ) : version && <span className="home-eyebrow">{version}</span>}
          </div>
        </div>
        <div className="home-hero-actions" role="group" aria-label="工作台快捷操作">
          {onOpenAnalytics && (
            <button type="button" onClick={onOpenAnalytics} className="ios-btn-glass ios-press" title="导入投流数据，查看高效开场">
              <BarChart3 size={15} aria-hidden="true" />
              投流复盘{hookGeneCount > 0 && <span className="tabular-nums">({hookGeneCount})</span>}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className="ios-btn-ai ios-press"
            title={env?.aiConfigured ? "查看或切换已配置的 AI 模型" : "配置 AI 模型，也可使用本地规则离线排片"}
          >
            <Sparkles size={15} aria-hidden="true" />
            AI 模型中心
          </button>
        </div>
      </section>

      <section className="home-workflows" aria-label="按素材开始">
        <button
          type="button"
          data-testid="launch-series-btn"
          title={entryLabel("进入原片短剧切片", seriesResume)}
          onClick={onEnterSeries}
          className="home-workflow-card home-workflow-card-blue ios-card ios-press"
        >
          <WorkflowEntry resume={seriesResume} />
        </button>
        <button
          type="button"
          data-testid="launch-mashup-btn"
          title={entryLabel("进入多源爆款混剪", mashupResume)}
          onClick={onEnterMashup}
          className="home-workflow-card home-workflow-card-purple ios-card ios-press"
        >
          <WorkflowEntry mashup resume={mashupResume} />
        </button>
      </section>

      {onStartWithPreset && (
        <section className="scenario-preset-grid" aria-label="按场景快速启动">
          {SCENARIO_PRESETS.map((preset) => {
            const Icon = presetIcons[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                className="scenario-preset-card ios-press"
                data-preset-id={preset.id}
                onClick={() => onStartWithPreset(preset.id)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{preset.label}<small>{preset.tagline}</small></span>
              </button>
            );
          })}
        </section>
      )}

      {runningJobs.length > 0 && (
        <section className="home-jobs ios-card" aria-label="后台任务">
          <h2 className="home-section-title"><Film size={15} aria-hidden="true" />后台任务 · {runningJobs.length}</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {runningJobs.map((job) => (
              <div key={job.jobId} className="home-job-row ios-subcard">
                <span className="home-job-pulse" aria-hidden="true" />
                <span className="truncate flex-1" title={job.dramaTitle}>
                  {job.kind.startsWith("mashup") ? "混剪" : "切片"} · {job.dramaTitle}
                </span>
                <strong className="tabular-nums">{job.status === "queued" ? "排队中" : `${job.percent}%`}</strong>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="home-recent" aria-label="最近项目">
        <div className="home-recent-heading">
          <h2 className="home-section-title">
            <Clock size={15} aria-hidden="true" />
            最近项目
            {recentSessions.length > 0 && <span className="tabular-nums">共 {recentSessions.length} 条</span>}
          </h2>
          {onOpenCommandPalette && (
            <button type="button" onClick={onOpenCommandPalette} className="ios-press" title="搜索项目或跳转到常用操作">
              <Command size={14} aria-hidden="true" />快速跳转<kbd>Ctrl+K</kbd>
            </button>
          )}
        </div>
        {recentSessions.length === 0 ? (
          <div className="muxi-empty">
            <FolderOpen size={22} aria-hidden="true" />
            <strong>还没有项目</strong>
            <span>从上方选择素材类型，首次排片后就能在这里继续审片或导出。</span>
          </div>
        ) : (
          <div className="home-recent-list">
            {recentSessions.slice(0, 6).map((item) => {
              const isMashup = item.workflowKind === "mashup";
              const Icon = isMashup ? Layers : Scissors;
              return (
                <button
                  key={item.sessionId}
                  type="button"
                  className="home-recent-card ios-card ios-press"
                  onClick={() => onOpenRecent(item)}
                  title={`${item.dramaTitle} · ${item.episodesDir}`}
                  data-flow={isMashup ? "mashup" : "series"}
                >
                  <span className="home-recent-icon"><Icon size={15} aria-hidden="true" /></span>
                  <span className="min-w-0">
                    <strong className="block truncate">{item.dramaTitle}</strong>
                    <span className="home-recent-meta">
                      {isMashup ? "多源混剪" : "短剧切片"} · {item.clipCount} 条
                    </span>
                    <span className="block truncate font-mono">{item.episodesDir}</span>
                  </span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
