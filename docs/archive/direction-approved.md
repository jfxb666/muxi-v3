# Direction approval · MUXI UI redesign

## Approved direction

用户原话：**方向三：双引擎智能工作台**

Approval date: 2026-11-23

## Design contract

- Home is the neutral launchpad and project-resume surface.
- Workflow and AI Agent are two equal, distinct workspaces.
- Both workspaces share the selected project, assets, tasks, and generated artifacts.
- Workflow owns deterministic production stages, human review gates, handoffs, recovery, and delivery.
- AI Agent owns intent understanding, plans, tool execution visibility, confirmation boundaries, and results.
- Theme is selected by the design: cool-toned workspace; mixed light/dark surfaces are allowed when they clarify the work mode.
- Preserve local-first behavior and never imply demo values are live data.

## Approved reference

- Selected prototype: `design-demos/dir-3.html`
- Product/design spec: `docs/UI_REDESIGN_SPEC.md`
- Original three-way comparison remains in `design-demos/dir-1.html`, `dir-2.html`, and `dir-3.html`.

## Evidence and limitations

The user selected the direction in chat on 2026-11-23. No browser screenshot was available in the current GitHub-only execution environment, so no screenshot path is claimed. The selected HTML is the reviewable source artifact. Browser-based 1440px / 375px review, console inspection, and Huashu lint/polish screenshots remain required before calling the design fully polished.

## Scope boundary

This approval authorizes refinement of Direction 3 and its use as the design baseline for the production UI redesign. It does not authorize merging PR #3. Production React/Electron implementation must preserve existing IPC, preload, SQLite, and workflow-kernel contracts unless separately reviewed.
