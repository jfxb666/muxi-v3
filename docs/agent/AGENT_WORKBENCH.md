# MUXI Agent Workbench

The global Agent Workbench is available at `/agent`. It is intentionally separate from the project-bound Agent page.

## Production assistant

- **All projects** is a read-only portfolio context. It sends at most 50 recently updated project summaries (project ID/name, root availability, rights confirmation, and aggregate counts) to the configured production primary model. It never sends local paths, media names, transcripts, thumbnails, or video bytes.
- **A specific project** uses the existing project Agent context. The production primary model is preferred for chat; legacy `story_analysis` remains a compatibility fallback. Visual-evidence analysis prefers `agent_production_vision` when configured and uses the same role for preview and execution.
- Deterministic explicit commands can start local incremental scan, local evidence preparation, or the short-drama batch workflow. A workflow launch requires an imperative request, a project with confirmed media rights, and no other queued/running/paused workflow in that project. Questions and how-to prompts do not launch jobs.
- Production runs remain persisted in the existing `agent_runs` tables and are visible in the cross-project task history. Detailed media analysis, human review, render approval and export retain their existing product gates.

## Developer engineer

1. Select a local folder in the Developer Engineer panel. The selected path is stored locally in the MUXI database and restored on next launch.
2. The model can list ordinary source files, read bounded text files, and propose complete-file patches. It cannot access `.git`, `node_modules`, build outputs, hidden configuration, common credential filenames, symlinks, or paths outside the selected folder. Credential-like assignment lines are redacted before model context; a file containing such a line cannot be patched.
3. Proposed patches are staged in memory. The UI displays before/after content and requires the user to click **Apply patch**. Application rechecks SHA-256 of every original file to prevent overwriting intervening edits, writes via temporary files, and attempts rollback if a multi-file application fails.
4. The only exposed verification commands are `npm run typecheck`, `npm test`, and `npm run build`. Each starts only after a separate user click, runs in the selected folder, has a 10-minute timeout and a 2 MB process-output cap, and receives a reduced environment without arbitrary process environment secrets. These npm scripts are still project code: review the workspace and its package scripts before approving execution.
5. Workspace selection, source reads, staged/applied patches and verification runs are recorded in the local `agent_developer_audit` table. API keys remain in the existing encrypted Provider secret store and are never returned to the renderer.

## Model roles

- Production: `agent_production_primary`, `agent_production_vision`, `agent_production_fast`.
- Developer: `agent_developer_primary`, `agent_developer_code`, `agent_developer_fast`.
- Architecture/explanation requests prefer the developer primary model; implementation/fix/test-writing requests prefer the developer code model. Both fall back to the other ready developer role.
- Provider credentials reuse the existing Electron safeStorage-backed secret store. No new plaintext API-key storage was introduced.

## Explicit non-goals and acceptance still required

- The developer Agent does not execute arbitrary shell commands, install dependencies, access remote GitHub APIs, or write files without approval.
- Fast-model bindings are available for configuration but are not yet routed to dedicated task paths.
- Portfolio mode summarizes project metadata; it does not merge media contents or create a cross-project shared story graph.
- GitHub CI validates typecheck, unit tests and build. Windows Electron runtime, packaged app, actual Jianying handoff, and hands-on permission/rollback acceptance still require a Windows machine with the user's local workspace and Jianying installation.
