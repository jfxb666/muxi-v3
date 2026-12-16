import {
  AlertTriangle,
  History,
  Moon,
  Scissors,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { AppleProgressHud, AppleSegmentedControl } from "./components/AppleUi";
import { HistorySheet, SettingsSheet } from "./components/Modals";
import { Step1Inputs } from "./components/Step1Inputs";
import { Step2Review } from "./components/Step2Review";
import { Step3Deliver } from "./components/Step3Deliver";
import { type StepId, useMuxiWorkflow } from "./hooks/useMuxiWorkflow";

export function App() {
  const wf = useMuxiWorkflow();

  return (
    <div className="ios-app-canvas h-screen flex flex-col overflow-hidden select-none">
      {/* Apple Unified Frosted Glass 顶部一体导航栏（宽屏光学居中） */}
      <header className="ios-toolbar ios-window-drag relative shrink-0 flex items-center justify-between pl-5 pr-[146px] gap-3 z-30">
        <div className="ios-no-drag flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 ios-squircle ios-icon-brand flex items-center justify-center shrink-0">
            <Scissors size={16} />
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-[15px] tracking-tight whitespace-nowrap">
              MUXI 短剧快剪
            </span>
            {wf.env && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full whitespace-nowrap"
                style={
                  wf.env.ffmpegAvailable
                    ? {
                        background: "var(--ios-green-tint)",
                        color: "var(--ios-green-text)",
                      }
                    : {
                        background: "var(--ios-red-tint)",
                        color: "var(--ios-red-text)",
                      }
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background: wf.env.ffmpegAvailable ? "var(--ios-green)" : "var(--ios-red)",
                  }}
                />
                <span>{wf.env.ffmpegAvailable ? "内置媒体引擎就绪" : "媒体引擎缺失"}</span>
              </span>
            )}
          </div>
        </div>

        <nav
          aria-label="剪辑步骤"
          className="ios-no-drag shrink-0 xl:absolute xl:left-1/2 xl:-translate-x-1/2"
        >
          <AppleSegmentedControl<StepId>
            ariaLabel="剪辑步骤"
            value={wf.step}
            onChange={(next) => {
              if (next === 1 || wf.session) wf.setStep(next);
            }}
            options={[
              { value: 1, label: "1. 放入素材", done: Boolean(wf.inspection) },
              {
                value: 2,
                label: "2. 预览与微调排片",
                disabled: !wf.session,
                done: Boolean(wf.session && wf.step === 3),
              },
              { value: 3, label: "3. 导入剪映 / 导出视频", disabled: !wf.session },
            ]}
          />
        </nav>

        <div className="ios-no-drag flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => wf.setHistoryOpen(true)}
            className="ios-btn-glass ios-press h-8 px-3 rounded-full text-[12px] font-medium flex items-center gap-1.5"
            title="查看最近排片记录"
          >
            <History size={13} />
            <span className="tabular-nums">记录 ({wf.recentSessions.length})</span>
          </button>

          <button
            type="button"
            onClick={() => wf.setSettingsOpen(true)}
            className="ios-btn-glass ios-press h-8 px-3 rounded-full text-[12px] font-medium flex items-center gap-1.5"
            title="设置与 AI 增强"
          >
            <Settings size={13} />
            <span>设置</span>
            {wf.env?.aiConfigured && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: "var(--ios-purple)" }}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => wf.setTheme(wf.theme === "dark" ? "light" : "dark")}
            className="ios-btn-glass ios-press w-8 h-8 rounded-full flex items-center justify-center"
            aria-label="切换亮暗主题"
            title={wf.theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
          >
            {wf.theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </header>

      {/* 主内容流 */}
      <main className="flex-1 overflow-y-auto ios-scroll px-6 py-6">
        <div className="max-w-5xl mx-auto space-y-5">
          {wf.errorBanner && (
            <div
              className="rounded-2xl px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ios-page-enter"
              style={{
                background: "var(--ios-red-tint)",
                border: "1px solid var(--ios-red-border)",
                color: "var(--ios-red-text)",
              }}
            >
              <div className="flex items-center gap-2 select-text">
                <AlertTriangle size={15} className="shrink-0" />
                <span>{wf.errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => wf.setErrorBanner(null)}
                className="p-1 rounded-full hover:bg-black/5"
                aria-label="关闭错误提示"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {wf.step === 1 && (
            <Step1Inputs
              env={wf.env}
              episodesDir={wf.episodesDir}
              setEpisodesDir={wf.setEpisodesDir}
              templatePngPath={wf.templatePngPath}
              setTemplatePngPath={wf.setTemplatePngPath}
              enableTemplate={wf.enableTemplate}
              setEnableTemplate={wf.setEnableTemplate}
              outrosDir={wf.outrosDir}
              setOutrosDir={wf.setOutrosDir}
              enableOutro={wf.enableOutro}
              setEnableOutro={wf.setEnableOutro}
              clipCount={wf.clipCount}
              setClipCount={wf.setClipCount}
              minDurationMin={wf.minDurationMin}
              setMinDurationMin={wf.setMinDurationMin}
              maxDurationMin={wf.maxDurationMin}
              setMaxDurationMin={wf.setMaxDurationMin}
              analysisMode={wf.analysisMode}
              setAnalysisMode={wf.setAnalysisMode}
              thinkingDepth={wf.thinkingDepth}
              setThinkingDepth={wf.setThinkingDepth}
              visionQuality={wf.visionQuality}
              setVisionQuality={wf.setVisionQuality}
              pacingStrategy={wf.pacingStrategy}
              setPacingStrategy={wf.setPacingStrategy}
              inspection={wf.inspection}
              inspecting={wf.inspecting}
              overlayPreview={wf.overlayPreview}
              previewingOverlay={wf.previewingOverlay}
              busyLabel={wf.busyLabel}
              onInspect={wf.triggerInspect}
              onPreviewOverlay={(p) => wf.triggerOverlayPreview(p)}
              onClearOverlay={wf.clearOverlay}
              onPickEpisodesDir={wf.handlePickEpisodesDir}
              onPickTemplatePng={wf.handlePickTemplatePng}
              onPickOutrosDir={wf.handlePickOutrosDir}
              onCreateDemo={wf.handleCreateDemo}
              onGeneratePlan={wf.handleGeneratePlan}
              onOpenSettings={() => wf.setSettingsOpen(true)}
            />
          )}

          {wf.step === 2 && wf.session && (
            <Step2Review
              session={wf.session}
              onBackToStep1={() => wf.setStep(1)}
              onNextToStep3={() => wf.setStep(3)}
              onNudge={wf.handleNudge}
              onTitleBlur={wf.handleTitleBlur}
              onSpawnVariant={wf.handleSpawnVariant}
              onSwapEnding={wf.handleSwapEnding}
              onDeleteClip={wf.handleDeleteClip}
              onExportSingleMp4={(no) => wf.handleExportMp4([no])}
            />
          )}

          {wf.step === 3 && wf.session && (
            <Step3Deliver
              session={wf.session}
              env={wf.env}
              draftNameInput={wf.draftNameInput}
              setDraftNameInput={wf.setDraftNameInput}
              draftsRootInput={wf.draftsRootInput}
              setDraftsRootInput={wf.setDraftsRootInput}
              draftResult={wf.draftResult}
              mp4Result={wf.mp4Result}
              busyLabel={wf.busyLabel}
              jianyingNotice={wf.jianyingNotice}
              refreshingJianying={wf.refreshingJianying}
              closingJianying={wf.closingJianying}
              onRefreshJianyingStatus={() => wf.handleRefreshJianyingStatus(false)}
              onCloseJianying={wf.handleCloseJianying}
              onLaunchJianying={wf.handleLaunchJianying}
              onBackToStep2={() => wf.setStep(2)}
              onPickDraftsRoot={async () => {
                const p = await window.muxi.pickDirectory(
                  "选择剪映 JianyingPro Drafts 目录",
                  wf.draftsRootInput,
                );
                if (p) wf.setDraftsRootInput(p);
              }}
              onExportJianying={wf.handleExportJianying}
              onExportAllMp4={() => wf.handleExportMp4()}
              onOpenPath={async (target) => {
                await window.muxi.openPath(target);
              }}
            />
          )}
        </div>
      </main>

      <AppleProgressHud
        busyLabel={wf.busyLabel}
        progress={wf.progress}
        onCancel={() => void window.muxi.cancelActiveTask()}
      />

      <SettingsSheet
        open={wf.settingsOpen}
        onClose={() => wf.setSettingsOpen(false)}
        settings={wf.settings}
        cfgDraftsRoot={wf.cfgDraftsRoot}
        setCfgDraftsRoot={wf.setCfgDraftsRoot}
        cfgOutrosDir={wf.cfgOutrosDir}
        setCfgOutrosDir={wf.setCfgOutrosDir}
        cfgVendor={wf.cfgVendor}
        setCfgVendor={wf.setCfgVendor}
        cfgBaseUrl={wf.cfgBaseUrl}
        setCfgBaseUrl={wf.setCfgBaseUrl}
        cfgModel={wf.cfgModel}
        setCfgModel={wf.setCfgModel}
        cfgApiKey={wf.cfgApiKey}
        setCfgApiKey={wf.setCfgApiKey}
        aiTestStatus={wf.aiTestStatus}
        fetchedModels={wf.fetchedModels}
        fetchingModels={wf.fetchingModels}
        onFetchModels={wf.handleFetchModels}
        onPickDraftsRoot={async () => {
          const p = await window.muxi.pickDirectory("选择剪映草稿根目录", wf.cfgDraftsRoot);
          if (p) wf.setCfgDraftsRoot(p);
        }}
        onPickOutrosDir={async () => {
          const p = await window.muxi.pickDirectory("选择常用片尾目录", wf.cfgOutrosDir);
          if (p) wf.setCfgOutrosDir(p);
        }}
        onClearApiKey={wf.handleClearApiKey}
        onTestAi={wf.handleTestAi}
        onExportDiagnostics={wf.handleExportDiagnostics}
        onSaveSettings={wf.handleSaveSettings}
      />

      <HistorySheet
        open={wf.historyOpen}
        onClose={() => wf.setHistoryOpen(false)}
        recentSessions={wf.recentSessions}
        onLoadRecent={wf.handleLoadRecent}
      />
    </div>
  );
}
