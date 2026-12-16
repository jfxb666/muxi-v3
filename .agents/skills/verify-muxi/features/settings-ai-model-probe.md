# Settings: AI Model List & Vision Capability Probe

The Settings modal sheet lets a user configure an optional OpenAI-compatible AI endpoint, fetch available models ranked by video/vision support, and probe real endpoint vision compatibility.

## Sub-features

- `settings-sheet-open` opens and closes cleanly in both Light and OLED Dark themes without vertical overflow at `1320×880`.
- `settings-fetch-models` calls `GET /models` via `AiGateway`, filters non-chat models, and ranks `video_native` first.
- `settings-vision-probe` runs a 16×16 PNG test request to verify whether the endpoint truly accepts image frames.

## How to get to it (user POV)

- Click `设置` in the top-right toolbar.
- Or click any locked AI analysis mode pill / `配 Key 解锁视觉直看 / AI 深度思考` on Step 1.

## Driving it with Playwright Electron

Preconditions:

- App open on Step 1 at `1320×880`.

- **Open Settings.** Click `page.getByRole("button", { name: /^设置$/ })`. Confirm the modal sheet renders vendor presets, API URL, model picker, and `获取模型列表` / `测试连接` / `保存设置` controls cleanly without clipping.
- **Close Settings.** Click `page.getByRole("button", { name: "关闭" })`. Sheet dismisses cleanly.
- **Contract proof for `/models` and vision probe.** Run `npx vitest run tests/ai-gateway-and-planners.test.ts` to verify `AiGateway` 429 retry, 401 translation, model ranking, and 16×16 PNG probe behavior without leaking real API keys.

## Gotchas

- Never enter or persist real user API keys inside automated E2E runs; keep network contract verification on `AiGateway` Vitest seams.
