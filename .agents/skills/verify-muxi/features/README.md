# MUXI Verification Map

This directory is the maintained source for verifying the user-facing behavior of **MUXI 短剧快剪** (`muxi-v3`). Read this index before driving the packaged app, then follow the matching feature recipe.

## Baseline preconditions

- `node scripts/verify.mjs` passed and `out-ci/win-unpacked/MUXI.exe` is freshly built.
- `node .agents/skills/verify-muxi/scripts/doctor.mjs` exits `0`.
- Unset `ELECTRON_RUN_AS_NODE` and `WORKBUDDY_AI_ELECTRON_BIN` in the shell.
- Launch `MUXI.exe` with a stripped Windows `PATH` (`C:\Windows\System32;C:\Windows;...`) and a fresh `MUXI_USER_DATA_DIR` inside `os.tmpdir()`.
- Never drive the user's real `APPDATA\MUXI` or real `D:\草稿\JianyingPro Drafts`.

## Driving conventions

- Prefer accessible ARIA roles/names (`getByRole("switch")`, `getByRole("tab")`, `getByRole("button")`, `img[alt=...]`) over CSS classes or coordinates.
- Verify real side effects on disk (plaintext `{` header in `draft_content.json`, `Timelines/project.json`, `timeline_layout.json`), not just toast banners.
- Clean up disposable `MUXI_USER_DATA_DIR` and `draftsRoot` in `finally {}` while preserving proof screenshots and `proof-summary.json`.

## Features

- [Step 1: Inputs, Switches & Pacing](./step1-inputs-and-switches.md) covers zero-dependency media engine readiness, opt-in template/outro switches, custom duration range, and pacing strategy selection.
- [Step 2: Review, Audio Preview & Variants](./step2-review-audio-and-variants.md) covers 9:16 open/end frame thumbnails, 4s/5s abrupt-cut audio listening, sentence nudging, spawning same-opening variants, and deleting clip rows.
- [Step 3: JianYing Draft Delivery & Process Control](./step3-jianying-draft-delivery.md) covers live JianYing status controls, isolated plaintext multi-timeline draft writing, and 10-point track verification.
- [Settings: AI Model List & Vision Capability Probe](./settings-ai-model-probe.md) covers opening the Settings sheet, fetching remote `/models`, classifying vision capability, and running connection + 16×16 PNG vision probe.
