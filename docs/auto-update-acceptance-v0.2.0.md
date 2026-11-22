# MUXI 自动更新真实验收协议（v0.2.0 · B-11）

> 状态：**未验证**。截至本文档提交时，本轮未获得隔离测试环境与已发布的 v0.2.0 测试 Release，因此全部步骤尚未真实执行。不得在未完成本协议前对外声称"自动更新已验证"。
> 适用：另一位开发者可在具备条件时按本协议独立执行并留证。
> 关联实现：`src/main/services/update-service.ts`（electron-updater + 私有 GitHub Provider）、`src/main/services/update-core.ts`（feed/下载/安装状态机）、`src/main/services/secret-store.ts`（Token 加密存储）、设置页「更新」面板。

## 1. 前置条件（全部满足才开始）

- [ ] 一台与开发机隔离的 Windows 10/11 x64 实机或虚拟机（"验收机"），未登录 GitHub，不保留任何仓库凭据。
- [ ] 旧版本安装包：`MUXI-Setup-0.1.7.exe`（从既有 Release 资产下载；本仓库 `downloads/MUXI-Setup-0.1.4.exe` 仅为历史留存，不用于本协议）。
- [ ] 新版本测试 Release：GitHub 仓库 `jfxb666/muxi-v3` 上已发布 `v0.2.0`（或专用测试 tag），资产包含 `MUXI-Setup-0.2.0.exe`、`MUXI-Setup-0.2.0.exe.blockmap`、`latest.yml`，且 `latest.yml` 中 version 字段为 `0.2.0`。
- [ ] 一个具有该仓库 Release 读权限的 GitHub Token（fine-grained PAT，只读 Contents）。**验收机侧只需要读权限；写权限 Token 仅发布机使用，绝不带入验收机。**
- [ ] 验收机可访问 github.com 与 objects.githubusercontent.com（更新资产下载域名）。

## 2. Token 安全规则（每一步都要遵守）

- Token 只通过应用设置页「更新 → Token」输入框注入；应用会用本机加密存储保存（`secret-store.ts`），不落明文。
- Token 不得写入：仓库任何文件、命令行历史、截图、日志附件、聊天记录、本文档。
- 执行过程需要截图留证时，先确认输入框为空、日志窗口无 Token 片段；上传日志前用第 7 节的脱敏命令复查。
- 验收结束后，在设置页清除 Token（或在验收机上删除 `%APPDATA%/muxi` 下加密存储文件）。

## 3. 验收步骤（逐项留证）

1. **安装旧版本**：运行 `MUXI-Setup-0.1.7.exe`，安装到默认目录。启动应用，状态栏应显示 `MUXI v0.1.7 · Local-first`。截图：状态栏。
2. **准备数据**：创建一个测试项目并导入 1 个小视频，记录项目名、素材数。用途：升级后验证数据保留。
3. **注入 Token**：设置 → 更新 → Token 输入框粘贴只读 Token，确认提示"Token 已加密保存到本机"。截图：提示条（确认无 Token 明文）。
4. **检查更新**：点击「检查更新」。预期：状态从"检查中"变为"发现新版本"，显示目标版本 `v0.2.0`（读自 `latest.yml`）。截图：更新面板。
5. **下载更新**：点击「下载」。预期：进度条真实推进，完成后出现"安装更新"入口。截图：下载完成态。
6. **退出安装**：点击「安装更新」。预期：应用退出并启动 NSIS 安装程序（会先关闭应用——这是预期行为，弹窗已提前说明）。
7. **重启确认版本**：安装完成后启动应用，状态栏显示 `MUXI v0.2.0 · Local-first`；设置页版本与 `latest.yml` 一致。截图：状态栏 + 设置页版本。
8. **数据保留验证**：第 2 步创建的项目仍在，素材数一致，任务中心/批次报告历史可打开。
9. **更新历史状态**：设置页更新状态回到"已是最新"或 idle，无残留错误。

## 4. 版本与资产校验

- [ ] `latest.yml` 的 `version: 0.2.0` 与 `MUXI-Setup-0.2.0.exe` 文件名一致。
- [ ] `.blockmap` 与 exe 同名成对，时间戳一致。
- [ ] 在发布机核对安装包 SHA-256，与 Release 说明中公布值一致（发布侧计算：`certutil -hashfile out\MUXI-Setup-0.2.0.exe SHA256`）。
- [ ] 安装包签名状态预期 `NotSigned`（无代码签名证书），仅限内部测试，不对外分发。

## 5. 失败与回滚记录（任一失败都要填写）

| 场景 | 现象记录要点 | 处理 |
|---|---|---|
| 检查更新失败 | 设置页错误文案 + `%APPDATA%/muxi/logs` 中 `[updater]` 行（脱敏后） | 记录后先排除网络/Token 权限，再排查 |
| 下载中断/失败 | 进度卡住的百分比、错误码 | 记录；重试一次后仍失败则登记 issue |
| 安装器未自动启动 | 应用是否退出、安装器进程是否出现 | 手动运行下载缓存中的安装包并记录路径 |
| 升级后数据丢失 | 项目/素材/任务缺失情况 | **立即停止**，保留 `%APPDATA%/muxi` 完整快照，不得继续测试 |
| 需要回滚 | - | 卸载 0.2.0 → 重装 `MUXI-Setup-0.1.7.exe` → 确认数据与版本；回滚本身也是一种真实结果，如实记录 |

## 6. 日志脱敏

提供日志前执行（PowerShell）：

```powershell
Select-String -Path "$env:APPDATA\muxi\logs\*.log" -Pattern "ghp_|github_pat_|token" -SimpleMatch:$false
# 上方命令输出应只有命中行号且内容为"未配置 GitHub Token"类业务文案；任何疑似凭据字符串出现即停止分享并更换 Token。
Get-Content "$env:APPDATA\muxi\logs\main.log" | ForEach-Object { $_ -replace "ghp_[A-Za-z0-9]+", "[REDACTED]" -replace "github_pat_[A-Za-z0-9_]+", "[REDACTED]" } | Out-File "$env:TEMP\muxi-log-redacted.txt"
```

应用侧已有双重保障（`sanitizeLogMessage` + 加密存储），本步骤是对外分享前的最后一道人工校验。

## 7. 结果模板

```text
验收日期：
验收机：Windows 版本 / 物理机或 VM
旧版本：0.1.7（安装包 SHA-256：）
新版本：0.2.0（Release URL：）
Token 注入方式：设置页（加密存储）
检查更新：通过 / 失败（现象：）
下载更新：通过 / 失败（现象：）
退出安装：通过 / 失败（现象：）
重启后版本：vX.Y.Z
数据保留：项目 [ ] 素材 [ ] 任务历史 [ ]
日志脱敏复查：已执行 / 未执行
结论：验证通过 / 验证失败（原因：）/ 部分验证（剩余步骤：）
执行人：
```

## 8. 安全要求汇总

- [ ] 任何真实 Token 不入库、不进日志、不进截图、不进聊天记录。
- [ ] 验收机不保存写权限 Token；发布机 Token 通过环境变量（`GH_TOKEN`）注入，不写入文件。
- [ ] 不覆盖旧版本 Release 资产；v0.2.0 使用全新 tag 与 Release。
- [ ] 升级失败涉及数据损坏时保留现场（`%APPDATA%/muxi` 快照），先报告再处理。

---

## 9. 审计记录（2026-11-22，C-09 条件核对 · 未验证）

- **本轮未执行真实更新验收。** 原因：执行环境为开发机（非隔离 Windows 验收机），未提供可回滚快照的隔离环境；本轮亦无 v0.2.1 发布授权，按任务书不得尝试验证或宣称 v0.2.1 自动更新。
- 前提条件逐项核对：
  - [x] 旧版安装包存在：`out/MUXI-Setup-0.1.7.exe`（232,730,771 bytes，本机留存）与既有 GitHub Release 资产。
  - [x] 目标 Release 资产存在：v0.2.0 已发布（exe + blockmap + latest.yml，SHA-256 见 Release 说明）。
  - [ ] 隔离 Windows 验收机：**缺失**（未提供）。
  - [ ] 只读 GitHub Token 以安全方式注入验收机：**缺失**（未提供，且不得在开发机执行）。
- 结论：状态保持 **未验证**。待用户提供隔离环境与只读 Token 后，可按 §3 逐项执行（仅能验证 v0.1.7→v0.2.0 历史链路）；v0.2.1 的更新验收须等正式发布后另行安排。
- 本卡零代码变更、零发布操作。
