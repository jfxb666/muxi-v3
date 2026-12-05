import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Windows 上 SQLite 的 -shm/-wal 偶发未释放会让清理抛 EBUSY；见 tests/setup-fs-retry.ts。
    setupFiles: ["tests/setup-fs-retry.ts"],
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
