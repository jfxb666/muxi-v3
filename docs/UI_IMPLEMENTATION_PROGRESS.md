# MUXI production UI implementation progress

Updated: 2026-11-23
Branch: `feat/agent-workbench-v0.3`
Approved direction: Direction 3 — Dual-engine intelligent workspace

## Implemented in this increment

- Added a data-backed Home page at `/`; the page reads the existing project list and project overview IPC APIs.
- Added a project-scoped Workflow overview at `/project/:projectId/workflow`.
- Reorganized the application sidebar into three top-level workspaces: Home, Workflow, and AI Agent.
- Grouped the five existing production pages under the Workflow workspace: asset preparation, content understanding, highlight review, composition, and delivery/export.
- Retained the existing project management route at `/projects` and preserved all existing production, task, report, settings, and help routes.
- The new workflow overview reuses `productionStages` and `STAGE_PAGE_ROUTES`; it does not introduce a second stage-state calculation.
- New Home and Workflow views display existing project summary fields only. They do not fabricate task progress or start production tasks.

## Changed files

- `src/renderer/src/pages/HomePage.tsx` (new)
- `src/renderer/src/pages/WorkflowPage.tsx` (new)
- `src/renderer/src/components/AppShell.tsx`
- `src/renderer/src/App.tsx`

## Not yet completed

- No local `npm run typecheck`, `npm run build`, Vitest, Electron launch, or Playwright run has been executed in this GitHub-only environment.
- No Huashu screenshot, `design_lint.py`, or `polish.py shot` result is claimed.
- The five-stage overview is a navigation and status-orientation layer; stage-specific business pages retain their existing implementation.
- The dedicated Agent workspace visual/interaction redesign and cross-workspace shared-context refinements remain future increments.
- Mobile, keyboard, contrast, and actual Electron behavior still require local browser/device verification.

## Architecture constraints

Preserve HashRouter for packaged `file://` loading, existing preload/IPC APIs, SQLite-backed services, project switching guards, workflow kernel contracts, and all manual confirmation / export gates. Do not replace production React pages with standalone HTML prototypes.
