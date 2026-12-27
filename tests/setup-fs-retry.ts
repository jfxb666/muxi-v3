/**
 * Windows 上的临时目录清理竞态（§26.42）。
 *
 * 现象：SQLite 关闭后 `-shm`/`-wal` 句柄偶尔还没被系统释放，`rmSync(dir,{recursive:true,
 * force:true})` 抛 `EBUSY: resource busy or locked`，整条用例被判失败——可它和被测逻辑无关，
 * 重跑就绿。这类抖动会让人不信任 `npm run verify`，而「不被信任的守卫等于没有守卫」。
 *
 * 做法：只对 EBUSY / EPERM / ENOTEMPTY 做三次短重试（10/30/60ms），其它错误原样抛出；
 * 不吞 ENOENT，也不改 `force` 的语义。只在测试进程里生效。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { setStoreDataDirForTests } from "../src/main/storage/app-store";

const RETRY_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
const DELAYS = [10, 30, 60];

function sleepSync(ms: number): void {
  // Atomics.wait 是同步睡的可靠做法（测试进程里没有别的线程要调度）。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isRetryable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && RETRY_CODES.has(code);
}

export function installFsRetry(): void {
  const originalRmSync = fs.rmSync;
  fs.rmSync = function rmSyncWithRetry(...args: Parameters<typeof fs.rmSync>) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return originalRmSync(...args);
      } catch (error) {
        if (!isRetryable(error) || attempt >= DELAYS.length) throw error;
        sleepSync(DELAYS[attempt]);
      }
    }
  } as typeof fs.rmSync;

  const originalRm = fs.promises.rm;
  fs.promises.rm = async function rmWithRetry(...args: Parameters<typeof fs.promises.rm>) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await originalRm(...args);
      } catch (error) {
        if (!isRetryable(error) || attempt >= DELAYS.length) throw error;
        await new Promise((resolve) => setTimeout(resolve, DELAYS[attempt]));
      }
    }
  } as typeof fs.promises.rm;
}

installFsRetry();

// Older tests can reset the store override during a suite. Keep the fallback isolated too.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-vitest-"));
process.env.MUXI_USER_DATA_DIR = path.join(sandbox, "userData");
process.env.MUXI_TEST_DRAFTS_ROOT = path.join(sandbox, "drafts");
setStoreDataDirForTests(process.env.MUXI_USER_DATA_DIR);
afterAll(() => {
  setStoreDataDirForTests(null);
  fs.rmSync(sandbox, { recursive: true, force: true });
});
