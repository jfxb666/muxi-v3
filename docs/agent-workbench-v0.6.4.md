# MUXI Workflow Kernel v0.6.4 — Maintenance Center

## Included

### Shared artifact lifecycle mutex
A process-wide async mutex now serializes:
- content-addressed artifact promotion and database reference creation;
- cross-run cache reuse that creates a new artifact reference;
- orphan artifact garbage collection.

This closes the race where GC could unlink an object between cache verification and creation of a new run's reference. Temporary file copying/writing may happen outside the mutex; promotion and reference publication happen inside it.

### Retention and garbage collection
- GC defaults to dry-run.
- Only valid SHA-256 object files are considered.
- Files younger than 24 hours are retained even if currently unreferenced.
- GC rechecks the database reference before unlinking.
- The UI shows estimated object count and bytes, then requires a separate destructive confirmation.
- The GC scope is the entire local artifact store across projects, not just the currently selected project.

### Agent maintenance center
The Agent page now displays:
- artifact count, referenced storage, and cache reuse count/ratio;
- workflow run selector;
- each stage's status, attempt count, elapsed time, dependencies and error;
- validation status and individual check messages;
- artifact URI, SHA-256, source fingerprint, config fingerprint, producer version and size;
- downstream dependency closure before stage invalidation;
- global GC preview and explicit confirmation.

The stage action intentionally says "reset and queue": invalidation resets the selected stage and its transitive dependants to pending. It does not falsely claim that an executor has already run them. An execution runner must subsequently claim and execute queued stages.

## Important limits / follow-up

- Cache reuse count is derived from persisted artifact metadata containing `reusedFromRunId`; it is a count of reused artifact references, not a time-windowed performance metric.
- The mutex is process-local, appropriate for the single Electron main process. Multi-process artifact writers would require an OS/database-level lock.
- 24 hours is a fixed initial grace period, not yet a user-configurable retention policy.
- Add SQLite/filesystem integration tests for shared references, GC/import concurrency and crash recovery.
- Add a workflow execution runner and visible resume action so queued invalidated stages can be started from the UI.
- Add cache usage trends and per-stage cache-hit telemetry when real workflow executors are integrated.

## Verification

Added `tests/workflow-artifact-lock.test.ts` for mutex ordering and release after failure. Existing dependency-closure tests remain in `tests/workflow-maintenance.test.ts`.

Typecheck, unit tests, build and Electron runtime have not been executed in this environment. Validate on Windows using the project's local handoff instructions.
