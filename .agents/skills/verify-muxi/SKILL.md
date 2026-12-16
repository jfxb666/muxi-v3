---
name: verify-muxi
description: Verify the packaged MUXI Windows Electron desktop app end to end on a clean Windows PATH (Doctor, Playwright Electron drive, UI screenshot proof, and isolated JianYing draft verification). Reach for this whenever proving UI, IPC, packaging, or short-drama workflow behavior in muxi-v3.
---

# Verify MUXI (`muxi-v3`)

Drive the real packaged `MUXI.exe` desktop app the way a user does, on a stripped Windows `PATH` with an isolated `MUXI_USER_DATA_DIR` and temporary JianYing drafts root. Read [`features/README.md`](./features/README.md) first before driving any user journey.

## Launch

Build, verify, and unpack the Windows binary from `muxi-v3` (Windows PowerShell 5.1; always clear `ELECTRON_RUN_AS_NODE` and `WORKBUDDY_AI_ELECTRON_BIN` first):

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:WORKBUDDY_AI_ELECTRON_BIN -ErrorAction SilentlyContinue
node scripts/verify.mjs
npx electron-builder --win dir --publish never --config electron-builder.ci.config.cjs
```

Ready means `out-ci/win-unpacked/MUXI.exe` launches under Playwright `_electron.launch({ executablePath, env: cleanEnv })` and displays `内置媒体引擎就绪` within 20s from an empty `MUXI_USER_DATA_DIR`.

## Doctor

Run the read-only preflight before driving the app:

```powershell
node .agents/skills/verify-muxi/scripts/doctor.mjs
```

It checks:
- `out-ci/win-unpacked/MUXI.exe` exists and is newer than `dist/main/index.js` and `dist/preload/index.js`;
- bundled `resources/ffmpeg/ffmpeg.exe`, `resources/ffmpeg/ffprobe.exe`, and `resources/ocr/win-ocr-batch.ps1` shipped inside `out-ci/win-unpacked/resources/`;
- `dist/preload/index.js` contains zero relative `require("./")` or `require("../")` calls;
- current shell does not leak `ELECTRON_RUN_AS_NODE` into Electron.

## Drive

1. **Automated Clean-PATH E2E (all 3 steps + v0.4 switches, pacing, thumbnails, audio preview, variant spawn/delete, plaintext JianYing draft):**

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:WORKBUDDY_AI_ELECTRON_BIN -ErrorAction SilentlyContinue
npx playwright test e2e/packaged-three-step.spec.ts
```

2. **Visual Proof Capture (7 screens at 1320×880, Light + OLED Dark):**

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:WORKBUDDY_AI_ELECTRON_BIN -ErrorAction SilentlyContinue
node .agents/skills/verify-muxi/scripts/capture-ui-proof.mjs --out tmp-verify-proof
```

Use stable ARIA handles (`getByRole("switch", ...)`, `getByRole("tab", ...)`, `getByRole("button", ...)`, `img[alt="..."]`), never pixel coordinates.

## Evidence

- Every proof run saves 7 labeled `1320×880` PNGs (`01-step1-empty-light.png` … `07-step1-ready-dark.png`) plus `proof-summary.json` into `--out <dir>`.
- E2E proof asserts real files written on disk inside a disposable `draftsRoot`: `draft_content.json` starts with `{` (plaintext), `Timelines/project.json` and `timeline_layout.json` exist.
- Never point verification at the user's real `D:\草稿\JianyingPro Drafts` or real `APPDATA\MUXI`.

## Cleanup

- Both Playwright E2E and `capture-ui-proof.mjs` close only the Electron instance they spawned (`await app.close()`), never `taskkill /IM MUXI.exe` globally.
- Scratch `MUXI_USER_DATA_DIR` and temp `draftsRoot` folders are deleted in `finally {}`, while proof artifacts inside `--out <dir>` are preserved.

## Helpers

- `node .agents/skills/verify-muxi/scripts/doctor.mjs` — read-only preflight check (exit `0` = healthy).
- `node .agents/skills/verify-muxi/scripts/capture-ui-proof.mjs --out <dir>` — drives `MUXI.exe` in an isolated temp data dir and saves 7 visual proof PNGs + `proof-summary.json`.
