import { Routes, Route, Navigate } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { ProjectsPage } from "./pages/ProjectsPage";
import { AssetsPage } from "./pages/AssetsPage";
import { ClipsPage } from "./pages/ClipsPage";
import { RendersPage } from "./pages/RendersPage";
import { SettingsPage } from "./pages/SettingsPage";
import { AnalysisPage } from "./pages/AnalysisPage";
import { CandidatesPage } from "./pages/CandidatesPage";
import { BatchesPage } from "./pages/BatchesPage";
import { CompositionPage } from "./pages/CompositionPage";
import { ExportPage } from "./pages/ExportPage";
import { ReportsPage } from "./pages/ReportsPage";
import { TasksPage } from "./pages/TasksPage";
import { HelpCenterPage } from "./pages/HelpCenterPage";
import { AgentPage } from "./pages/AgentPage";
import { HomePage } from "./pages/HomePage";
import { WorkflowPage } from "./pages/WorkflowPage";
import { PackagingPage } from "./pages/PackagingPage";
import { StoryReviewPage } from "./pages/StoryReviewPage";
import { AgentWorkbenchPage } from "./pages/AgentWorkbenchPage";
import { BootSplash } from "./components/BootSplash";

export function App() {
  return (
    <>
      <BootSplash />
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
    </>
  );
}
