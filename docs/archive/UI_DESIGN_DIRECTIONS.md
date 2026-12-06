# MUXI UI directions · Phase 1

Three complete interactive HTML directions are stored in `design-demos/`. Each shares the same sample project and interaction set so the comparison is about design logic, not content.

## Six candidates considered

### Best-designer logic
1. **Production control-room / operational editorial** — borrow the discipline of professional post-production consoles: strong hierarchy, persistent project context, visible pipeline state. Candidate selected as Direction 1.
2. **Editorial creative studio** — borrow the pacing and typographic hierarchy of a film-editing publication / creative studio: generous whitespace, clear chapter transitions, content-first layout. Candidate selected as Direction 2.

### Real-world product logic
3. **Linear-style workflow clarity** — borrow the mechanism of making status, ownership and next action visible in a single scan; do not borrow its monochrome brand expression.
4. **Modern NLE workspace** — borrow the separation of source, review and output spaces from editing software; do not imitate any particular editor's chrome or timeline skin.

### Style roulette / alternate logic
5. **Dual-engine workspace** — make the two product modes explicit and share project context between them. Candidate selected as Direction 3.
6. **Quiet technical atlas** — a restrained data-led layout with a single color per state; retained as an alternate if the three prototypes feel too card-driven.

## Three complete directions

### Direction 1 — 制片控制台
- Logic: operational control desk for a production pipeline.
- Borrowed mechanism: status and next action remain visible together; stage handoff is explicit.
- Expression: graphite/green, squared geometry, dense console hierarchy.
- Hero material: the five-stage production chain and live-feeling task rail, with all values marked demo.
- Structure: persistent left rail + global top navigation + operational overview + stage workspace.
- Bold move: high-contrast lime is reserved for current action/state.
- Form from content: the project is a production line with gates and deliverables.
- File: `design-demos/dir-1.html`

### Direction 2 — 创作工作室
- Logic: editorial desk for a director/editor.
- Borrowed mechanism: content-first hierarchy and chapter-like workflow navigation.
- Expression: paper-white, forest green, restrained warm accent, low-chrome surfaces.
- Hero material: project title and editorially paced production timeline.
- Structure: calm project desk + spacious workflow chapters + assistant as a deputy director.
- Bold move: typography and whitespace replace dashboard density.
- Form from content: creative judgment is central to highlight selection and composition.
- File: `design-demos/dir-2.html`

### Direction 3 — 双引擎智能工作台
- Logic: two first-class workspaces connected by one shared project context.
- Borrowed mechanism: mode switch is global, while project and artifacts persist across modes.
- Expression: cool mineral blue, bright workspace, separate navigation for engines and shared resources.
- Hero material: dual-engine relationship and five-stage workflow.
- Structure: home as router, workflow as deterministic workspace, agent as planning/execution workspace.
- Bold move: two distinct modes are represented in the navigation and page composition rather than a small assistant drawer.
- Form from content: MUXI has two complementary engines, not one generic dashboard with a chatbot.
- File: `design-demos/dir-3.html`

## Alternatives not built as full versions
- Linear-like minimal workflow: use its status clarity, but avoid reducing MUXI to a generic issue tracker.
- Quiet technical atlas: keep as a possible later refinement if the control-room version feels too heavy.

## Interaction inventory
- Switch among Home / Workflow / AI Agent from global and local navigation.
- Switch among five workflow stages and inspect stage-specific inputs, descriptions, checklists, and handoffs.
- Use quick prompts or send a custom message in the agent workspace.
- Simulate a plan run; it changes only local prototype UI and never calls the real app.
- All sample project names, counts, and statuses are explicitly labeled as illustrative.
