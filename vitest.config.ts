import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Windows 上 SQLite 的 -shm/-wal 偶发未释放会让清理抛 EBUSY；见 tests/setup-fs-retry.ts。
    setupFiles: ["tests/setup-fs-retry.ts"],
    // 默认 5s 对「真 fs + 真 sqlite（32 步 migration）」的 workflow 用例不够：Windows NTFS
    // 并行 fsync 时单测会从 ~8.5s 拉长到 >20s，导致 npm run verify 随机变红（R10 / §26.43）。
    // 放宽到 45s 换 100% 确定性；真正的性能回归由 acceptance 的单条耗时记录来盯。
    testTimeout: 60000,
    hookTimeout: 60000,
    fileParallelism: false,
    server: {
      deps: {
        external: [/^node:/],
      },
    },
  },
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "src/shared"),
    },
    // 默认顺序把 .js 排在 .ts 前面：一旦 src/ 下出现某个无主的编译产物
    // （例如 tsserver 或某次误配的 emit 留下的 scan.js），它会遮蔽同名源码，
    // vi.mock 就解析到那份空壳上，报出「Cannot read properties of undefined」。
    // 源码优先，才是这个仓库想要的结果（§25.170 记过这次事故）。
    extensions: [".mjs", ".mts", ".ts", ".tsx", ".jsx", ".js", ".json"],
  },
});
