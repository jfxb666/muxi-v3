# MUXI Agent Workbench

The global Agent Workbench is available at `/agent`. It is a first-level app destination, separate from the project-bound Agent page. Provider creation, API-key management, pricing and connection tests reuse **Settings → AI Providers**; the workbench binds role-specific models.

## Production assistant

- **Portfolio mode** is read-only. It sends up to 50 recently updated project summaries (project ID/name, root availability, rights confirmation and aggregate counts) to the configured production model. It does not send local paths, media names, transcripts, thumbnails or video bytes. A separate local search searches only human-confirmed entities, relations, events and story threads across projects in SQLite; it does not call a model or upload story content, and it excludes inferred/unconfirmed graph records. A user can explicitly add an individual result to the production chat draft; the result is sent to the configured model only after the user presses Send.
- **Project mode** uses the existing project Agent context and APIs. It requires an explicit project selection before starting a production action. The production primary model handles planning; short summaries can use the production fast model. The legacy `story_analysis` role remains a compatibility fallback.
- Visual-evidence analysis and its request preview prefer `agent_production_vision` when configured. Preview and execution resolve the same role. The separate AI recognition flow still requires a fresh cost preview and explicit consent before keyframes are sent.
- Explicit commands can start local incremental scan, local evidence preparation, or the short-drama batch workflow. Workflow launch requires an imperative request, confirmed project media rights, and no other queued/running/paused workflow in that project. Questions and how-to prompts do not launch jobs.
- Production runs are persisted in the existing `agent_runs` tables. The unified Agent activity history combines production runs, workflow runs and developer audit actions in reverse chronological order; it exposes action labels and workspace basenames, not full local paths or audit payloads. Production portfolio, per-project production and per-workspace developer chat transcripts are also persisted locally in the MUXI database, isolated by role/context, capped at the newest 200 messages per conversation, and can be cleared from the workbench. Conversation contents are local SQLite records and are not encrypted by the Provider safeStorage mechanism. Portfolio mode does not merge media contents, create a cross-project story graph, or execute writes across projects.

## Developer engineer

1. Select a local folder in the Developer Engineer panel. The canonical folder path is stored locally in the MUXI database and restored on next launch.
2. The model can list ordinary source files, read text files up to 128 KB, and propose complete-file patches (up to 12 files / 512 KB per patch). It cannot traverse outside the selected folder, follow symlinks outside it, read binary/media files, `.git`, `node_modules`, build outputs, common credential filenames, or hidden files other than `.github`. Credential-like lines are heuristically redacted before model context; files containing detected credentials cannot be patched.
3. Proposed patches are staged in memory for at most 30 minutes (maximum 20 pending patches). The UI displays before/after content. Apply requires both a UI action and a native Electron confirmation dialog. Application rechecks SHA-256 of every original file, writes through temporary files, and attempts rollback if a multi-file application fails. Patches can be explicitly discarded.
4. The model itself has no shell or arbitrary-command tool. The only verification commands exposed are `npm run typecheck`, `npm test`, and `npm run build`; each requires a separate UI action and native confirmation. The main process validates the exact script against a fixed command allowlist, disables implicit `pre`/`post` lifecycle scripts, limits execution to 10 minutes, truncates output to 120 KB per stream, reduces inherited environment variables, and supports process-tree cancellation.
5. **Important execution boundary:** the selected test/build script is still project code and runs with the current Windows user account's filesystem/network permissions. This is a workspace-scoped, command-allowlisted runner, **not an OS-level sandbox**. Only run it in a code workspace you trust; inspect the script shown in the native confirmation before approving.
6. Workspace selection, source reads, staged/applied/discarded patches and verification runs are recorded in the local `agent_developer_audit` table. Agent model usage is recorded in `agent_usage_events`. Chat transcripts are not currently persisted as a unified conversation history. API keys remain in the existing encrypted Provider secret store and are never returned to the renderer.

## Model roles

- Production: `agent_production_primary`, `agent_production_vision`, `agent_production_fast`.
- Developer: `agent_developer_primary`, `agent_developer_code`, `agent_developer_fast`.
- Lightweight summaries route to the corresponding fast model when configured. Production planning uses the primary model; developer architecture/explanation uses primary and implementation/fix/test-writing requests prefer the code model.
- Provider credentials reuse the existing Electron safeStorage-backed secret store. No new plaintext API-key storage was introduced.

## Remaining acceptance

- Portfolio context is aggregate metadata for at most 50 projects; it is not a global media/story retrieval system or cross-project production scheduler.
- Unified persisted conversation transcripts and Agent-specific token/cost reporting are not implemented; existing provider pricing remains available in Settings.
- The developer runner is not an OS-level sandbox. A stronger isolation boundary would require an OS/container sandbox that is available and tested on the target Windows installation.
- GitHub Actions validates typecheck, unit tests and build on Ubuntu and Windows. Packaged Electron runtime, actual Jianying handoff, and hands-on permission/rollback acceptance still require a Windows machine with the user's local workspace and Jianying installation.
