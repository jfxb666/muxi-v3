import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const outputDir = process.env.MUXI_PACKAGED_DIR
  ? path.resolve(root, process.env.MUXI_PACKAGED_DIR)
  : path.join(root, "out");
const exe = path.join(outputDir, "win-unpacked", "MUXI.exe");
const asar = path.join(outputDir, "win-unpacked", "resources", "app.asar");
const builtMain = path.join(root, "dist", "main", "index.js");

/**
 * WP-05/06/09/10/11 新增 IPC 通道的打包冒烟。
 * 只验证通道在真实 Electron 里注册成功、返回结构正确、错误可解释；
 * 不代替业务流程真机验收。
 */
test.describe("new IPC channels in packaged build", () => {
  test.skip(!fs.existsSync(exe), "run electron-builder first to produce MUXI.exe");

  let app: ElectronApplication | null = null;
  let tempRoot = "";
  let userData = "";

  test.beforeAll(() => {
    if (!fs.existsSync(asar) || !fs.existsSync(builtMain)) {
      throw new Error("缺少打包产物，请重新 pack 并设置 MUXI_PACKAGED_DIR");
    }
    if (fs.statSync(asar).mtimeMs + 1000 < fs.statSync(builtMain).mtimeMs) {
      throw new Error("打包产物早于 dist/main，请重新 pack");
    }
  });

  test.beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-new-ipc-"));
    userData = path.join(tempRoot, "userData");
  });

  test.afterEach(async () => {
    await app?.close();
    app = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  async function launch(): Promise<Page> {
    const application = await electron.launch({
      executablePath: exe,
      args: ["--disable-gpu", "--disable-crashpad-reporter"],
      env: { ...process.env, MUXI_USER_DATA_DIR: userData },
    });
    app = application;
    const page = await application.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    return page;
  }

  test("environmentCheck 返回四项检查且 requiredReady 为布尔值", async () => {
    const page = await launch();
    const result = await page.evaluate(async () =>
      (window as any).muxi.system.environmentCheck()
    );
    expect(result.ok).toBe(true);
    expect(result.data.items).toHaveLength(4);
    expect(typeof result.data.requiredReady).toBe("boolean");
    const ids = result.data.items.map((item: { id: string }) => item.id);
    expect(ids).toEqual(["ffmpeg", "ffprobe", "whisper", "jianying"]);
  });

  test("quality.baseline 对不存在的批次返回失败而不是抛异常", async () => {
    const page = await launch();
    const result = await page.evaluate(async () =>
      (window as any).muxi.quality.baseline({ batchId: "00000000-0000-4000-8000-000000000000" })
    );
    // 空库也能返回基线（variantCount 0），不应崩溃。
    expect(result.ok).toBe(true);
    expect(result.data.variantCount).toBe(0);
    // 同时给出门槛结论与"策划当时"的快照，界面才不用自己算规则。
    expect(result.data.threshold).toBe("medium");
    expect(result.data.gate.passed).toBe(false);
    expect(result.data.gate.failures[0].metric).toBe("coverage");
    expect(result.data.stored).toEqual({});
  });

  test("storyKnowledge.reviewImpact 对不存在记录给出可读错误", async () => {
    const page = await launch();
    const result = await page.evaluate(async () =>
      (window as any).muxi.storyKnowledge.reviewImpact({
        projectId: "00000000-0000-4000-8000-000000000001",
        itemType: "event",
        itemId: "00000000-0000-4000-8000-000000000002",
      })
    );
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("不属于当前项目");
  });

  test("planRelocation 拒绝不存在的项目；applyRelocation 需要确认字面量", async () => {
    const page = await launch();
    const plan = await page.evaluate(async (rootPath: string) =>
      (window as any).muxi.projects.planRelocation({
        projectId: "00000000-0000-4000-8000-000000000003",
        rootPath,
      }), root);
    expect(plan.ok).toBe(false);

    const apply = await page.evaluate(async () =>
      (window as any).muxi.projects.applyRelocation({
        projectId: "00000000-0000-4000-8000-000000000003",
        plan: {},
        confirmation: "随便点一下",
      })
    );
    expect(apply.ok).toBe(false);
    expect(String(apply.error)).toMatch(/confirmation|确认/);
  });

  test("agentMetrics.summary 返回可聚合的工具埋点结构", async () => {
    const page = await launch();
    const result = await page.evaluate(async () =>
      (window as any).muxi.agentMetrics.summary({ days: 30 })
    );
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ days: 30 });
    expect(typeof result.data.calls).toBe("number");
    expect(Array.isArray(result.data.byTool)).toBe(true);
  });

  test("agentActions 对不存在的台账给出可读错误，且撤销必须带确认字面量", async () => {
    const page = await launch();
    const missing = await page.evaluate(async () =>
      (window as any).muxi.agentActions.planUndo({ actionId: "00000000-0000-4000-8000-000000000009" })
    );
    expect(missing.ok).toBe(false);
    expect(String(missing.error)).toContain("写入记录不存在");

    const wrongConfirm = await page.evaluate(async () =>
      (window as any).muxi.agentActions.applyUndo({
        actionId: "00000000-0000-4000-8000-000000000009",
        confirm: "随便点一下",
      })
    );
    expect(wrongConfirm.ok).toBe(false);
  });
});
