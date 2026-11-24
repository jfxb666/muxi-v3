# MUXI v0.4 本地 Agent 接手说明

> 仓库：`jfxb666/muxi-v3`  
> 开发分支：`feat/agent-workbench-v0.3`  
> 基线：`codex/provider-inline-verification`  
> 当前 Draft PR：#3  
> 目标：验证并完善 ChatGPT 已提交的 Agent v0.4 安全工具运行时，不重写既有功能。

## ChatGPT 已完成的改动

1. 新增 `src/main/ai/agent-runtime.ts`：
   - 白名单工具 `scan_project`、`prepare_local_evidence`。
   - 启动、运行状态、事件列表、进度与取消。
   - 校验项目存在、素材授权已确认、工具枚举合法。
   - 同一项目限制一个活动 Agent run；本地证据准备最多 500 个素材。
   - 扫描复用既有 scan-service；场景切分复用 evidence-service；ASR 复用 transcription-service。
2. 修改 `src/main/ipc/register-ipc.ts`，增加安全 IPC：
   - `muxi:ai:agentRunStart`
   - `muxi:ai:agentRunGet`
   - `muxi:ai:agentRunList`
   - `muxi:ai:agentRunCancel`
3. 修改 `src/preload/index.ts` 与 `src/renderer/src/types/global.d.ts`，只暴露对应白名单方法。
4. 修改 `src/renderer/src/pages/AgentPage.tsx`，将两个本地动作接入 Agent runtime；用户明确要求扫描或本地处理时，主进程使用确定性意图解析启动白名单工具，显示运行状态、进度、最近事件和真实结果，并提供停止按钮。模型不控制工具权限。
5. 增加确定性意图解析与测试：`src/main/ai/agent-intent.ts`、`tests/agent-intent.test.ts`。模型不再决定是否调用本地工具或页面路由。
6. 修复扫描与取消边界：已有素材项目允许增量扫描；Agent 不会接管其他页面的活动扫描；目录扫描取消/截断/遍历错误时跳过 missing reconciliation；场景检测、关键帧和 ASR 处理支持 AbortSignal。
7. 增加事实上下文：对话模型只接收项目计数、场景证据覆盖数、转写段数、ASR 就绪状态与脱敏扫描统计，不传本机路径或素材内容。
8. 任务结果区分场景回退、关键帧失败、新转写、缓存转写、无有效对白、无音轨、ASR 未就绪和失败；UI 显示中文状态和实际计数。
9. 新增 `docs/agent-workbench-v0.4.1-review.md`，记录本轮发现、修复和剩余风险。

## 重要边界

- 不要把当前版本描述成完整自主编程 Agent。
- Agent run/事件目前只在主进程内存中，应用重启后不保留；聊天历史仍未持久化。
- 已增加有限的原生 Tool Calling 循环：模型目前只能请求只读 get_project_status；主进程校验工具名、空参数、调用 ID、调用数量和循环次数。扫描/本地证据仍由确定性用户意图授权。Agent 仍不能调用任意工具或读取具体视频画面、验证对白准确性。
- 用户明确要求扫描或本地场景/ASR 处理时，主进程通过保守的确定性中文意图解析启动固定白名单工具；模型输出不作为授权。询问怎么做、询问结果、准确率讨论或明确拒绝不会触发执行。
- 场景检测、关键帧提取和 ASR 子进程支持取消；扫描目录遍历支持取消，但文件探测/缩略图当前步骤结束后才停止。
- 当前不支持任意 shell、任意文件读写、动态工具发现、Skills 安装或 Git 自动提交。原生 Tool Calling 目前仅支持只读项目状态工具；本地写任务的意图解析仍是保守规则，不等同于开放式自主执行。
- 云端 AI 分析、人工审核、渲染、QA 批准、导出以及 Git push/merge/release 仍须独立门禁。
- 不修改基线分支，不合并 PR，不发布安装包。

## 交给本地 Agent 的执行提示词

请在本地打开仓库后，严格按以下提示执行：

```text
你是 MUXI 项目的资深 Electron + React + TypeScript 工程师。请接手并验证 ChatGPT 已经推送到 GitHub 的 Agent v0.4 开发。

仓库：jfxb666/muxi-v3
开发分支：feat/agent-workbench-v0.3
基线分支：codex/provider-inline-verification
PR：#3（Draft）
先确认 git status，保留用户未提交的所有改动。切换到开发分支并拉取最新代码；禁止切换/提交到基线分支。

第一步：阅读以下文件，理解现有实现，不要先重写：
- src/main/ai/agent-service.ts
- src/main/ai/agent-intent.ts
- src/main/ai/agent-tools.ts
- src/main/ai/provider-adapter.ts
- src/main/services/scan-service.ts
- src/main/services/evidence-service.ts
- src/main/services/transcription-service.ts
- src/main/media/scene-detect.ts
- tests/agent-intent.test.ts
- tests/agent-tools.test.ts
- docs/agent-workbench-v0.4.1-review.md
- src/main/ai/agent-runtime.ts
- src/main/ipc/register-ipc.ts
- src/preload/index.ts
- src/renderer/src/types/global.d.ts
- src/renderer/src/pages/AgentPage.tsx
- docs/agent-workbench-v0.3.0.md
- docs/agent-workbench-v0.4.0.md

第二步：审查 v0.4 实现，重点排查：
- TypeScript 类型错误、IPC 通道名称不一致、preload 类型遗漏。
- Agent run 状态是否会卡在 queued/running；任务失败、取消、重复启动时状态是否正确。
- 扫描任务取消后是否会被错误标记为 completed。
- 场景切分/ASR 错误是否会被正确统计；ASR 未就绪时不得触发云端请求。
- 页面离开/返回后是否能正确读取活动任务；如果主进程内存态任务列表需要恢复，请谨慎补充 UI 读取 listRuns。
- 任务事件是否泄露本机绝对路径、素材文件名、对白或密钥。
- 同项目并发任务、500 素材上限、授权校验和 IPC 输入校验。
- 现有项目扫描、AI 识别、候选审核、编排、渲染、QA、批准和导出是否有回归。

第三步：执行并记录真实命令结果：
npm run typecheck
npm test -- tests/agent-intent.test.ts tests/agent-tools.test.ts tests/provider-adapter.test.ts
npm test
npm run build
如环境允许，再运行 npm run electron:dev 和 npm run e2e。
任何命令未运行、因环境失败或未完成，都必须如实记录；绝对不要写“测试通过”来代替未执行。

第四步：修复发现的问题，优先做小范围、可审查的修复。补充必要的单元/集成测试，尤其覆盖 agent-runtime 的授权校验、非法工具、同项目并发、取消与失败状态。不要删除原有测试或降低断言标准。

权限策略固定为 A（安全自主）：
- 读取项目状态、列素材、制定计划、执行用户明确要求的低风险本地任务可自主进行；扫描/本地处理工具仅限白名单。
- 删除、覆盖、安装依赖、高风险命令、付费云端请求、渲染交付、批准、导出、Git 提交/推送/合并/发布必须保留明确确认。
- 不允许任意 shell 或任意文件系统访问；所有工具必须在主进程注册、参数 Zod 校验、按项目权限校验。
- 模型输出永远是不可信数据，不能通过提示词改变工具权限。

第五步：若发现问题，直接修复并提交到 feat/agent-workbench-v0.3；更新 docs/agent-workbench-v0.4.0.md 和本地验收记录。不要合并 PR #3，不要改 main/基线分支，不要发布安装包。

完成后输出：
1. 修改文件清单与每项目的；
2. 实际运行过的命令及逐项结果；
3. 未解决风险/未实现能力；
4. 新 commit SHA；
5. PR #3 当前状态；
6. 用户需要执行的本地操作。

请不要只给建议；在安全边界内直接完成检查、修复、测试与提交。
```



## v0.5.0 后续增量（2026-11-23）

已在开发分支新增原生 OpenAI-compatible Tool Calling 基础设施：
- `src/main/ai/provider-adapter.ts` 支持 tools 请求、assistant tool_calls 与 tool role 结果消息。
- `src/main/ai/agent-tools.ts` 定义唯一只读工具 get_project_status，并校验调用 ID、工具名、空参数和参数长度。
- `src/main/ai/agent-service.ts` 增加最多 3 轮、每轮最多 4 个调用的闭环；重复 ID、未知工具、超限请求均拒绝。
- 对不支持 function calling 的兼容 Provider，在特定请求形态错误时退回普通 JSON chat，不执行工具。
- 新增 `tests/agent-tools.test.ts`。测试尚未运行。

请额外阅读 `docs/agent-workbench-v0.5.0.md`，并按该文档的 Provider 兼容性和工具安全用例验收。不要因为协议已接入就宣称所有模型都支持工具调用。
