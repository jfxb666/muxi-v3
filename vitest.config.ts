import { defineConfig } from "vitest/config";
import path from "node:path";

const unit = ["tests/unit/**/*.test.ts", "tests/v21-deep-modules.test.ts"];
// Legacy suites mixing pure logic and FFmpeg stay together until their media fixtures move.
const media = [
  "tests/media/**/*.test.ts",
  "tests/{ai-gateway-and-planners,cache-review-diagnostics,duanju-core,ledger-dp-gate-jobs}.test.ts",
  "tests/{v06,v07,v10,v11,v12,v13,v20}-*.test.ts",
  "tests/v21-oracle-and-golden.test.ts",
  "tests/v23-mashup-relay-and-cliffhanger.test.ts",
  "tests/v231-mashup-export-and-storage.test.ts",
];

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: unit } },
      { extends: true, test: { name: "integration", include: ["tests/**/*.test.ts"], exclude: [...unit, ...media] } },
      { extends: true, test: { name: "media", include: media } },
    ],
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
