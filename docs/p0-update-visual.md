# 应用更新设置页截图对照（v0.1.1）

截图来自真实打包版 `out/win-unpacked/MUXI.exe`，使用临时 `MUXI_USER_DATA_DIR`，未注入 Mock。Token 输入框在截图时为空，界面不显示已保存的 Token 明文。

## 未配置 Token

![应用更新-未配置](p0-update-settings-before.png)

- 当前版本 `v0.1.1`，更新源为私有仓库 `jfxb666/muxi-v3`。
- GitHub Token 显示“未配置”。
- 状态为“尚未检查更新。”；“下载更新”“安装并重启”不可用。
- 说明文字明确 Token 只保存在本机 `safeStorage` / Windows DPAPI，不写日志、数据库明文、诊断包或 Git。

## 已配置并检查完成

![应用更新-已配置](p0-update-settings.png)

- GitHub Token 显示“已配置”，输入框仍为空，不泄露 Token。
- 点击“检查更新”后，真实访问私有 GitHub Release，返回“当前已是最新版本。”。
- 无可用更新时“下载更新”“安装并重启”保持禁用。
- 默认仅自动检查；下载与安装需要用户手动确认。

## 对照结论

- 页面使用现有深色工作台样式，与设置页其他卡片一致。
- 更新状态、按钮可用性和错误信息均来自主进程真实状态，不是前端静态文案。
- 开发模式与 E2E 不连接更新源，避免真实网络请求；由 `e2e/update-settings.spec.ts` 断言。
- 六页工作台的对照说明仍见 `docs/p0b-visual-comparison.md`，截图目录为 `docs/p0b-screenshots/`。
