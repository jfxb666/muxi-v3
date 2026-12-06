# MUXI Workflow Kernel v0.6.4 — Maintenance Center

## Included

### Shared artifact lifecycle mutex
A process-wide async mutex now serializes:
- content-addressed artifact promotion and database reference creation;
- cross-run cache reuse that creates a new artifact reference;
- orphan artifact garbage collection.

This closes the race where GC could unlink an object between cache verification and creation of a new run's reference. Temporary file copying/writing may happen outside the mutex; promotion and reference publication happen inside it.

### Retention and garbage collection
- GC defaults to dry-run. The preview call `previewWorkflowArtifactGc` scans the store and mints a short-lived preview token; nothing is removed by it.
- Only valid SHA-256 object files are considered: a two-hex-digit prefix directory holding `<64 hex>.artifact` whose name matches the prefix.
- Files younger than 24 hours are retained even if currently unreferenced.
- The executable call `executeWorkflowArtifactGc({ token })` is bound to the server-side preview: the token is single-use, expires after 120 seconds, and carries the candidate digest (sorted `<sha256>:<size>` lines), orphaned count and total bytes computed by the main process.
- On execution the store is re-scanned before anything is unlinked. If the candidate set changed, the call returns `status: "stale-preview"` with a fresh preview and removes no file. If the token is unknown, already used or past its expiry, it returns `status: "expired-preview"` and removes no file.
- Renderer-supplied counts and byte totals are never trusted: the renderer only forwards the token, and the destructive result reports `reclaimedBytes` measured from the files actually unlinked.
- GC rechecks the database reference for every candidate immediately before unlinking.
- The GC scope is the entire local artifact store across projects, not just the currently selected project.

### Agent maintenance center
The Agent page now displays:
- artifact count, referenced storage, and reused artifact count/ratio;
- workflow run selector;
- each stage's status, attempt count, elapsed time, dependencies and error;
- validation status and individual check messages;
- artifact URI, SHA-256, source fingerprint, config fingerprint, producer version and size;
- downstream dependency closure before stage invalidation;
- global GC preview with the preview token's expiry, and explicit confirmation.

Elapsed time for a running stage is rendered from a local one-second tick that starts only while some stage is running, never by polling SQLite or reloading the project. The timer is cleared on unmount and when the selected project changes, and finished stages keep a fixed duration.

The stage action intentionally says "reset and queue": invalidation resets the selected stage and its transitive dependants to pending. It does not falsely claim that an executor has already run them. An execution runner must subsequently claim and execute queued stages.

### Transactional invalidation and stage claim
`invalidateWorkflowStageAndDependents` performs every read (run, stages), the running-stage guard, the dependency closure, the artifact-reference deletions, the stage resets, the run update and the audit event inside one `BEGIN IMMEDIATE` transaction. An abort rolls the whole unit back, including the audit event. A run whose status is `running`, or any affected stage still `running`, is refused before the transaction starts. `attempt` is deliberately preserved so retry history survives a reset.

`claimNextWorkflowStage` claims inside the same kind of immediate transaction, so two dispatchers racing for one run can no longer both observe the same ready stage: the conditional update makes the second claim fail instead of double-starting a stage.

## Important limits / follow-up

- Reused artifact count is derived from persisted artifact metadata containing `reusedFromRunId`; it counts reused artifact references. The UI labels it "已复用产物" / "已复用产物占比" and does not present it as a cache hit rate.
- The mutex is process-local, appropriate for the single Electron main process. Multi-process artifact writers would require an OS/database-level lock.
- 24 hours is a fixed initial grace period, not yet a user-configurable retention policy.
- The preview token registry is in-memory and per main process; a restart invalidates outstanding tokens, which then report `expired-preview`.
- Add a workflow execution runner and visible resume action so queued invalidated stages can be started from the UI.
- Add cache usage trends and per-stage cache-hit telemetry when real workflow executors are integrated.

## Verification

New tests:
- `tests/workflow-artifact-store.integration.test.ts` — real filesystem plus temporary SQLite: object layout and reference row, one physical object for identical content across runs, in-place reference overwrite, cross-run reuse recording `reusedFromRunId`, corrupted object rejected on reuse, reference verification of uri/size/existence, six concurrent writers producing one object, temp-file cleanup and lock release after a failed import.
- `tests/workflow-maintenance.test.ts` — dependency closure, invalidation of one stage and of the full closure, unknown stage rejection, invalid reason rejection, refusal while the run or a stage is running, full rollback proven by a failing audit trigger, reused-count summary without the retired `cacheReuseCount`, and GC: preview removes nothing, token deletes and reports reclaimed bytes, token replay is `expired-preview`, changed candidate set is `stale-preview`, 24-hour retention, referenced objects protected, a reference created after the preview forces `stale-preview`, and GC racing a concurrent artifact write leaves the object in place.
- `tests/workflow-service.test.ts` — first claim, two dispatchers not double-claiming, dependency not satisfied, unknown and terminal run, high-risk approval gate, completion requiring a persisted artifact, completion event sequence, validation gate.
- `tests/workflow-duration.test.ts` — duration formatting for missing, invalid, finished, running and inverted timestamps.
- `tests/workflow-artifact-lock.test.ts` — mutex ordering and release after failure.

Last full run on Windows (Node v24.21.0, npm 11.19.0, HEAD a09d2258): `tsc -b --noEmit` exit 0, `vitest run` 55 files / 332 tests passed, `npm run build` exit 0. The project defines no lint script. See `docs/LOCAL_AGENT_V0.6.4_ACCEPTANCE_REPORT.md` for the detailed evidence and the items that remain unverified.
