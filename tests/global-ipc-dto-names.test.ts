import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  DeliveryExportResultDto,
  DeliveryStartResultDto,
  EditPlanFromBatchResultDto,
} from "../src/shared/schemas/delivery-ipc";
import type { StartDeliveryResult } from "../src/main/services/delivery-service";
import type { BatchPlanOutcome } from "../src/main/services/edit-plan-service";

/** 编译期断言：服务端返回结构必须能被共享 DTO 描述（多字段可以，少字段不行）。 */
const startFits: DeliveryStartResultDto = {} as StartDeliveryResult;
const batchFits: EditPlanFromBatchResultDto = {} as BatchPlanOutcome;
const exportFits: DeliveryExportResultDto = { path: "/x" };

describe("渲染层 IPC 类型不再手写结构（SPEC-10 §25.158）", () => {
  const source = readFileSync(join(process.cwd(), "src/renderer/src/types/global.d.ts"), "utf8");

  it("global.d.ts 里没有匿名信封形状：一律引用共享 DTO", () => {
    // `DeliveryEnvelope<{ ... }>` 是 drifting 的入口：它与 zod 契约各写一份，谁也不报错。
    expect(source).not.toContain("Envelope<{");
  });

  it("三个曾经内联的返回类型现在指向命名的 DTO", () => {
    expect(source).toContain("EditPlanFromBatchResultDto");
    expect(source).toContain("DeliveryStartResultDto");
    expect(source).toContain("DeliveryExportResultDto");
  });

  it("共享 DTO 与服务端返回类型结构兼容（编译期断言在此文件顶部）", () => {
    expect(startFits).toBeDefined();
    expect(batchFits).toBeDefined();
    expect(exportFits.path).toBe("/x");
  });
});
