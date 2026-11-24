# Polish log · Phase 1 first pass

## Scope and honesty
Three prototype HTML files were authored for comparison. The current environment provides GitHub repository read/write access but no checked-out browser runtime for running the Huashu screenshot/lint scripts. Therefore no Playwright screenshots, design_lint report, or browser-console verification is claimed.

## First-pass self-review
1. **Interaction clarity** — all three prototypes share the same navigation and stage interaction contract so users can compare information architecture; buttons are wired to local state only.
2. **Content honesty** — all project counts and statuses are marked as sample/demo data; no fabricated testimonials, customer logos, or live system health metrics are shown.
3. **Responsive behavior** — layouts include a narrow-screen breakpoint; a real 1440px and 375px screenshot pass remains pending.
4. **Visual distinction** — Direction 1 is dark operational console; Direction 2 is light editorial studio; Direction 3 is a cool-toned dual-engine workspace. The differences are structural and typographic, not merely color swaps.

## Remaining before direction approval
- Open all three HTML files in a local browser at 1440×900 and 375×812.
- Run Huashu `design_lint.py check` and `compare`; run `polish.py shot` and fix the three most damaging issues in each version.
- User selects one direction or combines specific mechanisms; only then create `direction-approved.md` and begin production UI implementation.


## Direction 3 selected · 2026-11-23

The user selected **“方向三：双引擎智能工作台”**. The approved design contract is recorded in `docs/direction-approved.md`.

### Selected-direction review (round 1 · source review, not screenshot review)

1. **Navigation hierarchy** — retain Home / Workflow / AI Agent as the three top-level destinations; avoid exposing shared resources as duplicate destinations. In production, shared assets/tasks should resolve within the active project context.
2. **Truthful state and action semantics** — keep all prototype counts and statuses visibly marked as illustrative. The simulated plan action must remain explicitly simulated and must not be confused with a real task execution.
3. **Responsive and accessibility follow-up** — the prototype has responsive breakpoints and visible keyboard focus styles, but minimum touch target sizes, mobile stage navigation, contrast, and actual keyboard flow still require browser verification.

### Round 2 / final verification status

Not completed in this environment. No local browser/Playwright runtime is available through the GitHub-only workflow, so no screenshots were captured or visually inspected, no browser console result is claimed, and no `design_lint.py` result is claimed. Before production implementation is considered visually accepted, run Huashu's screenshot/polish and lint scripts at desktop and mobile viewports, then record the actual findings here.

### Next implementation baseline

Use Direction 3 as the production UI baseline. Reorganize the existing React routes and shell around Home / Workflow / AI Agent; preserve the existing domain services, preload APIs, IPC, SQLite, and workflow kernel. Implement in small reviewed increments and do not replace production UI with the standalone HTML prototype.


## Production implementation · increment 1 · 2026-11-23

- Replaced the root redirect with a real Home launchpad backed by the existing project list and overview IPC APIs.
- Added a project-scoped five-stage Workflow overview. It reuses the canonical `productionStages` / `STAGE_PAGE_ROUTES` helpers rather than introducing parallel status logic.
- Reorganized the sidebar into Home / Workflow / AI Agent; the five production pages are now grouped beneath Workflow while legacy project, task, report, settings, and help routes remain available.
- The Home page makes no automatic task calls and labels its metrics as local project data. The Workflow page explicitly states that stage status is derived from summary fields and is not a claim that a task is currently running.
- This is a source-level implementation pass, not a visual QA pass. No local typecheck/build/tests, Electron run, Playwright screenshots, browser-console review, Huashu lint, or polish script execution is claimed. These remain required before acceptance.
- Next: refine the visual system against Direction 3, then redesign the five stage pages as a coherent guided flow, followed by the dedicated Agent workspace and shared project context.


### Source-level design review after implementation (not visual QA)

- Removed generic all-caps section labels and decorative stage numbering from the new Home / Workflow pages; the Chinese product language now carries the hierarchy.
- Removed repeated trailing arrow decoration from primary actions. Kept icons only where they identify a workspace or a real operation.
- Added an explicit missing-project recovery state to the Workflow route.
- The current implementation still uses the repository's existing system font stack and dark shell tokens; no external font/CDN dependency was introduced. A full Direction 3 token and typography pass remains open.
- These are source-level corrections informed by Huashu's web/content/polish guidance. They do not replace screenshot-based review; 1440px / 375px, contrast, touch targets, and keyboard behavior remain unverified.


## Direction 3 implementation polish · increment 2 · 2026-11-23

- The Agent workspace now opens with a shared project context strip: project identity, directory availability, rights-record state, and live project summary counts. It links directly to the same project's Workflow and Task Center.
- Agent action suggestions are explicitly labeled as action plans. Local scan/evidence cards state their execution scope and data boundary; the existing confirmation controls remain the only way to start these tasks.
- Added handler-level prerequisites for local Agent tools: recorded rights confirmation and a usable project directory are required. UI disabled states mirror the same guard.
- Workflow stage cards now state entry conditions, inputs, outputs, human confirmation gates, and recovery guidance. Copy explicitly warns that aggregate counters are not proof of QA approval or a currently running task.
- Global color tokens and common surfaces now use a cool-blue workspace palette instead of the prior purple-heavy palette, aligning the production UI with the selected Direction 3 prototype.
- Source-level review only. Browser screenshots, 1440px/375px checks, console review, keyboard/touch testing, Huashu `design_lint.py`, and `polish.py shot` remain unexecuted and are not marked passed.


### Shared context and responsive refinement

- Workflow now reads the existing persisted workflow maintenance summary and displays the same stage/artifact aggregates used by Agent. Task Center remains the source of detailed task operations.
- Added Task Center navigation beside the Agent workspace switcher.
- Home, Workflow, and Agent now consistently treat an empty but accessible project directory as usable; missing/unreadable paths remain warnings.
- Five-stage summary uses a 2 / 3 / 5-column responsive progression rather than forcing five narrow cards at tablet widths.


- Agent and Workflow now use the same active-task query for the current project. When the query fails, the UI shows an unavailable marker rather than implying there are zero active tasks.


## Five-stage production journey · increment 3

- Introduced a shared stage frame across Assets, Analysis, Candidates, Composition, and Export pages.
- The frame keeps the same project context visible, provides a responsive five-step navigator and previous/next handoff links, and exposes active task count when the existing task query succeeds.
- Stage-specific handoff copy is derived from project overview fields and reminds users of rights confirmation, local-first analysis, candidate evidence review, timeline validation, QA, and human approval.
- The frame does not infer granular stage completion from unrelated counts and does not start work or bypass the existing business page controls.
- Source read-back confirms all five page wrappers and stage keys. No browser screenshot, responsive visual acceptance, console, keyboard/touch, Huashu lint, or polish script results are claimed.


## Task-level render → export handoff · increment 4

- The composition workspace now carries the completed render-job ID for the selected variant into the export route.
- The export workspace validates that ID against the current project's eligible candidate list before selecting it; stale or unrelated IDs cannot select another project's output.
- Existing QA-failure and human-approval gates remain unchanged.
- This is source-level integration only; no runtime, build, or browser test was run here.

## Review → composition candidate handoff · increment 5

- The review page passes an approved candidate ID into the composition route.
- Composition checks that ID against its own project-scoped, approved and evidence-backed pool, highlights a valid match, and keeps it visible through text filtering.
- The handoff is intentionally non-destructive: it does not auto-add the candidate to the timeline. The user explicitly inspects and adds it; the existing approval guard remains authoritative.
- Invalid or stale IDs show a warning. This is source-level review only; no browser or runtime QA is claimed.

## Asset → analysis handoff hardening · increment 6

- The Assets page filters the outgoing selection against the active project's current asset records and `availability_status === "available"`; a selection containing only unavailable files now produces a clear recovery message instead of navigating with an unusable handoff.
- The Analysis page consumes the session handoff once, then independently validates the IDs against its own current-project asset query. Stale selections are not replayed on later visits.
- Both pages use request sequencing plus effect cleanup to ignore late IPC responses after a newer load, project switch, or unmount.
- This is source-level hardening only. No typecheck, test suite, build, Electron, Playwright, or Huashu run is claimed.

## Direction 3 palette reconciliation · increment 7

- Source review found that later legacy glass-system CSS blocks still overrode the earlier blue design tokens with violet surfaces and purple primary actions.
- Added a final, centralized Direction 3 palette pass so shared application surfaces, controls, project cards, workflow timeline, assistant surfaces, and focus indicators use the cool-blue workspace system consistently.
- Semantic status colors remain distinct; the change does not recolor success/warning/error states as primary actions.
- No screenshot, browser-console, contrast, responsive, keyboard, Huashu lint, or polish-script result is claimed. Those checks remain pending in the local Electron/browser environment.

## Mobile workspace navigation · increment 8

- At widths up to 900px, the desktop sidebar no longer consumes a permanent 76px rail. A fixed three-item workspace navigation replaces it.
- The Workflow item remains active across all five production-stage pages, rather than appearing inactive after navigating into an individual stage.
- The bottom bar accounts for device safe areas; page content and the assistant floating action are offset so they are not obscured by navigation.
- The shared navigation keeps the same route semantics and project gating as the desktop sidebar.
- No real 375px screenshot, touch/keyboard test, Electron run, or browser console verification has been performed in this environment.

## Review/export project-load isolation · increment 9

- Added request sequencing and cleanup invalidation to the High-light Review and Delivery/Export page loaders.
- Slow responses from an earlier project or an obsolete refresh are discarded before they can replace the current candidate, asset, export-candidate, or export-history state.
- This is a data-integrity and cross-project UX safeguard, not a new backend capability.
- No typecheck, tests, build, Electron runtime, browser screenshot, or visual QA is claimed.

## Composition batch/variant isolation · increment 10

- Reset dependent composition state on project changes so the previous project's timeline, validation, versions, jobs, approvals, and candidate pool are not left on screen while the new project loads.
- Added independent stale-response guards for batch lists, approved candidate/asset pools, render jobs/approvals, variants, and variant details.
- Batch/variant changes invalidate obsolete in-flight requests. Empty selections now clear the timeline, saved snapshot, validation, versions, and selection index rather than retaining a prior variant's details.
- No typecheck, unit tests, build, Electron runtime, Playwright, screenshot, or Huashu validation has been run.


## Cross-workspace state isolation · increment 11 · 2026-11-23

- Agent now treats project identity as part of every async result: overview/task/run reads, run polling, chat responses, and local task-start responses are scoped to the project that initiated them.
- Agent project navigation clears the previous conversation and transient state. A run snapshot is accepted only when its project ID matches the active project, and polling also checks the run ID to avoid stale completion events.
- Workflow clears the prior project's visible context immediately while the next project's overview, persisted workflow artifacts/stages, and active-task count load under its existing cancellation guard.
- Task Center validates list rows and task detail against the active project, resets selection/detail when the project route changes, and ignores action results that return after navigation.
- The handoff remains ID-based and uses existing project-scoped records. No URL parameter grants approval, starts downstream work, or bypasses QA/human gates.
- Source-level review only. No typecheck, tests, build, Electron runtime, Playwright, screenshots, console checks, or Huashu lint/polish results are claimed.


## Home / workflow / shell reliability · increment 12 · 2026-11-23

- Home has a manual refresh action and separate messaging for project-list errors versus unavailable aggregate statistics; unknown statistics remain unknown instead of being silently rendered as zero.
- Empty-but-accessible directories are shown as usable on the Home launchpad.
- Workflow overview now handles thrown IPC errors and protects its loading lifecycle; task counts are filtered to the active project.
- The shared five-stage context frame uses the same project-scoped task metric.
- AppShell clears old project metadata, overview and task count while a different project loads. It no longer reloads project metadata on every in-project route navigation.
- Source read-back only. No local typecheck, tests, build, Electron/browser execution, screenshot, console, or Huashu validation is claimed.


## Production workspace experience · increment 13 · 2026-11-23

- Unified stage readiness guidance across Workflow overview, all five production stage pages, and the Agent workspace using one shared helper derived from persisted project aggregates.
- Added a five-stage output summary while explicitly avoiding fake execution percentages. QA, task status, and human approval remain detailed-record concerns.
- Workflow cards now distinguish prerequisite blockers from attention guidance and show recovery/entry notes.
- Agent's stage panel now provides direct, consistent links into each production stage and labels readiness with a shared vocabulary.
- Task Center now supports local search, visible queue counts, clearer no-match messaging, return-to-composition navigation, and completed-render navigation into the existing export candidate flow.
- Export remains protected by the pre-existing QA and human-approval checks; the new route only carries a render job identity.
- Added responsive Direction 3 styles for the new production workspace surfaces and Task Center controls.
- Source review only. No local typecheck, tests, build, Electron/browser runtime, screenshots, console, or Huashu validation is claimed.

- Follow-up recovery affordance: failed persisted workflow stages are now visible directly from Workflow overview, with error summaries and a link to the Agent maintenance center; no automatic reset/retry occurs.


## Workflow operations and cross-workspace polish · increment 14 · 2026-11-23

- Workflow now has a first-class persisted run detail surface with event history, stage dependency status, validation, artifact references, and explicit retry queueing for failed stages.
- Stage/downstream invalidation can be initiated from Workflow itself, with a required reason, server-side preview token, impact confirmation, and a guard against invalidating while a stage is running.
- Agent can create a real project-scoped workflow run through the existing IPC and pass its exact run ID into Workflow detail. This is a persisted run handoff, not automatic execution.
- Agent maintenance distinguishes failed-stage requeue from downstream invalidation.
- Task detail now exposes source identifiers and artifact location alongside the existing task event timeline, QA report, approval history, pause/resume/cancel/retry controls.
- Home, Workflow, Agent and Task Center received a shared responsive spacing/touch/focus pass. These are source-level changes only; no actual screenshot or visual acceptance is claimed.
- The workflow executor gap remains explicit: the current workflow API can persist and queue stages but does not yet dispatch all production business executors.


## Short-drama production execution · increment 15

- The production workflow now registers real local media and provider-backed executors plus a dependency-aware dispatcher. Workflow details show real persisted stage, validation, artifact and event records; they do not present queue state as completed work.
- Stage approval is tied to the exact permission-gated stage. User approval is not carried to subsequent stages, and the delivery checklist is itself an explicit local-artifact write approval.
- The story-analysis stage now reuses successful per-asset model analyses by workflow/source/config identity, avoiding duplicate model calls and duplicate candidate creation on same-identity retries.
- Source-level only. New dispatcher and analysis-idempotency tests were authored, but not run. No screenshots, browser/device QA, native Jianying import, local FFmpeg/Whisper run, typecheck, or build result is claimed.


## Native short-drama execution · increment 16

- Added a real native JianYing stage after the portable manifest stage. It creates per-variant editable draft projects from a readable local JianYing 5.9.x seed and adds source-timed ASR subtitle overlays to the cut video track.
- The adapter refuses CapCut/mixed-editor stores, unsupported versions and write_guard=refuse; it does not bypass write protection. A 15 GiB preflight limits estimated media copying before the first draft is created.
- The delivery checklist verifies native project files and links each draft back to its variant. It remains awaiting_human_review until desktop open/edit/save/reopen checks are actually completed.
- Tests were added for timeline/subtitle mapping and complete executor registration, but have not been run. No typecheck/build/runtime or native desktop QA is claimed.
