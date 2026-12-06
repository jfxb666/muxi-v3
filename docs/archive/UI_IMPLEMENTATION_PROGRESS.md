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


## Increment 2 — workflow handoffs, Agent workspace, shared context, visual system

- Expanded the Workflow overview with stage-specific entry conditions, human confirmation gates, outputs, and recovery guidance.
- Reused `buildGuideSteps` for the canonical first-production guide copy while retaining `productionStages` as the shared summary-state source.
- Added the same project context summary to Workflow and Agent: project name, directory availability, authorization-record state, and project-level production counters.
- Agent now foregrounds the shared project context and provides direct links to the matching Workflow and Task Center.
- Agent action suggestions are presented as action plans with an explicit confirmation affordance and a short local execution/data-boundary explanation.
- Local scan/evidence-preparation controls now require recorded rights confirmation and a usable project directory (`available` or `empty`); the handler enforces the same guard rather than relying only on disabled UI controls.
- Shifted the shared global design tokens and core surfaces from purple toward the selected cool-blue Direction 3 palette; no external font/CDN dependency was added.

## Verification boundaries for increment 2

- Source files were read back from the branch after writes.
- No local typecheck, unit tests, build, Electron launch, Playwright, or Huashu scripts were executed in this environment.
- No screenshot-based layout/contrast/mobile/keyboard acceptance is claimed.
- The project overview still provides aggregate counters rather than a canonical per-stage execution/QA/approval model. The Workflow page therefore explains gates and recovery paths, but does not infer that QA passed or that a task is running from aggregate counts.
- Agent run polling, cancellation, maintenance summary, stage invalidation, and artifact GC continue to use the existing IPC contracts; no new backend executor or task dispatcher is claimed.


### Shared task / artifact context extension

- The Workflow overview now reads the existing `window.muxi.workflows.maintenanceSummary({ projectId })` IPC alongside project overview data.
- It surfaces persisted workflow-stage counts, artifact count, referenced bytes, reused artifact count, and running/failed/completed stage totals. These are the same persisted records already shown in Agent's maintenance center, not a parallel mock data source.
- Added direct Task Center navigation from Workflow so task details remain accessible without duplicating the task-management implementation.
- Empty but accessible project directories are now treated consistently as usable across Home, Workflow, and Agent; missing/unreadable directories still surface a warning.
- Improved the five-stage summary grid breakpoint behavior for narrow and medium windows.


- Both Agent and Workflow now read the same project's active task list via the existing `window.muxi.tasks.list({ projectId, filter: "active", limit: 500 })` API and display the active-task count. A failed read remains “unavailable” rather than being shown as a false zero.


## Increment 3 — integrated five production-stage pages

- Added `WorkflowStageFrame`, a shared production-stage shell used by the five existing business pages: Assets, Analysis, Candidates/Review, Composition/Render, and Export.
- The shared frame provides direct five-stage navigation, current-stage indication, previous/next stage links, a return to the workflow overview, and the same project's live aggregate context plus active-task count.
- Each page shows stage-specific handoff guidance driven by the current project's existing overview fields: rights/directory readiness, registered assets, pending/approved candidates, and completed renders.
- The handoff copy preserves existing business pages as the source of truth. It does not launch tasks, mark stages complete, bypass candidate review, infer QA success, or auto-approve exports.
- Existing page-level functionality and IPC calls remain in place; this increment wraps the pages with shared navigation rather than replacing their domain logic.

## Verification boundaries for increment 3

- Read back the new shared component and all five wrapped page sources from the branch; each page has exactly one matching `WorkflowStageFrame` open/close pair and the intended stage key.
- No local TypeScript check, unit tests, production build, Electron run, browser/Playwright test, screenshot, keyboard/mobile QA, or Huashu scripts were run in this environment.
- The stage progress strip still uses the existing aggregate `productionStages` model; task-specific QA and human approval remain in their respective business/task records.


## Increment 4 — render-to-export task handoff

- Composition now identifies the most recent in-memory render job for the selected variant whose status is actually `completed`, and passes its render-job ID to Export via the `renderJobId` query parameter.
- Export reads that optional ID and selects it only if it exists in the current project's export-candidate response. If it is absent or no longer eligible, the existing current-selection/first-row fallback remains.
- Export continues to enforce its existing QA and human-approval checks before enabling the export action. The URL handoff does not grant approval, alter QA, or bypass backend validation.
- This is a focused task-identity handoff; it does not yet implement a full stage dispatcher or automatically start downstream work.

## Increment 5 — approved-candidate review-to-composition handoff

- The review page now passes the currently selected approved candidate ID into Composition; if the selected candidate is not approved, it passes the first approved candidate from the current project list.
- Composition resolves that ID only against its existing approved, evidence-backed candidate pool. A valid match is surfaced as a highlighted handoff card and is kept visible even when the pool text filter would otherwise hide it.
- The candidate is not inserted into the timeline automatically. The user must inspect the evidence and explicitly choose “加入时间线”; the existing addSegment guard still requires approved review status.
- If the candidate is no longer present in the approved pool, Composition shows a stale/unavailable handoff notice rather than trusting the URL value.
- This preserves project-scoped IPC reads and existing domain records; it does not create duplicate candidate state or bypass review.

## Verification boundaries for increment 5

- Source read-back confirms the review navigation includes the candidate ID and Composition resolves/highlights it from the approved candidate pool.
- No local TypeScript check, unit tests, production build, Electron run, browser/Playwright test, or Huashu scripts were run in this environment.

## Increment 6 — asset → analysis handoff and project-switch safety

- Asset selection now forwards only IDs that still belong to the current project's loaded asset list and whose files are currently available; missing/probe-failed entries are excluded before navigation.
- The Analysis page consumes the one-time session handoff after reading it, so a previous selection is not silently replayed on later visits or refreshes.
- Assets and Analysis now discard out-of-order async load responses and invalidate pending loads on project-route change/unmount, preventing a slower response from the previous project from overwriting the active project's view.
- Analysis continues to validate every handed-off asset ID against the current project's available asset list before selecting it.
- Source-level change only; typecheck, unit tests, build, Electron runtime, and browser QA remain pending.

## Increment 7 — Direction 3 visual-system reconciliation

- Added a final cascade-level reconciliation for legacy violet/glass overrides that were still winning over the initial cool-blue tokens.
- Re-aligned the application background, sidebar, top bar, cards/panels, buttons, inputs, project cards, workflow timeline, assistant surfaces, selection controls, and focus rings to the approved cool-blue workspace palette.
- Kept semantic success, warning, and error colors separate from the primary workspace accent.
- This is a stylesheet source pass, not screenshot-based visual acceptance. Contrast, desktop/mobile layout, keyboard/touch behavior, and Electron rendering still require local verification.

## Increment 8 — compact mobile workspace navigation

- Added a three-destination mobile navigation for Home, Workflow, and AI Agent; the full sidebar is hidden below 900px to preserve the production canvas width.
- The Workflow workspace remains visibly active across its five production-stage routes, including the individual stage pages.
- Added safe-area-aware bottom spacing, reserved content space for the fixed navigation, and moved the assistant floating action above the navigation.
- The mobile navigation uses the same route targets and project-required disabled behavior as the desktop workspace navigation.
- Source-level responsive implementation only; 375px browser/Electron screenshots, touch-target checks, keyboard navigation, and device QA remain pending.

## Increment 9 — review/export project-load isolation

- High-light Review and Delivery/Export now sequence their asynchronous project data loads and ignore late responses after a newer refresh, project switch, or unmount.
- This extends the project-switch protection already added to Assets and Analysis; the Workflow overview already uses effect cancellation.
- Review candidate/asset records and export candidate/history records therefore cannot be overwritten by an older in-flight request from the previous project.
- Source-level change only; runtime, typecheck, tests, build, and Electron/browser QA remain pending.

## Increment 10 — composition batch/variant isolation

- Composition now resets batch, variant, candidate-pool, asset, timeline, validation, version, render-job, and approval state when the project route changes.
- Batch, candidate/asset pool, render-job/approval, variant-list, and variant-detail IPC reads now use independent request sequencing. Late responses from an earlier project, batch, or variant are ignored.
- Switching to an empty batch/variant now explicitly clears dependent state; variant-detail loading runs for the empty selection as well, preventing the previous variant's timeline and validation from remaining visible.
- The project-scope effect invalidates all pending request sequences during cleanup/unmount.
- Source-level state-integrity change only; no typecheck, test suite, build, Electron, or browser QA is claimed.


## Increment 11 — Agent / Workflow / Task Center synchronization

- Agent project overview, active render-task count, and persisted Agent run history now use request sequencing and project identity checks; a slower response from a previous project cannot replace the current project's context.
- Agent run polling is bound to both the active project ID and run ID. Poll results are accepted only when both identifiers match; completion refreshes the same project's overview and active-task count.
- Switching projects resets the Agent conversation, draft, transient busy flags, overview, and selected run so the previous project's chat and execution state are not presented as belonging to the new project.
- Chat replies and local Agent start results are discarded after a project switch; returned run snapshots must identify the project that initiated them. Stale start errors are also ignored.
- Workflow clears its previous project's overview, maintenance summary, active-task count, and error before loading the next project. Its existing effect-cancellation guard still discards late responses.
- Task Center resets project-scoped selection and detail on project changes, filters list responses by `project_id`, and verifies the returned detail's task ID and project ID before displaying it. Detail reads and task actions are guarded against stale project responses.
- These changes reuse existing IPC and SQLite records; no new task schema, duplicate artifact state, or automatic workflow execution was introduced.

## Verification boundaries for increment 11

- GitHub source read-back was used to inspect the changed page implementations and commit contents.
- No local typecheck, unit tests, production build, Electron runtime, browser/Playwright run, or Huashu visual scripts were executed. Do not interpret source review as runtime verification.


## Increment 12 — Home, workflow and shell reliability pass

- Home now supports an explicit refresh of local project data, distinguishes project-list failure from overview-statistics unavailability, and explains partial data instead of presenting missing overview values as zero.
- Home now treats both `available` and `empty` project directories as usable in its primary project status.
- Workflow overview catches thrown IPC failures, always releases its loading state for the active request, and scopes the displayed active-task metric to the route's project.
- The shared five-stage frame applies the same project scope to its active-task metric, keeping stage navigation/context consistent with the selected project.
- AppShell clears project identity/path/overview immediately on project route changes, clears the topbar task count before fetching the next project's tasks, and scopes task-count rows to the active project.
- AppShell project metadata and overview are no longer re-fetched on every route change within the same project; they refresh when the project identity changes.
- These changes preserve existing IPC and persisted data models; no new execution behavior, approvals, or task records were introduced.

## Verification boundaries for increment 12

- Changed source files were read back from the target GitHub branch after writes.
- No local typecheck, tests, production build, Electron runtime, browser/Playwright screenshots, console checks, or Huashu scripts were executed. Runtime acceptance remains outstanding.


## Increment 13 — Production workspace experience pass

- Added a shared `stageReadiness` model alongside the existing real-statistics `productionStages` model. It distinguishes hard prerequisites (for example, missing asset authorization, unusable project directory, no registered assets, or no completed render) from attention guidance (for example, no review candidates or the need to verify timeline/QA/human approval).
- Added `workflowProgress` as a shared summary of stages with persisted output. The summary intentionally counts stage outputs rather than claiming task execution percentages.
- Workflow overview now shows a five-stage production summary, per-stage readiness, entry conditions, recovery guidance, and explicit reminders that overview aggregates do not prove QA or approval.
- The shared `WorkflowStageFrame` now surfaces the same readiness result inside each production page, so navigation and stage-level context use one source of truth.
- Agent workspace now mirrors the same five-stage readiness model, with direct navigation from each stage row to its production page. Existing Agent plans, run event stream, confirmation controls, and maintenance artifact records remain intact.
- Task Center now has local search across task title, task ID, status, progress stage, output path, variant/batch names, and error details; it adds queue status summaries and empty-search feedback.
- Task Center now links a render task back to its composition workspace and, for completed jobs, to the export page using the existing render-job ID. Export's existing project candidate validation, QA failure gate, and approval gate remain authoritative; navigation does not grant export permission.
- Added Direction 3 finishing styles for workflow overview, Agent stage readiness, Task Center search controls, task rows/details, and narrow-screen queue controls.
- No new IPC endpoints, persisted schema, or autonomous production execution were added.

## Verification boundaries for increment 13

- GitHub source read-back confirms the shared readiness model and the corresponding Workflow, Agent, Task Center, stage-frame, and theme changes are present on the development branch.
- No local TypeScript check, unit test, production build, Electron launch, browser/Playwright run, screenshot, console audit, or Huashu script execution was performed. The new UI must still be runtime-validated in the local Windows environment.

- Follow-up: Workflow overview now surfaces up to three persisted failed-stage records with their attempt number and error summary, plus a direct entry into the Agent workflow maintenance center for inspection/reset/requeue. This remains an explicit operator action.


## Increment 14 — Workflow operations, Agent handoff, task provenance and responsive pass

- Workflow overview now loads persisted workflow runs for the active project, supports selecting a run, reads its persisted event stream, and refreshes active/paused/queued run snapshots while they remain non-terminal.
- Run detail now shows stage status, attempt number, declared dependencies, dependency completion warnings, validation status, persisted artifact references, and chronological workflow events.
- Failed idempotent stages can be sent through the existing `retryStage` IPC and are explicitly labeled “重新排队”. The UI states that this only persists the queued state: a complete business-stage dispatcher/executor is not yet connected, so no automatic execution is claimed.
- Workflow stage invalidation is now available from the Workflow run detail. It requires a reason, obtains a server-side impact preview/token, asks for confirmation, then invokes the existing transactional invalidation API for the stage and downstream dependents. Running workflows disable this action.
- Agent now provides an explicit, user-triggered handoff to create a project-scoped `short-drama.batch-edit` workflow run and navigates to its detail using the returned run ID. Existing rights confirmation is required; creation is not described as execution.
- Agent maintenance now separates failed-stage retry queueing from “invalidate this stage and downstream”, while preserving the existing preview-confirmation flow and artifact provenance.
- Task detail now groups origin type, clip/batch/variant identifiers, output artifact location, task controls, QA, approvals, and the persisted task event timeline. Source navigation returns to Composition for batch/variant render jobs.
- Added shared layout hooks and responsive touch/focus/spacing refinements across Home, Workflow, Agent, and Task Center.
- No new IPC contract or persisted database schema was introduced.

## Increment 14 verification boundaries

- GitHub source read-back confirms the new workflow-run UI, existing IPC handoffs, stage invalidation/retry calls, Agent run creation, task provenance panel, and responsive style hooks are present.
- The repository's workflow kernel currently exposes create/list/get/events/retry/invalidation APIs, but the full production-stage dispatcher/executor is not connected. “Create” and “retry” therefore mean persisted run creation/queueing only.
- No local TypeScript check, unit tests, production build, Electron launch, Playwright/browser run, desktop/mobile screenshots, console audit, or Huashu lint/polish execution was performed. Visual QA remains pending in the local runtime.


## Increment 15 — Real short-drama executors and dependency dispatcher

- Registered ten short-drama stage executors in the Electron main-process startup: local asset inventory, scene/Whisper subtitle timing, FFmpeg silence indexing, provider-backed story understanding, deterministic batch planning, silence-onset snapping, independent plan validation, portable timeline-manifest packaging, version-gated native JianYing project generation, and manual acceptance checklist generation.
- Added a per-run serialized dispatcher that claims only dependency-ready stages, advances safe work automatically, stops at each non-read-only permission boundary for exact-stage user approval, and does not carry approval to later stages.
- Executor resolution now happens before claiming a stage. Missing or mismatched handlers leave the stage pending with a stage.executor_missing audit event rather than incrementing the attempt or recording a false business failure.
- Claim selection now skips pending stages whose dependencies are incomplete so independent branches can continue. When remaining work is waiting on failed/blocked predecessors, the run is explicitly paused with an audit event.
- Startup recovery now re-offers queued and paused runs to the dispatcher after recovery. Non-idempotent interrupted stages remain blocked for manual review.
- Short-drama downstream stages compare source fingerprints to upstream artifacts; a changed source requires invalidation/reprocessing instead of mixing artifacts from different source snapshots.
- The duration solver creates/reuses a workflow-run + source-fingerprint-isolated batch when no batch is pinned (defaults: 3 variants, 30–60 seconds, automatic strategy). A transactional onlyIfEmpty guard prevents replacing any existing variant set; retries reuse previously created variants.
- Final automatic outputs include a hash-verified MUXI portable multi-timeline manifest, plus a version-gated native JianYing draft stage when a readable 5.9.x seed exists. The native adapter builds editable video cuts and source-timed ASR subtitle tracks per variant, then runs structural lint/version checks. It does not render a finished video or claim desktop open/save acceptance.
- Added tests/workflow-dispatcher.test.ts for approval gates, missing executors, and independent dependency branches. Tests are source-authored only and have not been run in this environment.

## Increment 15 validation boundary

- GitHub source read-back confirms the dispatcher, executor registration, IPC/preload dispatch path, startup recovery hook, batch isolation guard, artifact stages, and test source are present.
- No local TypeScript check, unit test run, build, Electron launch, media fixture run, Whisper/FFmpeg execution, Playwright/browser QA, screenshot, native Jianying import, or Huashu lint/polish run has been performed. Do not treat source read-back as runtime acceptance.
- Detailed runtime semantics, prerequisites, stage outputs and remaining native-editor boundary: docs/SHORT_DRAMA_WORKFLOW_EXECUTION.md.


### Increment 15 follow-up — idempotency and recovery hardening

- Added schema migration 15 to bind analysis runs to workflow run, per-asset source fingerprint and analysis configuration hash.
- Story-understanding now reuses completed model analysis and candidate rows for the same workflow, asset, source identity, provider endpoint/model and prompt configuration. It does not repeat external calls after downstream artifact-write failure or a same-identity retry.
- Per-asset source fingerprints let an unchanged episode reuse its prior analysis when a different episode in the project changes; project-level fingerprints still guard the multi-asset workflow artifacts and dependency chain.
- Added a real SQLite-backed source test for same-identity reuse and source-fingerprint invalidation. The test source is authored but not executed here.
- Dispatcher now continues independent dependency-ready branches after a stage fails, rather than stopping at the first runtime failure. Stages waiting on failed dependencies remain pending and the run pauses for recovery.
- Claim-time attempt-budget checks also protect crash recovery; an interrupted idempotent stage cannot bypass its configured retry ceiling.
- Stage failure, retry queueing, executor-missing wait, dependency pause and interrupted-run recovery now commit state plus audit events atomically.
- The final checklist-generation phase is classified as an approved local artifact write, rather than a read-only action, because it persists a delivery report.


## Increment 16 — Native JianYing draft execution and subtitle timeline

- Added a pinned capcut-cli 0.36.0 runtime dependency (MIT, zero runtime dependencies) and Electron asarUnpack packaging for its executable files.
- Native generation targets the JianYingPro draft store explicitly on Windows/macOS. It requires a readable JianYing 5.9.x seed, preflights all readable projects in that store, and refuses CapCut/mixed-editor or unsupported versions. It uses --template auto to derive a clean skeleton from the app-authored seed, plus --jianying; it never uses the CapCut bundled template as a JianYing substitute and never passes --force-write.
- Each approved variant becomes a distinct native editable draft. The adapter compiles sequential source-time video cuts and overlays ASR subtitle cues clipped to each selected source interval and remapped onto timeline time.
- Added media-copy preflight with a default 15 GiB total ceiling, deterministic per-run draft naming, ownership sidecars, safe reuse of matching drafts, refusal to overwrite unrelated projects, and post-write lint/version checks.
- The human-review stage now depends on both portable manifest and native JianYing output, verifies each timeline file exists, and records app version, compatibility warnings, paths, media-copy estimate and five desktop acceptance checks.
- Added tests/jianying-adapter.test.ts and tests/short-drama-executors.test.ts; tests are authored but not executed here. No typecheck, unit test, build, Windows Electron, actual JianYing 5.9 import/save/reopen, Whisper/FFmpeg fixture, or desktop visual acceptance is claimed.
- A compatible 5.9.x seed project is a real prerequisite. If the draft store is empty, encrypted/unreadable, mixed-editor or outside the supported range, native export stops safely while the MUXI manifest remains intact.
