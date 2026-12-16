# AGENTS.md — MUXI v4 极简短剧快剪工程守则

只保留代码、类型与测试无法直接替代的硬性边界（其余规则一律下沉至 TypeScript 类型与 `vitest` 测试中强制执行）：

1. **开箱即用零外部前置依赖**：FFmpeg / FFprobe 与离线字幕 OCR 脚本随 `resources/` 内置打包；严禁使用 `process.cwd()` 寻找打包资源（统一走 `src/main/media/bundled-paths.ts`）。
2. **零 API Key 必可出片**：默认离线 `planWithLocalRules` 必须 100% 独立跑通全链路；云端大模型仅作为单密钥可选增强适配器，且其选点必须经过本地 `20ms RMS` 音频包络吸附与唯一性校验。
3. **单一 IPC 契约源**：跨进程接口只在 `src/shared/duanju-ipc.ts` 定义一次，由 Main / Preload / Renderer 直接共享导入，禁止手抄平行类型文件。
4. **短剧成片五条业务红线**：
   - 切点以 `20ms RMS` 自适应噪声底人声包络为准，结尾卡“句尾 + ≥0.35s 真静音”且不越过下一句开口；
   - 模板 PNG 必须经像素级灰边裁切与最外 `10px` Alpha 归零校验；
   - 剪映草稿主轨 `VideoTrack`（`render_index=0`）全段 `scale=1.0, transform=(0,0)`、零独立音频轨；模板 `Overlay` 轨（`render_index=1`）严格只覆盖 `0 → 片尾起点`，片尾不压模板；
   - 遇到已被剪映 11.x 加密的同名草稿（首字节非 `{`），自动改名 `_bak_*` 备份后新建明文草稿，严禁原地改写密文或删除用户旧稿；
   - 结尾钩子 100% 全局唯一，同开头复用 ≤2 次且不得配同一结尾。
5. **测试隔离**：所有自动化测试必须使用 `mkdtemp` 临时目录与独立 `setStoreDataDirForTests`，严禁触碰用户真实剪映草稿库或 `userData`。
