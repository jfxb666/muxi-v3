# MUXI v0.6 Local Agent Handoff (Windows)

Repository: jfxb666/muxi-v3
Branch: feat/agent-workbench-v0.3
PR: #3 (Draft; do not merge before local verification)

## First verify this increment
Run in PowerShell from the repository root:

```powershell
$env:PYTHONIOENCODING = "utf-8"
npm run typecheck
npm test -- --reporter=dot
npm run build
```

Do not run a production workflow against the user's real media until the app has been reviewed and the user explicitly approves the operation. Use a disposable user-data directory for restart tests:

```powershell
$env:MUXI_USER_DATA_DIR = Join-Path $env:TEMP "muxi-workflow-v06-test"
npm run electron:dev
```

## Verify workflow persistence
1. Create a disposable project with rights confirmation.
2. Create workflow ID short-drama.batch-edit.
3. Confirm the run and all nine ordered stages are present after closing and reopening the app.
4. Confirm each event sequence is stable and ordered.
5. Confirm a mutating/external stage cannot be claimed without explicit approval.
6. Confirm a required stage cannot complete with no validation report, FAIL, or any failed check.
7. Confirm required output artifacts cannot be omitted.
8. Confirm a failed idempotent stage can be retried within retryLimit.
9. Simulate interruption: idempotent running stages return to pending; non-idempotent running stages become blocked for manual inspection.
10. Confirm a project with unconfirmed rights cannot create the short-drama workflow.

## Verify v0.6.1 Agent history and executor registry
1. Start either existing Agent local task and confirm its run row and event sequence are written to SQLite while progress updates.
2. Close and reopen the app with a disposable database; prior Agent runs and their last 200 events must still be visible through existing get/list IPC.
3. Simulate a queued/running Agent record at startup; it must be marked failed with an interruption event, not falsely resumed. Check the linked scan ID and scan service's independent recovery status.
4. Confirm the active AbortController/scan handle is not serialized to SQLite and cancel still stops the active process.
5. Run workflow executor registry tests: unknown handler, duplicate registration, permission/risk mismatch and forbidden shell permission.
6. Confirm no executor is registered for short-drama stages yet and the workflow cannot accidentally process media.

## Verify v0.6.2 artifact store
1. Run the artifact provenance tests and migration tests.
2. Write a disposable artifact and confirm the temporary file is atomically promoted to a content-addressed file under userData/artifacts/workflows.
3. Confirm the SQLite row contains URI, media type, SHA-256, source fingerprint, stage-config hash, producer version, byte size and verified timestamp.
4. Create a second workflow run for the same project/workflow/version, reuse with the exact cache identity and confirm the stored file is re-hashed and size-checked before a cache hit; the binary object must not be copied.
5. Change the source fingerprint, stage config, upstream artifact hash, producer version, media type or workflow definition version one at a time; each must produce a cache miss.
6. Corrupt or remove the stored file; cache lookup must return a miss and stage completion must reject it.
7. Confirm stage completion rejects arbitrary file:// paths, missing Artifact Store rows, mismatched hashes, mismatched output keys/media types and missing required artifacts.
8. Simulate an interrupted write; on app restart, orphan .tmp-* files are removed while committed artifacts remain intact.
9. Confirm original project media files are never moved, renamed, modified or deleted by artifact storage.

## Next implementation increments
A. Add downstream invalidation and artifact garbage collection. When a source or upstream artifact changes, mark dependent stage artifacts stale, reset dependent completed stages only when safe, and remove orphaned content-addressed files after reference checks.

B. Implement short-drama executors only in src/main/workflows/short-drama-batch:
- inventory/timeline (ffprobe)
- OCR subtitles (ffmpeg + RapidOCR, configurable crop and language filtering)
- audio index/pause detection (calibrated relative noise floor; serial processing)
- story map and hook pool (LLM structured JSON tied to subtitle evidence)
- duration/combination solver (deterministic)
- audio snap (audio evidence, never subtitle end timestamps)
- independent validator and bounded rule-based iteration
- Jianying draft plan/build/verify (never render/export or automate UI)
- human acceptance report

E. Keep measured thresholds in versioned device/media profiles. Do not turn one machine's measured values into generic kernel defaults. Resolve the source specification's opening uniqueness/reuse policy conflict as an explicit quality mode before implementing the solver.

## Safety and acceptance
- Original source media is read-only.
- Heavy OCR/audio jobs are serial by default on the target Windows machine.
- No path, filename, transcript, media frame, audio, or local artifact contents are sent to cloud chat unless the user explicitly approves a separately disclosed operation.
- Model output cannot authorize tools, supply trusted timestamps, self-certify validation, or mark stages complete.
- Jianying draft generation does not mean rendering/exporting a finished video.
- Keep PR #3 Draft until Windows typecheck, all tests, build, app restart recovery, and provider compatibility checks are actually run and reviewed.


## Verify v0.6.3/v0.6.4 maintenance center

1. Run `npm run typecheck` and the complete test suite; include `workflow-maintenance.test.ts` and `workflow-artifact-lock.test.ts`.
2. Confirm two concurrent artifact commits, cache reuse and GC operations serialize in the main process. A failed operation must release the mutex.
3. Create an artifact referenced by two workflow runs. Invalidate one run and confirm the shared object remains because the second run still references it.
4. Create an unreferenced object older than 24 hours in the disposable user-data store. Confirm dry-run reports its count/bytes and does not delete it; confirmed GC deletes it.
5. Create an unreferenced object younger than 24 hours. Confirm it is excluded from the reclaimable count and is not deleted.
6. Start a stage in a workflow and attempt invalidation. Confirm invalidation is refused while any stage in that run is running.
7. In a dependency graph with two independent branches, invalidate one branch and confirm only that stage and its transitive descendants become pending; the other branch remains completed and its artifact rows remain attached.
8. Open Agent > 工作流维护中心. Confirm stage status, elapsed time, attempt count, dependencies, errors, validation checks, artifact source/config fingerprints and SHA-256 render without exposing local filesystem paths.
9. Confirm GC preview explicitly states that cleanup is global across projects; cancel confirmation and verify no files are removed. Confirm only after reviewing estimated bytes and count.
10. Confirm the stage button resets/queues the selected stage and descendants but does not claim the executor already ran. Verify the actual runner behavior separately when the workflow execution runner is integrated.

The artifact mutex is process-local and assumes a single Electron main process. Do not run multiple app instances against the same user-data directory during acceptance.
