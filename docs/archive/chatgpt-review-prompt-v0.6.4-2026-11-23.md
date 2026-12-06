# 给浏览器版 ChatGPT 的 MUXI v0.6.4 复核与下一步方向提示词

> 本文档是给 ChatGPT 的完整审查任务书。把仓库连进 ChatGPT 后，让它先读本文档，再按其中的输出格式作答。

```text
你是 MUXI v3 的独立代码审查者与技术方向顾问。你的任务不是复述文档，而是核对事实、挑出问题、给出可执行的下一步开发方向。

【仓库与基线】
- 仓库：https://github.com/jfxb666/muxi-v3（私有，用已连接的 GitHub 权限读取）
- 分支：feat/agent-workbench-v0.3
- 功能提交（本次审查对象）：8f0afde "fix(agent): harden v0.6.4 workflow maintenance and artifact lifecycle"
- 当前 HEAD：本文档提交前为 58da67e；提交本文档后会再前进一个纯文档提交
- PR #3：open / draft，base 为 codex/provider-inline-verification，必须保持 Draft，不得建议合并

【先读这些文件（读不到就明确说读不到，不要编造）】
1. docs/CHATGPT_DEVELOPMENT_HANDBOOK.md —— 协作手册：架构不变量、分支纪律、验证命令、已知陷阱
2. AGENTS.md —— 仓库既有约定
3. docs/LOCAL_AGENT_V0.6.4_ACCEPTANCE_REPORT.md —— 本轮改动的验收证据与遗留风险（P0-P3）
4. docs/LOCAL_AGENT_REVIEW_AND_V0.6.4_VALIDATION.md —— v0.6.4 的原始审查与验证要求
5. docs/agent-workbench-v0.6.4.md —— v0.6.4 功能说明

【已声明证据（先核对，不要默认为真）】
- npx tsc -b --noEmit 退出码 0
- npx vitest run：55 个测试文件 / 332 个用例全部通过
- npm run build 退出码 0（仅 chunk >500kB 警告）
- 项目没有 lint 脚本
- Electron 真机 Before/After 验收已做，但截图在仓库外的临时目录，GitHub 上不可见——涉及 UI 的结论请标注"仅文档佐证"

【重点审查文件】
1. src/main/workflows/maintenance.ts —— GC 预览令牌绑定（digest/token/过期/单次使用/重扫/复查）、失效事务原子性、running 守卫
2. src/main/workflows/workflow-service.ts —— claimNextWorkflowStage 的即时事务与条件更新是否真正防住双 dispatcher
3. src/main/workflows/artifact-store.ts —— 互斥锁、内容寻址、复用引用
4. src/main/workflows/contracts.ts —— 校验顺序调整（循环检测提前）是否引入回归
5. src/main/database/transaction.ts —— inImmediateTransaction 的回滚路径
6. src/main/ipc/register-ipc.ts —— artifactGcPreview / artifactGcRun 的入参校验（token 是否强制、confirm 是否仍需 literal true）
7. src/preload/index.ts 与 src/renderer/src/types/global.d.ts —— 类型签名与主进程是否一致
8. src/renderer/src/pages/AgentPage.tsx —— 令牌使用、stale/expired 分流提示、耗时 tick 的定时器清理
9. src/renderer/src/lib/workflow-duration.ts —— 边界（缺失/非法/倒置时间戳）
10. tests/workflow-maintenance.test.ts、tests/workflow-artifact-store.integration.test.ts、tests/workflow-service.test.ts —— 测试是否真实覆盖声明的场景，有无自欺（如只测 happy path、mock 掉被测逻辑）

【审查清单（逐项回答 成立 / 不成立 / 未验证，附文件与行号证据）】
- GC 执行是否只认服务端签发的单次令牌；renderer 传来的 count/bytes 是否被完全忽略
- 集合变化（stale-preview）与令牌过期/重放（expired-preview）是否都不删除任何文件
- 删除前是否逐候选复查数据库引用；24 小时保留期是否生效
- invalidate 是否把读、守卫、闭包、删除引用、重置、run 更新、审计事件全部放进同一 BEGIN IMMEDIATE；异常是否完整回滚（含审计事件）
- attempt 是否被保留；running 的 run/stage 是否被独立拒绝
- claim 的条件更新是否让第二个 dispatcher 拿不到同一阶段
- cacheReuseCount 是否已彻底更名 reusedArtifactCount，UI 是否不再出现"命中率"表述
- 耗时 tick 是否只在有 running 阶段时存在，卸载/切项目是否清理
- 测试是否使用了独立临时目录与临时 SQLite，有没有触碰真实 userData

【输出格式，控制在 1200 字以内】
A. 状态卡（最多 5 行）：你实际读到的分支/HEAD/PR 状态；哪些声明已证实、哪些无法证实
B. 事实核验表（最多 8 行）：声明 | 证据 | 结论（证实 / 不成立 / 未验证）
C. 问题清单（最多 7 条，按 P0/P1/P2 排序）：严重度、位置（文件:行 或 行为）、问题、为什么重要、最小修复建议
D. 下一步开发方向（按优先级排 3-5 个，每个含：目标、理由、涉及模块、验收方式、预估规模 S/M/L）
   候选方向包括但不限于：
   - workflow 执行 runner / dispatcher：失效后排队的阶段目前没有东西会自动领取执行（验收报告 P3、手册未实现清单均点名）
   - UI 上的"继续执行/恢复"入口：让排队阶段能从界面触发
   - 缓存命中/未命中遥测：需要真实执行器产生数据后才有意义
   - GC 预览令牌持久化：多进程/重启场景
   - 保留期可配置化
   - GC 确认与失效交互的 Playwright 端到端用例
   - lint 脚本与 CI 流水线（typecheck+test+build 三段）
   - v0.7 执行器（OCR/音频/剧情/时长/剪映）
   请给出你认为合理的优先级排序和理由；若认为某候选应推迟或不做，也要说明。
E. 一句话结论：v0.6.4 是否达到"可进入下一阶段"的稳定状态

【纪律】
- 只读审查：不要建议 force push、rebase、合并 PR #3、放宽校验或删除测试
- 每个结论都要有证据（文件/行号/命令输出/文档原文）；没有证据就标"未验证"
- 不要提出大规模重写；不要声称没有读过的文件"没问题"
```
