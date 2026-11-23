# Short-drama workflow execution architecture

## Runtime model

The main process registers the short-drama executor set during startup. Workflow creation, failed-stage retry, and downstream invalidation invoke the dependency-aware dispatcher.

- A dispatcher is serialized per workflow run in the current main process. A stage is claimed through the workflow service's immediate SQLite transaction and conditional status update.
- The dispatcher selects only stages whose declared dependencies are completed or skipped. Independent branches remain eligible when a different branch is blocked.
- Read-only stages may run without approval. Every stage with a non-read-only risk must declare explicit approval and must receive consent for that exact stage ID. Approval is not carried forward.
- The executor is resolved before a stage is claimed. If a handler is not registered or its permission/risk declaration does not match, the stage remains pending, the run is paused, and a stage.executor_missing event is recorded. The attempt counter is not incremented and the condition is not misreported as a business execution failure.
- A runtime stage failure does not prevent independent dependency-ready branches from continuing. Failed stages and stages whose prerequisites failed remain paused for a deliberate retry/invalidation decision.
- Stage failure, retry queueing, executor-missing wait, dependency pause, and interrupted-run recovery persist state changes and audit events transactionally. The configured attempt budget is enforced again at claim time, including after process restarts.
- If no dependency-ready stage remains because a predecessor failed or is blocked, the run is paused with a run.awaiting_dependencies event.
- On startup, interrupted runs are recovered first. Queued and paused runs are then offered to the dispatcher. A recovered non-idempotent stage remains blocked for manual invalidation/review.

## Registered short-drama stages

| Stage ID | Actual operation | Persisted outputs | Risk / approval |
|---|---|---|---|
| inventory | Reads the current project's available local video assets, metadata and source identity | offsets | Read-only |
| ocr | Runs local scene detection and Whisper ASR; emits subtitle/dialogue timing. This stage does not claim visual OCR. | subtitle_timeline, subtitles_absolute | Media write / explicit approval |
| audio-index | Runs FFmpeg silencedetect using configured thresholds (defaults: -35 dB, 0.25 s) | audio_index_manifest, pauses | Media processing / explicit approval |
| story-understanding | Calls the configured story_analysis provider per available asset and records evidence-linked candidates | story_map, hook_pool | External model call / explicit approval |
| duration-solver | Uses approved, evidence-eligible candidates to generate deterministic variants and a timeline TSV | edit_plan | Local write / explicit approval |
| audio-snap | Moves a proposed cut to the nearest silence onset within 1.2 seconds and within the original candidate bounds; does not overwrite the original variant | snapped_plan | Media processing / explicit approval |
| validate-iterate | Rechecks candidate approval/evidence, asset availability, time bounds, source-plan consistency, duration, duplicate candidates and overlaps | validation_report | Local write / explicit approval |
| draft-build | Builds a versioned MUXI portable multi-timeline manifest from the passing plan and rechecks persisted variant contents | draft_manifest | Draft/artifact write / explicit approval |
| jianying-export | Requires a readable JianYing 5.9.x seed in the JianYing draft store; uses capcut-cli 0.36.0 with --template auto --jianying to create one native editable project per variant, including source-timed video cuts and ASR subtitle text tracks. It preflights the store, verifies generated app source/version, runs lint/version, and never uses --force-write. It refuses empty, mixed-editor, unsupported or write-guard-refused stores. | jianying_projects | Local draft write / explicit approval |
| human-review | Verifies every native project path and structural lint result, then writes a five-point manual acceptance checklist and leaves it in awaiting_human_review | delivery_report | Local artifact write / explicit approval |

## Batch isolation

When duration-solver has no configured batchId, it creates or reuses a batch named with the workflow run ID and source fingerprint. Defaults are 3 target variants, 1–3 minimum/maximum variants, 30–60 seconds, automatic strategy, and a 0.82 dedupe threshold. A stage config can override these defaults or pin an existing project batch.

The batch identity is stable across retries for the same workflow run and source fingerprint. A changed source fingerprint yields a separate batch identity. Variant generation uses an additional transactional onlyIfEmpty guard so this workflow cannot delete or replace a batch's existing variants. If a plan already exists for the same workflow batch after an interrupted attempt, the executor reuses the variants instead of regenerating them.

## Analysis idempotency and provider-cost control

Each workflow story-analysis record is bound to the workflow run ID, one asset individual source fingerprint, an analysis configuration hash, provider ID, base URL, model, and prompt version. A retry with the same identity reuses the completed analysis record and its candidate rows. A changed asset, endpoint, model, target count, stage configuration, or prompt version produces a new analysis identity. Candidate insertion and the completed analysis status are committed in the same SQLite transaction, so an interrupted model call cannot leave a half-completed candidate set that appears reusable.

The project-wide source fingerprint is still used for stage dependency integrity and downstream artifacts. Per-asset fingerprints are used only for reusing unchanged asset analyses when a different episode in the same project changes.

## Artifact and source integrity

- The project must still exist, have a current rights-confirmation record, and contain available local video sources.
- Source fingerprints are checked at each downstream stage. If source files, project-relative identities, or source fingerprints change between stages, downstream processing stops and asks for dependency invalidation/reprocessing.
- Every produced artifact is written through the workflow Artifact Store with source fingerprint, stage config hash, producer version, SHA-256, size, and a content-addressed URI.
- The service verifies required output keys, persisted metadata and file hashes before a stage can be marked completed.
- The timeline packaging stage rechecks the current candidate review/evidence status, project asset identity, and persisted variant segments after the validation stage. It rejects a stale or manually changed variant instead of packaging a plan that no longer matches the database.

## Output boundary and remaining work

The automatic outputs are a **MUXI standardised multi-timeline manifest**, version-gated native JianYing draft projects when a compatible local seed is available, and a manual acceptance checklist. Each native project is a separate editable timeline containing selected source video segments and clipped, source-timed ASR subtitle overlays. The adapter uses an existing JianYing 5.9.x project as its schema seed so it does not relabel the bundled CapCut template as JianYing.

The native adapter is deliberately conservative: it requires a non-empty JianYing draft store whose projects are all readable JianYing 5.9.x projects, refuses encrypted/unreadable, mixed-editor or unsupported projects, obeys capcut-cli write protection, and never uses --force-write. capcut-cli is an independent community tool, not a ByteDance product; its 5.9.x compatibility evidence is reported rather than fixture-tested, so the local desktop open/edit/save/reopen check remains mandatory. If no compatible seed exists, the native stage fails safely and the MUXI manifest remains available. capcut-cli may copy source media into each new project; MUXI estimates per-variant copies and enforces a default 15 GiB total ceiling before creating any project. The adapter does not render a finished video or claim desktop open/save acceptance.

Other operational prerequisites:
- Local Whisper CLI/model must be installed for audio-bearing assets in the ASR stage.
- FFmpeg must be available for silence detection. FFprobe must also be available for native draft compilation; the adapter adds MUXI’s configured FFprobe directory to the child-process PATH when it is an absolute path.
- A story_analysis provider role must be configured for the external story-understanding stage; model usage may incur provider charges.
- Generated candidates still require human review before the batch solver can use them.
- The delivery checklist remains awaiting_human_review; automatic pipeline completion is not human acceptance or export approval.

## Source-level tests and verification

tests/workflow-dispatcher.test.ts covers sequential dependency dispatch, explicit per-stage approval, missing-executor waiting without incrementing attempts, and independent branches continuing around failed dependencies. tests/short-drama-executors.test.ts verifies every declared business stage has a matching permission/risk-checked executor. tests/jianying-adapter.test.ts covers native timeline construction, source-time subtitle clipping, unsafe inputs and the pinned adapter version. The batch-service transactional empty-batch guard is also in the production service.

These tests have been authored but have **not** been executed in this GitHub-only editing session. Typecheck, unit tests, build, Electron execution, actual media fixtures, Whisper/FFmpeg runtime tests, and native editor import verification remain pending. The 5.9.x seed requirement means a fresh/empty JianYing store will not generate native drafts until the user creates a compatible blank JianYing project.
