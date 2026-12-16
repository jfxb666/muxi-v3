# ADR-0004：Preload 脚本必须通过 esbuild 打包为无相对 `require` 的单文件

- **状态**：已生效
- **背景**：Electron 主窗口启用了 `sandbox: true` 与 `contextIsolation: true`。在严格沙盒渲染进程中，Preload 无法 `require("../shared/ipc-channels")` 相对路径模块——`tsc` 直接编译的多文件输出会在打包后的 `MUXI.exe` 启动时静默报错，导致 `window.muxi` 为 `undefined`。
- **决策**：使用 `scripts/build-preload.mjs` 调用 `esbuild` 将 `src/preload/index.ts` 内联所有共享常量打包为单一 `dist/preload/index.js`，并在打包后断言输出中不含任何相对 `require("./")` / `require("../")` 调用，纳入 `scripts/verify.mjs` 强制门禁。
- **后果**：保持最严格 Electron 沙盒安全配置的同时，彻底消灭打包后 `window.muxi` 丢失类回归。
