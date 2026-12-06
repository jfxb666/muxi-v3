# MUXI Workflow Kernel v0.6.3 — Dependency Invalidation & Artifact Maintenance

## Scope

This increment adds maintenance primitives to the domain-neutral workflow kernel. It does not add short-drama-specific rules or media executors.

## Dependency-aware invalidation

`invalidateWorkflowStageAndDependents({ runId, stageId, reason })`:
- Resolves the transitive dependency closure from persisted stage definitions.
- Refuses to invalidate while any affected stage is running; the executor must be stopped first.
- Resets affected stages to pending and clears prior validation/error timestamps.
- Detaches affected stage artifact rows in one SQLite transaction.
- Preserves content-addressed object files until garbage collection proves they have no remaining database references.
- Writes an append-only workflow event with the reason and invalidated stage IDs.
- Retains attempt counters for auditability.

Changing OCR configuration can invalidate OCR and its descendants without invalidating an independent audio branch. Changing the inventory/source stage invalidates all dependent branches.

## Artifact garbage collection

`collectUnreferencedWorkflowArtifacts({ dryRun })`:
- Defaults to dry-run when omitted.
- Scans only regular files matching the SHA-256 content-addressed object layout.
- Ignores malformed names, unexpected directories, and symlinks.
- Checks database references globally because objects are deduplicated across runs.
- Rechecks references immediately before unlinking in execution mode.
- Returns scanned/orphaned/removed counts and estimated bytes.

The IPC surface exposes a preview and a separate destructive action. The preload API requires `{ confirm: true }` for deletion. The renderer UI should present the preview and ask for explicit confirmation before calling it. Do not schedule destructive GC automatically until local concurrency and retention tests have passed.

## IPC

- `muxi:workflows:invalidateStage`
- `muxi:workflows:artifactGcPreview`
- `muxi:workflows:artifactGcRun` (requires explicit confirmation)

## Remaining work

- Add a retention/grace policy and serialize GC against artifact imports to eliminate the remaining cross-operation race window.
- Surface invalidation and GC preview in the Agent/workflow UI.
- Add SQLite integration tests for shared-object references, invalidation rollback, and concurrent imports.
- Wire source/config fingerprint comparison into concrete workflow executors.
- Implement short-drama executors independently: inventory, OCR, audio index, story/hook analysis, duration solver, audio snapping, validators, Jianying draft build and human review.

## Verification

The dependency-closure unit test is added in `tests/workflow-maintenance.test.ts`. Tests, typecheck, build and Electron runtime have not been executed in this environment. Run the Windows acceptance commands in `docs/LOCAL_AGENT_HANDOFF_v0.6.md`.
