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

## Next implementation increments
A. Add a durable artifact store: stage writes to a temporary file, closes and atomically promotes it, computes SHA-256 and source fingerprint, then records the artifact reference. Reuse only when source fingerprint, stage config, tool/model version and output hash match. A changed source invalidates downstream artifacts.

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
