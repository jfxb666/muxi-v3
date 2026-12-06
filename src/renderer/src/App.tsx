import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { BootSplash } from "./components/BootSplash";

// 路由按需懒加载：将 19 个页面拆为独立 chunk，避免首屏主包体积过大。
const HomePage = lazy(() => import("./pages/HomePage").then((m) => ({ default: m.HomePage })));
const ProjectsPage = lazy(() => import("./pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage })));
const AgentWorkbenchPage = lazy(() => import("./pages/AgentWorkbenchPage").then((m) => ({ default: m.AgentWorkbenchPage })));
const WorkflowPage = lazy(() => import("./pages/WorkflowPage").then((m) => ({ default: m.WorkflowPage })));
const AssetsPage = lazy(() => import("./pages/AssetsPage").then((m) => ({ default: m.AssetsPage })));
const AgentPage = lazy(() => import("./pages/AgentPage").then((m) => ({ default: m.AgentPage })));
const ClipsPage = lazy(() => import("./pages/ClipsPage").then((m) => ({ default: m.ClipsPage })));
const RendersPage = lazy(() => import("./pages/RendersPage").then((m) => ({ default: m.RendersPage })));
const TasksPage = lazy(() => import("./pages/TasksPage").then((m) => ({ default: m.TasksPage })));
const AnalysisPage = lazy(() => import("./pages/AnalysisPage").then((m) => ({ default: m.AnalysisPage })));
const StoryReviewPage = lazy(() => import("./pages/StoryReviewPage").then((m) => ({ default: m.StoryReviewPage })));
const CandidatesPage = lazy(() => import("./pages/CandidatesPage").then((m) => ({ default: m.CandidatesPage })));
const BatchesPage = lazy(() => import("./pages/BatchesPage").then((m) => ({ default: m.BatchesPage })));
const PackagingPage = lazy(() => import("./pages/PackagingPage").then((m) => ({ default: m.PackagingPage })));
const CompositionPage = lazy(() => import("./pages/CompositionPage").then((m) => ({ default: m.CompositionPage })));
const ExportPage = lazy(() => import("./pages/ExportPage").then((m) => ({ default: m.ExportPage })));
const ReportsPage = lazy(() => import("./pages/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const HelpCenterPage = lazy(() => import("./pages/HelpCenterPage").then((m) => ({ default: m.HelpCenterPage })));

function PageLoadingFallback() {
  return (
    <div className="flex min-h-[240px] items-center justify-center text-xs text-[var(--color-text-muted)]">
      正在加载工作台模块…
    </div>
  );
}

export function App() {
  return (
    <>
      <BootSplash />
      <Suspense fallback={<PageLoadingFallback />}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/agent" element={<AgentWorkbenchPage />} />
            <Route path="/project/:projectId/workflow" element={<WorkflowPage />} />
            <Route path="/project/:projectId/assets" element={<AssetsPage />} />
            <Route path="/project/:projectId/agent" element={<AgentPage />} />
            <Route path="/project/:projectId/clips" element={<ClipsPage />} />
            <Route path="/project/:projectId/renders" element={<RendersPage />} />
            <Route path="/project/:projectId/tasks" element={<TasksPage />} />
            <Route path="/project/:projectId/analysis" element={<AnalysisPage />} />
            <Route path="/project/:projectId/story" element={<StoryReviewPage />} />
            <Route path="/project/:projectId/candidates" element={<CandidatesPage />} />
            <Route path="/project/:projectId/batches" element={<BatchesPage />} />
            <Route path="/project/:projectId/packaging" element={<PackagingPage />} />
            <Route path="/project/:projectId/composition" element={<CompositionPage />} />
            <Route path="/project/:projectId/export" element={<ExportPage />} />
            <Route path="/project/:projectId/reports" element={<ReportsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/help" element={<HelpCenterPage />} />
            <Route path="/help/:articleId" element={<HelpCenterPage />} />

            <Route path="*" element={<Navigate to="/projects" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </>
  );
}
