# Step 1: Inputs, Switches & Pacing

Step 1 lets a user import short-drama episodes, explicitly opt in or out of template overlay and outro videos, configure clip count, duration bounds, and pacing strategy, and start planning without an API key.

## Sub-features

- `step1-engine-ready` proves bundled FFmpeg/FFprobe works on a stripped Windows PATH.
- `step1-optin-switches` proves template and outro switches start OFF and never silently inject assets.
- `step1-demo-bundle` auto-generates 4 demo episodes, hardens a gray-bordered PNG template to `outer10pxMaxAlpha = 0`, and detects 2 outros.
- `step1-pacing-control` switches between `全剧均匀`, `前段 6:4`, and `前段 7:3`.

## How to get to it (user POV)

- Launch `MUXI.exe` (opens directly on Step 1 `1. 放入素材`).
- Or click the `1. 放入素材` tab in the top segmented control from Steps 2 or 3.

## Driving it with Playwright Electron

Preconditions:

- `doctor.mjs` exited `0`.
- `MUXI.exe` launched with clean `PATH` and empty `MUXI_USER_DATA_DIR`.

- **Engine ready.** Wait for `page.getByText("内置媒体引擎就绪")` to be visible. Confirms bundled media binaries are executable without host PATH.
- **Default switches OFF.** Assert `page.getByRole("switch", { name: "启用或关闭 9:16 模板叠加" })` and `page.getByRole("switch", { name: "启用或关闭竖屏片尾轮换" })` both have `aria-checked="false"`.
- **Fill demo bundle.** Click `page.getByRole("button", { name: /一键填入演示短剧素材/ })`. Observe `已识别 4 集`, `外圈 10px 透明度 = 0（零黑边）`, and both switches flipping to `aria-checked="true"`.
- **Select front-weighted pacing.** Click `page.getByRole("tab", { name: "前段 7:3" })` and then `page.getByRole("button", { name: /一键智能排片/ })`. Transitions to Step 2 with the `黄金前段 7:3` badge visible.

## Gotchas

- Never leave `ELECTRON_RUN_AS_NODE=1` in the environment; Electron will exit without opening a window.
- Demo generation creates real synthetic H.264 MP4s via bundled FFmpeg and can take 10–25s on busy disks.
