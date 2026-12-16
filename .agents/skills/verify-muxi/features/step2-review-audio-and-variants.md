# Step 2: Review, Audio Preview & Variants

Step 2 lets a user inspect each planned clip's 9:16 opening and ending frames, listen to the 4s opening and 5s abrupt-cut ending audio directly in-app, nudge sentence boundaries, spawn same-opening variants, or delete unwanted rows.

## Sub-features

- `step2-frame-thumbs` renders 9:16 portrait thumbnails for opening and ending cut points.
- `step2-audio-listen` extracts and plays cross-episode 16kHz WAV snippets for `听开头 4s` and `听结尾 5s`.
- `step2-spawn-variant` duplicates a strong opening with a new unique cliffhanger ending while enforcing reuse `<= 2`.
- `step2-delete-row` deletes a clip row and cleanly renumbers `1..N`.

## How to get to it (user POV)

- Complete Step 1 `一键智能排片`.
- Or open `记录 (N)` in the top toolbar and load a previous session.

## Driving it with Playwright Electron

Preconditions:

- Active 4-clip plan loaded on Step 2 (`《演示短剧_婚礼换新娘》· 4 条排片方案`).

- **Verify thumbnails.** Assert `page.locator('img[alt="第 1 条开头画面"]')` and `page.locator('img[alt="第 1 条结尾画面"]')` are visible.
- **Trigger audio preview.** Click `page.getByRole("button", { name: /听开头 4s/ }).first()`. Confirms IPC `previewClipAudio` executes cleanly with zero error banner.
- **Spawn variant.** Click `page.getByRole("button", { name: /衍生新结尾/ }).first()`. Heading updates from `4 条排片方案` to `5 条排片方案`.
- **Delete row.** Click `page.getByRole("button", { name: "删除第 5 条" })`. Heading returns to `4 条排片方案`.

## Gotchas

- Headless/CI Windows sessions may lack an active audio output device; verify the button click succeeds with no error banner rather than asserting OS speaker output.
- Spawning a 3rd clip from an already-duplicated opening is intentionally disabled by the `<= 2` business rule.
