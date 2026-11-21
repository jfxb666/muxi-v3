# MUXI UI 玻璃质感升级交接记录

日期：2026-11-21

## 本轮范围

在 `feature/muxi-commercial-upgrade-2026-11-21` 分支对全局设计系统做视觉升级，未改业务逻辑、路由、数据读写或 Provider 行为。

修改文件：
- `src/renderer/src/styles/theme.css`

## 视觉调整

- 加强应用背景的多层柔和光晕与空间层次。
- 侧边栏、顶部栏、状态栏增加半透明玻璃层和背景模糊。
- 统一卡片、统计卡片、项目卡片、面板、弹窗的玻璃材质、顶部高光、细边框与阴影。
- 助手侧栏及气泡采用更轻的半透明层次。
- 统一按钮、输入框、标签、分段控件的材质与交互反馈。
- 补充窄屏间距和 reduced-transparency 降级样式；支持 prefers-reduced-motion。

## 验证状态

本次通过 GitHub 远端文件修改。没有在本地运行 TypeScript、Lint、测试、构建、Electron 实际渲染或截图回归，因此不能宣称 UI 已通过运行验证。需要本地重点检查：
1. 项目总览、素材、AI 识别、审核、组合、导出、设置等页面的卡片可读性。
2. 1200px 以下抽屉、窄窗口和高 DPI 下的布局。
3. Windows Electron Chromium 的 backdrop-filter 表现与 GPU 开销。
4. prefers-reduced-transparency / prefers-reduced-motion 下的可用性。

## 设计原则

毛玻璃应作为材质层而不是降低对比度的借口。正文、表格和表单必须保持清晰；如果某个页面的底层内容复杂，卡片背景应保持足够不透明。
