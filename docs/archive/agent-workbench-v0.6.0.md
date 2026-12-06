# MUXI Workflow Kernel v0.6

## Architecture boundary
The generic kernel owns typed workflow definitions, stage dependencies, permission/risk labels, durable state, artifact references, validation contracts, retry policy and audit events. It does not own OCR, hook selection, duration budgets, audio silence thresholds or Jianying draft rules.

The short-drama module is a separate manifest at src/main/workflows/short-drama-batch/workflow.ts. It declares nine stages and artifact contracts. Domain executors and validators will be implemented inside that module; the kernel sees only stage IDs, dependencies, risk labels and artifact references.

## Source-derived short-drama constraints
- OCR subtitle timing locates dialogue; it must not become the final audio cut point.
- Audio-envelope/pause evidence determines sentence-end placement.
- LLM handles plot understanding and hook candidates; deterministic code handles time arithmetic, constraints, plan generation and validation.
- OCR/audio intermediates should be cached and reused only when input fingerprints and tool/model/config versions match.
- OCR must not apply Chinese-only filtering to foreign-language material.
- OCR and audio indexing are serial by default on the target machine.
- Original media stays read-only; draft generation is not rendering/export and must not automate the Jianying UI.
- Human review remains a distinct workflow stage.

Measured numeric values in the source belong in a versioned device/media profile, not generic kernel defaults. The source also contains a policy conflict between N/N unique openings and allowing an opening to be reused twice; resolve the selected quality mode before implementing the combination solver.

## Persistence model
workflow_runs stores the immutable workflow definition snapshot and run status. workflow_stages stores ordered state, attempt count, retry/idempotency policy and validator result. workflow_artifacts stores URI, media type, SHA-256, source fingerprint and safe metadata. workflow_events is append-only and sequence-numbered.

Binary outputs remain in a dedicated work directory, not SQLite. A future executor must write to a temporary file, atomically promote it, compute hashes/fingerprints and then register the artifact reference. Reuse requires matching source fingerprint, stage config and tool/model version.

## Safety contract
Read-only stages can be claimed without approval. Any non-read-only stage must declare requiresApproval and receive approved=true at claim time. A shell permission label does not expose a generic shell tool. LLM output cannot grant permissions, assert validation PASS or complete a stage. Required validators must return structured PASS. Interrupted non-idempotent stages are blocked for human inspection; only failed idempotent stages can be retried within retryLimit.

## v0.6.1 integration increment
- Legacy Agent run snapshots and append-only progress events now persist in SQLite (agent_runs, agent_run_events, migration v13). Existing renderer IPC contracts remain unchanged.
- agent-runtime keeps only active AbortControllers and scan handles in memory. getAgentRun/listAgentRuns read persisted records; progress, status, result and error are saved as execution advances.
- The linked scan ID is retained for recovery inspection. On startup, queued/running Agent runs are marked failed with an interruption event rather than falsely resumed; scan/evidence services retain ownership of their own recovery semantics.
- Added a main-process executor registry keyed by workflow ID + stage ID. It rejects unknown handlers, duplicate registrations, permission/risk mismatches and shell.execute. Dispatch claims a stage, executes its registered handler and requires the structured validator report before completion.
- No domain stage executors are registered yet. The registry is a safe extension point, not a claim that OCR/audio/Jianying processing is available.

## v0.6.2 artifact integrity and cache increment
- Migration v14 adds stage_config_hash, producer_version, size_bytes and verified_at to workflow_artifacts, plus a unique (run, stage, key) index and cache lookup index.
- Artifact files are stored as SHA-256 content-addressed objects below the Electron userData artifacts/workflows/objects directory, never in SQLite blobs and never under the original media directory. Identical bytes deduplicate across workflow runs.
- writeWorkflowArtifact writes bytes to a unique temporary file, fsyncs, hashes SHA-256, atomically promotes to a content-addressed file and only then registers its opaque muxi-artifact:// URI in SQLite. importWorkflowArtifact streams an existing generated file into the same commit path.
- Cache reuse searches prior runs for the same project and workflow ID and requires exact source fingerprint, stage-config hash, producer version and media type match; the stored file is re-hashed and its size checked before reuse. A verified hit is linked into the current run's artifact row without copying the binary. Corrupt or missing files are cache misses, never accepted as valid outputs.
- computeWorkflowSourceFingerprint and computeWorkflowStageConfigHash provide deterministic hashes. Stage config identity includes upstream artifact hashes and parameters, so changed inputs naturally miss downstream cache entries.
- Source fingerprint inputs include relative path, size and modification time, with optional per-source content SHA-256. A stat-only fingerprint is a fast metadata identity, not proof that source bytes are unchanged; workflows requiring strict byte identity must supply source content hashes. No short-drama executor currently computes these fingerprints.
- completeWorkflowStage now refuses arbitrary file paths or unregistered URIs; every returned artifact must match a durable Artifact Store row and pass SHA-256 + byte-size verification before a stage can complete.
- Application startup removes abandoned .tmp-* files. Content-addressed files and metadata remain local.
- This increment provides cache identity and safe reuse; a domain executor still must compute accurate source fingerprints, include all effective parameters/input hashes, and call findReusableWorkflowArtifact before recomputing. Existing stale artifact rows are not automatically garbage-collected yet.

## Current implementation boundary
The generic workflow contracts, SQLite workflow persistence, short-drama manifest, legacy Agent run persistence, executor registry and durable artifact integrity/cache foundation are present. OCR/audio/Jianying executors and renderer workflow UI remain unimplemented.

## Windows local verification
Run from the project root:
- $env:PYTHONIOENCODING = "utf-8"
- npm run typecheck
- npm test -- --reporter=dot
- npm run build

Use a disposable MUXI_USER_DATA_DIR to test restart recovery; never use production user data. Do not claim Windows checks passed until they are run locally.
