# MUXI Agent v0.5.0：受限原生 Tool Calling

## 本轮目标

将聊天模型从“只返回一段建议文本”升级为支持 OpenAI-compatible function/tool calling 的有限执行循环，同时继续把权限与执行放在 Electron 主进程，不让模型输出成为授权凭据。

## 已实现

- `provider-adapter.ts` 支持标准 `tools` 请求、解析 assistant `tool_calls`，并支持在后续消息中回传 `role=tool` 结果。
- `agent-service.ts` 增加最多 3 轮的工具调用循环；每轮最多 4 个工具请求，拒绝重复 call ID。
- 当前模型可请求的唯一工具是 `get_project_status`：
  - 只读当前项目安全统计；
  - 不接收任何参数；
  - 不读取本机路径、文件名、视频、音频、缩略图或对白；
  - 使用 Zod 严格校验工具名、参数 JSON、参数长度与调用 ID。
- 工具结果由主进程实时查询项目服务生成，作为 `role=tool` 消息交回模型；模型再根据真实结果组织最终答复。
- 未知工具、非法参数、重复调用 ID、过多工具请求和循环超限均拒绝，不执行任何写操作。
- 现有扫描/本地场景切分/ASR 仍由主进程的确定性中文明确意图解析启动，不接受模型工具调用授权。
- 对不支持 function calling 的 OpenAI-compatible Provider，在 400/404/422 请求形态错误时退回普通 JSON chat；退回路径不会执行工具。

## 安全边界

这一步是“原生 Tool Calling 协议 + 只读工具闭环”，不是开放式 Agent，也不是 coding Agent。

- 不支持任意 shell、代码执行、任意路径读写、删除或动态工具发现。
- 模型只能请求白名单只读工具；所有请求都由主进程重新验证。
- 扫描和本地媒体处理仍须用户当前消息明确表达执行意图，并通过项目授权、任务冲突与素材上限检查。
- 云端剧情分析、候选审核、渲染、QA 人工批准、导出、Git 提交/推送/合并/发布仍不开放给模型。
- 任何 Provider 的 tool calling 能力均需实际测试；兼容 OpenAI 请求格式不代表所有模型都支持工具调用。
- 模型最终回复仅作为解释文字，不得覆盖数据库状态、任务事件或本地结果。

## 新增测试

- `tests/agent-tools.test.ts` 覆盖唯一工具白名单、空参数契约、未知工具、非法 JSON、超长参数和无效调用 ID。
- `tests/provider-adapter.test.ts` 增加真实本地 HTTP mock，覆盖 tools 请求、assistant tool_calls 响应解析、畸形响应过滤与 null 响应。
- 测试已写入仓库，尚未在 Windows 本机执行；不能据此声称通过。

## 下一阶段

1. 增加 Agent session/run/event 的 SQLite 持久化与应用重启恢复。
2. 引入显式风险等级、工具执行审计记录和可见工具调用时间线。
3. 增加项目只读查询工具（素材/场景/转写统计），每个工具只返回最小必要字段。
4. 再考虑可授权的本地写工具；每个工具单独定义 schema、风险等级、前置条件、幂等策略、取消语义和测试。
5. 评估视觉理解时必须返回帧时间码、证据 ID 和模型来源，不得把场景切分或 ASR 伪装成视频理解。

## 验收

```bash
npm run typecheck
npm test -- tests/agent-intent.test.ts tests/agent-tools.test.ts tests/provider-adapter.test.ts
npm test
npm run build
npm run electron:dev
npm run e2e
```

必须另外用实际配置的 Provider 测试：
- 支持 function calling 的模型能发起 `get_project_status`，并基于工具返回值回答；
- 不支持工具调用的模型走普通 JSON chat 兼容回退；
- 伪造工具名、参数、重复 call ID、超出轮数/调用数都不会启动任何本地任务；
- 明确扫描命令仍由主进程意图解析执行，普通问句和否定句不执行。
