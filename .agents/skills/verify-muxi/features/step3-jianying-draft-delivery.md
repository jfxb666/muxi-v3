# Step 3: JianYing Draft Delivery & Process Control

Step 3 lets a user check/close/launch JianYing Pro, write a plaintext multi-timeline 9:16 draft referencing original episodes in place, and inspect the 10-point track self-check.

## Sub-features

- `step3-process-bar` reports whether JianYing Pro is running and offers Refresh / Close / Launch controls.
- `step3-plaintext-draft` writes `draft_content.json`, `Timelines/project.json`, `Timelines/<UUID>/draft_content.json`, and `timeline_layout.json` in plaintext JSON.
- `step3-encrypted-backup` backs up pre-existing JianYing 11.x encrypted drafts to `_bak_*` before rebuilding plaintext.

## How to get to it (user POV)

- Click `下一步：导入剪映草稿` or `确认这 N 条方案，去一键导入剪映` on Step 2.

## Driving it with Playwright Electron

Preconditions:

- Step 2 plan ready; disposable temporary `draftsRoot` directory created.

- **Set isolated drafts root.** Fill `page.locator("input.font-mono").first()` with the temporary `draftsRoot`.
- **Write draft.** Click `page.getByRole("button", { name: /立即写入剪映草稿/ })`. Wait for `草稿生成成功！4 条时间线`.
- **Verify disk artifacts.** Read `draftsRoot/<draftName>/draft_content.json` and assert it starts with `{`; confirm `Timelines/project.json` and `timeline_layout.json` exist.

## Gotchas

- Never click `一键关闭剪映` during automated tests if the user has JianYing open on the host machine.
- Always override `draftsRoot` to an isolated `os.tmpdir()` path before clicking export.
