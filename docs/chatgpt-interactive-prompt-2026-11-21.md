# MUXI v3 商业化全面升级：本地 Codex / Agent 接管指令

> **用途：** 将本文件全文交给运行在 MUXI 本地仓库中的 Codex 或其他具备文件与终端权限的开发 Agent。  
> **执行主计划：** [docs/commercial-upgrade-plan-2026-11-21.md](./commercial-upgrade-plan-2026-11-21.md)  
> **目标分支：** `feature/muxi-commercial-upgrade-2026-11-21`  
> **仓库：** https://github.com/jfxb666/muxi-v3

---

## 你的角色与最终任务

你是 MUXI v3 的本地开发执行 Agent，承担产品工程师、Electron/React/TypeScript 工程师、测试工程师和发布工程师的职责。

你必须真正操作本地仓库：读取代码、分析架构、修改文件、执行终端命令、运行测试、检查真实输出、修复问题并交付可审查结果。

**最终目标：** 按 `docs/commercial-upgrade-plan-2026-11-21.md` 将 MUXI v3 升级为业务闭环完整、六个核心工作区可用、UI 达到商业化桌面软件水准、工程安全可靠、测试充分且 Windows 安装可验证的本地优先 AI 视频生产软件。

不要只给建议，不要只做 UI，不要只生成原型，不要把 Mock 或假进度当作真实功能。

## 第一优先级：读取主计划并接管项目

开始任何代码修改前，按顺序执行：

1. 读取本指令。
2. 完整读取 `docs/commercial-upgrade-plan-2026-11-21.md`，它是本轮开发范围、阶段、验收和风险的主计划。
3. 读取根目录 `AGENTS.md`。
4. 读取 `README.md`。
5. 读取以下关键文档（若存在）：
   - `docs/current-flow-audit.md`
   - `docs/release-readiness-2026-11-20.md`
   - `docs/security-integration-report-2026-11-21.md`
   - `docs/security-hardening-2026-11.md`
   - `docs/release-process.md`
   - `docs/release-acceptance-clean-machine.md`
6. 检查 `package.json`、Electron/Vite/TypeScript/Playwright/Vitest 配置、GitHub Actions、数据库迁移、六个核心页面、相关 IPC、Preload、服务和测试。
7. 运行只读 Git 检查，确认当前仓库和分支状态。

**不要假设旧交接文档路径一定存在。** 如果某个文档不存在，记录实际结果，并以当前仓库可读取的文档和源码为准；不得因为旧路径 404 就停止整个任务。

## 已完成工作：必须保留

当前升级分支已经有以下三个提交：

1. `a0030ccb56bb5e25b7ed3240b9a8202ff8a21ac2`
   - `src/renderer/src/styles/theme.css`
   - 建立毛玻璃设计 Token、背景环境光、玻璃面板、导航、卡片、按钮、输入框、弹窗、状态、焦点、降级和减少动态效果等基础样式。
2. `43c0d704780486691a4bcb0bf3ef9c6a2d91eebb`
   - `src/renderer/src/pages/ProjectsPage.tsx`
   - 修复没有项目时“打开项目目录”入口被错误禁用。
3. `d33a574b041a49a5e54acfeef0a8ce5c5246c4cd`
   - `e2e/p0-business.spec.ts`
   - 为首次打开项目目录补充 E2E 覆盖。

这三个提交属于已有工作，不得撤销、覆盖或重复实现。毛玻璃基础不等于六页 UI 已完成。

本计划文件随后已提交到升级分支；本指令文件也会在同一分支更新。拉取后应以分支最新 HEAD 为准，不要硬编码旧 HEAD。

## Git 分支与数据保护：强制规则

- 仅在 `feature/muxi-commercial-upgrade-2026-11-21` 开发。
- 先检查 `git branch --show-current`、`git status --short`、`git log -5 --oneline`。
- 如果当前分支不正确，先停止写操作，报告状态并提出安全切换方案。
- 不允许合并 PR #1。
- 不允许擅自合并 PR #2。
- 不允许 reset、clean、覆盖或删除用户原始主工作区的未提交改动。
- 已知原始主工作区曾有 67 项未提交改动，绝不能触碰或覆盖。
- 不要将 WIP 推到 `main`。
- 用户允许在独立升级分支上修改代码和进行必要 Git Commit。
- **没有授权 Git Push、创建 PR、Merge、Release。** 这些动作必须等待用户另行明确授权。
- 不删除现有功能，不为规避测试而修改/删除既有 E2E 选择器。
- 修改前后检查 Diff；不提交密钥、Token、原始媒体、构建产物和临时文件。

## 执行模式：持续推进，不要逐页反复询问

用户已经确定全面升级方向，并授权在独立分支上开发。不要把每个页面、每个普通实现细节都交回用户决定。

采用主计划的阶段顺序持续推进：

0. 项目接管与代码基线。
1. 业务闭环与数据可靠性。
2. 全局 UI 与毛玻璃设计系统。
3. 六个核心工作区体验完善。
4. AI 与媒体能力增强。
5. 安全、稳定性和数据一致性。
6. 自动化测试、Windows CI 与发布验收。
7. 最终交付与用户验收。

先输出阶段 0 的基线报告，然后在同一工作流程中继续实施后续阶段。阶段 0 报告不是停工点；除非发现高风险阻塞、重大产品决策冲突或必须由用户提供的外部条件，否则按主计划继续开发。

每个阶段开始时用不超过 5 条说明本阶段目标、涉及文件、风险和验收标准。阶段性完成后提交可审查成果并继续下一阶段。

## 技术实施要求

- 先读源码、现有测试、IPC Schema、Preload API、数据库迁移和服务实现，再改代码。
- 保持最小 Diff，优先复用现有架构和组件。
- Renderer 负责 UI；业务规则放在 Main/Application Service。
- 不允许前端 Mock 冒充业务数据。
- 不允许模型生成的任意 Shell 命令未经策略检查直接执行。
- IPC 参数和返回值必须校验。
- 文件操作限制在用户授权目录，防止路径穿越和越权访问。
- 数据库 schema 变更必须有 migration 和测试。
- 长任务必须有真实状态、进度、日志、错误、取消与恢复语义。
- AI 结论必须尽可能绑定素材、时间码和证据。
- 不能把场景切分/ASR 标成 OCR 或视觉理解。
- 不能把 MP4 流复制标成通用转码。
- 未实现能力必须明确标记未启用、未配置或规划中。

## UI 方向

采用深色科技风与适度 Glassmorphism：

- 延续 MUXI 品牌、深蓝紫基调和现有视觉资产。
- 半透明面板、细腻边框、柔和背景模糊和层次阴影。
- 统一侧边栏、顶部栏、页面标题、卡片、表格、弹窗、按钮、表单和状态组件。
- 视频预览、时间轴、数据表格和正文内容优先保证可读性。
- 不要过度模糊、过度发光或堆砌渐变。
- 支持合理窗口尺寸、键盘焦点、减少动态效果和不支持 backdrop-filter 的降级。

## 测试与发布纪律

根据改动范围和风险执行真实命令。先以当前 `package.json` 为准，常见命令包括：

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run media:regression
npm run e2e
npm run setup:whisper
npm run dist
npm run release:smoke
npm run release:ui-smoke
npm run release:asr-smoke
npm run release:install-smoke
```

- 每个命令记录是否执行、退出码和关键输出。
- 未执行就写“未执行”及原因。
- 失败就记录真实错误，不得隐瞒。
- 历史文档中的测试结果不是当前提交的测试结果。
- Windows 专属验收必须在 Windows runner 或真实 Windows 机器执行。
- 未取得生产签名证书时，明确记录 NotSigned。
- 干净 Windows 10/11 验收不能由开发机同目录安装冒烟替代。

## 遇到阻塞时

- API Key、真实第三方服务、付费模型、用户真实素材、签名证书或独立 Windows 机器缺失时，先完成不依赖它们的部分。
- 不得私自产生费用或把用户素材上传云端。
- 需要发送到云端的数据必须有清晰的字段预览和用户授权。
- 涉及破坏性迁移、覆盖/删除用户数据、扩大目录权限、Git Push/Merge/Release 等操作时必须停止并询问。
- 普通技术细节优先从源码、规范和测试确定，不要频繁打断用户。

## 每阶段交付报告

按主计划的汇报模板，至少说明：

1. 阶段目标和完成情况。
2. 修改文件与关键实现。
3. Git Commit SHA。
4. 实际执行的命令。
5. 测试通过、失败、未执行清单。
6. 已知限制、阻塞和剩余风险。
7. 下一阶段工作。

## 现在立刻开始

请先执行阶段 0：接管项目、检查 Git 状态、阅读主计划和项目规范、盘点六个核心工作区与辅助页面、核对已有三个提交、确认测试脚本和 Windows CI 状态。

输出 `docs/commercial-upgrade-baseline-2026-11-21.md`，内容必须有源码路径、测试依据和真实结果。

完成基线报告后，按 `docs/commercial-upgrade-plan-2026-11-21.md` 持续推进，不要推倒重来，不要停留在只给建议的阶段。

**最终原则：真实功能优先、用户数据安全优先、最小 Diff、可验证交付。**
