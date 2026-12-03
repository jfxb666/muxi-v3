import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { classifyCapcutFailure } from "../src/main/services/delivery-ports";

/**
 * 用**真 capcut-cli** 走一次「CEP → 原生剪映草稿」，证明这条主交付链路在本机到底能不能执行。
 *
 * 这个自检有两种合法结局，都必须被断言，而不是假装只有一种：
 *
 *   A. 写成功：capcut-cli 0.36.0 被真的拉起，草稿目录 + 侧车 + `Timelines/<uuid>/draft_content.json`
 *      都落盘，结构校验通过。
 *   B. 被适配器的草稿库守卫拦下：适配器会遍历**用户真实草稿库**并对每个工程跑
 *      `capcut version`，只要有一个工程是剪映 11.x 加密成果不可读，就整体停止
 *      （`jianying-adapter.ts:545`：「剪映草稿库包含加密或不可读取的工程…」）。
 *      本机库里确实有 11.x 加密工程，所以 B 是当前环境的真实结果——它是产品行为，不是测试缺陷。
 *
 * 两种结局都要求同一个东西：**失败必须被分类成 `capcut_unsupported_library`**，
 * 也就是「环境要整理」而不是「进程起不来」。以前这里被报成 `capcut_spawn_failed`，
 * 会把用户引到完全错误的排查方向。
 *
 * 注意：`vi.mock` 无法替换 `resolveJianyingDraftsDir`——适配器内部直调同模块函数，
 * 不走 import 边界。所以这个测试面对的就是用户真实草稿库，只读不写（写只在成功路径发生，
 * 且写的是临时库）。绝不清理、不改动用户草稿。
 */

const REAL_DRAFTS = path.join(
  process.env.LOCALAPPDATA ?? "",
  "JianyingPro",
  "User Data",
  "Projects",
  "com.lveditor.draft",
);

const TEMP_DRAFTS = path.join(os.tmpdir(), `muxi-real-drafts-${process.pid}`);

vi.mock("electron", () => ({
  app: {
    getPath: () => os.tmpdir(),
    getVersion: () => "0.0.0-real",
    // 适配器用 getAppPath() 定位 node_modules/capcut-cli；测试里指向仓库根。
    getAppPath: () => process.cwd(),
  },
}));

function hasCapcutCli(): boolean {
  // 直接从 node_modules 读版本：在 vitest 里 spawn "npx" 会 ENOENT（Windows 上是 npx.cmd），
  // 而这里要判断的本来就是「CLI 装没装」，不是「npx 能不能启动」。
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "node_modules", "capcut-cli", "package.json"), "utf8"),
    );
    return /^0\.\d+/.test(String(manifest.version));
  } catch {
    return false;
  }
}

function makeClip(target: string): { sizeBytes: number } {
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=25",
      "-t",
      "1",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-y",
      target,
    ],
    { stdio: "ignore" },
  );
  return { sizeBytes: fs.statSync(target).size };
}

const READY = hasCapcutCli() && fs.existsSync(REAL_DRAFTS);

afterAll(() => {
  fs.rmSync(TEMP_DRAFTS, { recursive: true, force: true });
});

describe.skipIf(!READY)("真 capcut-cli：草稿写入或草稿库守卫", () => {
  it("要么真的写出一套草稿，要么被守卫拦下并归类为环境问题", async () => {
    const { createNativeJianyingDrafts } = await import(
      "../src/main/workflows/short-drama-batch/jianying-adapter"
    );
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-real-src-"));
    const a = path.join(workDir, "a.mp4");
    const b = path.join(workDir, "b.mp4");
    const clipA = makeClip(a);
    const clipB = makeClip(b);
    fs.mkdirSync(TEMP_DRAFTS, { recursive: true });

    const segment = (sourcePath: string, sizeBytes: number, startMs: number) => ({
      sourcePath,
      startMs,
      endMs: startMs + 1000,
      durationMs: 1000,
      width: 320,
      height: 240,
      fps: 25,
      fileSizeBytes: sizeBytes,
    });

    let result: Awaited<ReturnType<typeof createNativeJianyingDrafts>> | null = null;
    let refusal: string | null = null;
    try {
      result = await createNativeJianyingDrafts({
        projectId: "55555555-5555-4555-8555-555555555555",
        projectName: "真CLI自检",
        workflowRunId: "delivery:real-cli-self-check",
        sourceFingerprint: createHash("sha256").update("real-cli").digest("hex"),
        signal: new AbortController().signal,
        variants: [
          {
            id: "66666666-6666-4666-8666-666666666666",
            title: "第一条",
            segments: [segment(a, clipA.sizeBytes, 0)],
          },
          {
            id: "77777777-7777-4777-8777-777777777777",
            title: "第二条",
            segments: [segment(b, clipB.sizeBytes, 0)],
          },
        ],
      });
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }

    if (refusal !== null) {
      // 结局 B：真实环境拦下。要求失败被归类为「环境要整理」，而不是含糊的进程错误。
      expect(classifyCapcutFailure(refusal)).toBe("capcut_unsupported_library");
      expect(refusal).toMatch(/加密|不可读取|无法识别|模板|5\.9/);
      fs.rmSync(workDir, { recursive: true, force: true });
      return;
    }

    // 结局 A：真写出来了。以下每一条都是「产物真的在磁盘上」的证据。
    expect(result).not.toBeNull();
    const drafted = result as NonNullable<typeof result>;

    expect(drafted.drafts).toHaveLength(2);
    expect(drafted.multiTimeline.timelineCount).toBe(2);
    for (const draft of drafted.drafts) {
      expect(fs.existsSync(draft.draftPath)).toBe(true);
      expect(draft.capcutCliVersion).toMatch(/^0\.\d+/);
    }

    // 侧车是我们写的，字段可读——剪映加密后唯一的结构证据。
    const sidecarPath = path.join(drafted.multiTimeline.draftPath, ".muxi-workflow.json");
    expect(fs.existsSync(sidecarPath)).toBe(true);
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, "utf8"));
    expect(sidecar.schemaVersion).toBe(2);
    expect(sidecar.workflowRunId).toBe("delivery:real-cli-self-check");
    expect(sidecar.timelines).toHaveLength(2);
    expect(sidecar.capcutCliVersion).toMatch(/^0\.\d+/);
    expect(["created_pending_lint", "ready"]).toContain(sidecar.status);

    // 草稿目录里必须有剪映能认的工程文件，且时间线目录名与 content.id 一致。
    const timelinesDir = path.join(drafted.multiTimeline.draftPath, "Timelines");
    const timelineDirs = fs.readdirSync(timelinesDir);
    expect(timelineDirs.length).toBe(2);
    for (const dir of timelineDirs) {
      const contentPath = path.join(timelinesDir, dir, "draft_content.json");
      expect(fs.existsSync(contentPath)).toBe(true);
    }

    fs.rmSync(workDir, { recursive: true, force: true });
  }, 120_000);
});
