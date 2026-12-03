# 交付场景集（2026-12-04，SPEC-10）

一句话：单测证明函数对，这个清单证明**出事时用户看到什么**。

可执行的版本就是这条命令，它跑的就是下面五条：

```bash
npx vitest run tests/delivery-scenarios.test.ts
```

| # | 场景 id | 怎么构造 | 必须成立的结论 | 用户看到 |
| --- | --- | --- | --- | --- |
| 1 | `corrupt-asset` | 端口抛 `ffmpeg_exit` + `segmentIndex` | 落 `failed`；可重试；消息点名「第 2 段」；话术 `retryable` 与后端一致 | 「渲染出错」+ 「第 2 段渲染失败（b.mp4 …）」+ 重试按钮 |
| 2 | `unwritable-output` | 项目根指向一个普通文件 | 预检 `mp4_output_writable` fail；带快照启动被拒；**一条 `delivery_jobs` 都不产生** | 预检面板红灯，点「开始」被拦下并说明原因 |
| 3 | `draft-name-collision` | 两个计划共用同一草稿目录 | 第二次改名隔离（`-dup-` / `-a<N>-`）；两条 `draft_exports` 都在；有 `quarantined_draft` 事件 | 交付成功但草稿名被改；诊断包能查到隔离前后路径 |
| 4 | `cancel-mid-render` | 端口等 abort 信号，running 后取消 | 落 `cancelled`；端口真被中断；不留 `draft_exports` | 「已取消」，不再需要等待 |
| 5 | `crash-recovery` | 把行改成 `running` 模拟进程被杀 | 退回 `queued`；再跑一次 `succeeded`；`attempt` 计为 2 | 重启后任务自动继续，不白送重试次数 |

## 已知不在场景集里的（别把这份清单当全能）

- **真编码器**（cc 画面/时长/切点）：`tests/delivery-media-reality.test.ts`、`tests/mp4-frame-probe.test.ts`。
- **真 capcut-cli 草稿写入**：本机 0 个 5.9.x 种子工程，见 `ACCEPTANCE_CHECKLIST.md` §2.0，状态 **BLOCKED**（SPEC R11 / Q-15）。
- **打包态 e2e**：`e2e/packaged-ipc.spec.ts`，AC-1 已 PASS，但不覆盖 CEP 面板与双交付。

## 维护规则

新增场景必须同时改两处：`tests/delivery-scenarios.test.ts` 的 `SCENARIO_IDS` 与本表。测试里有一条断言清单长度，漏改会红——这是为了让「清单」本身也有测试，而不是只活在文档里。
