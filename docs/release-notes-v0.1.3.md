# MUXI v0.1.3 — 阶段 2 设计系统与可访问外壳（Windows x64）

日期：2026-11-21  
平台：Windows x64（NSIS 安装包，未配置代码签名，签名状态 `NotSigned`，仅限内部测试）

## 本次变更

- 建立全局设计系统 Token：
  - 字体族与字号阶梯、4–32px 间距、28/34/40px 控件高度、圆角、玻璃层级、阴影、焦点环、语义色、动效时长与 z-index。
  - 提高次要文本亮度，修复小字号对比度不足风险；`color-scheme: dark` 统一原生控件暗色行为。
- 新增统一基础组件：
  - `Button`、`IconButton`、`Dialog`、`Skeleton`。
  - `Dialog` 使用 Portal、`aria-modal`、标题关联、Escape、遮罩关闭与焦点恢复。
- AppShell 可访问性与窄窗适配：
  - 新增“跳到主要内容”键盘入口，焦点落到 `#mui-main-content` 且不改变路由。
  - 折叠侧栏导航保留可访问名称。
  - 1200px 以下小幕助手改为右侧抽屉，含遮罩、Escape 关闭、`aria-expanded` 与 `aria-controls`。
- 页面接入：
  - 首次启动向导、视频预览、项目总览加载态接入统一组件；项目读取改为骨架屏。
  - 六页在 1440×900 与 1120×720 下均无横向溢出，截图已更新。
- 本版本未修改数据库 schema、IPC 业务协议、Provider 逻辑或既有 E2E 业务选择器；未引入 Mock。

## 验证结果

- `npm run typecheck`：通过，退出码 0。
- `npm test`：通过，36 个测试文件 / 188 个测试。
- `npm run build`：通过，Vite 2162 modules。
- `npm run e2e`：通过，19/19，约 5.3 分钟；覆盖窄窗无溢出、折叠导航可访问名称、跳转主内容焦点、助手抽屉与 Escape 关闭，以及既有真实 IPC/导出/目录修复链路。
- `npm run dist`：通过，生成 NSIS 安装包、`latest.yml` 与 `.blockmap`。
- `npm run release:smoke`：通过，schema v11，11 条迁移，`integrity = ok`，ASR 资源齐全，`signature = NotSigned`。
- `npm run release:install-smoke`：通过，安装/卸载退出码均为 0，schema v11，`integrity = ok`。

## 安装资产

- `MUXI-Setup-0.1.3.exe`
  - 大小：232,709,713 bytes（约 221.9 MiB）
  - SHA-256：`97DE9AF5EDDD6A5650B7332DCEB891274511DBE8D90726FDE23C74223C3E40B2`
- `latest.yml`：自动更新版本清单（version `0.1.3`）
- `MUXI-Setup-0.1.3.exe.blockmap`：NSIS 增量下载块索引

## 升级方式

1. 已安装 `v0.1.2` 的用户打开「设置 → 系统与存储 → 应用更新」。
2. 保存具备该私有仓库 Release 读取权限的 GitHub Token。
3. 点击「检查更新」，应显示 `v0.1.3` 与发行说明；下载完成后点击「安装并重启」。
4. 也可直接下载并覆盖安装 `MUXI-Setup-0.1.3.exe`。

## 已知限制

- 未配置代码签名证书，Windows SmartScreen 可能提示未知发布者。
- 私有仓库自动更新必须配置 Token；未配置时界面明确提示，不会伪造“已是最新”。
- 自动更新只覆盖 NSIS 安装版；`win-unpacked` 免安装版不参与自动更新。
- 尚未完成干净 Windows 10/11 机器安装/卸载验收与代码签名验证。
- 阶段 2 尚未做正式 WCAG 2.1 AA 审计，也未覆盖 125%/150%/200% 缩放与超宽屏。
