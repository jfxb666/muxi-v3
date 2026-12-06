# MUXI UI redesign · Phase 1 design spec

## Product truth and scope
MUXI is a local-first Electron desktop app for short-drama video production. Existing capabilities include project overview, local asset registration/scanning, AI scene/transcript analysis, highlight candidate review, composition, export, batch production, task center, reports, clips/renders, help/settings, and an AI assistant. The prototype must not imply unavailable live data or silently execute actions.

## Audience and scenario
A creator/editor manages one or more short-drama projects, needs to know what stage each project is in, what input/output each stage owns, where manual review is required, and how an AI assistant can help without taking away control.

## Shared content model
- Home: project focus, recent project, next action, production activity, clear entry to workflow and AI agent.
- Workflow: five connected stages — asset preparation, content understanding, highlight review, composition, delivery. Every stage shows state, inputs, outputs, checklist, handoff, and next action.
- AI agent: conversation, task plan, execution state, results, confirmation boundaries.
- Global navigation: Home / Workflow / AI Agent, with secondary tools nested under the relevant workspace.
- Shared project context: selected project, assets, task state, and generated artifacts.

## Assumptions
- Use realistic but explicitly labeled sample content: 《长夜归人》 and 《逆光来信》. All counts/statuses in prototypes are illustrative, not read from SQLite.
- The prototype is desktop-first and responsive down to mobile width.
- No production IPC, DB, model provider, or file system action is invoked.
- Preserve Electron, preload, IPC, SQLite and workflow-kernel architecture in later implementation.

## Design system lifted from codebase
Current code uses React 18, React Router 7, Tailwind 4 and Lucide React. Existing theme values include dark base #070716, purple primary #A35BFF, mint #27D7AA, text #F4F1FF and muted #A7A1C5; current shell uses a 228px sidebar and compact top bar. The prototypes intentionally explore alternatives rather than copy the current purple-gradient theme.

## Form
- Narrative role: orient the creator, then hand them into a clear production or agent workspace.
- Audience distance: close, task-focused desktop tool.
- Visual temperature: each direction deliberately differs.
- Capacity: information-dense but one dominant action per screen.
- Motif: the actual production handoff between five stages, and the dual-engine relationship.
- Form source: MUXI's five-stage production chain and the distinction between deterministic workflow execution and agent planning.
