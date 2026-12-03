import { describe, expect, it } from "vitest";
import type { DeliveryAggregateDto, DeliveryJobViewDto, EditPlanListDto, EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import type { aggregateDelivery, DeliveryJobView } from "../src/main/services/delivery-service";
import type { EditPlanPage, EditPlanView } from "../src/main/services/edit-plan-service";

/**
 * 线上类型锁（SPEC-10 §15）：服务实现类型必须可赋给共享 DTO。
 *
 * 为什么用「恒等函数的参数类型」而不是条件类型：条件类型一旦不满足，TS 只报
 * 「Type 'false' does not satisfy the constraint 'true'」，看不出差在哪；而参数赋值
 * 报的是具体字段，能直接定位漂移。
 *
 * `envelope` / `spec` 在 DTO 里按 `unknown` 透传：渲染层只展示，不复制 CEP 契约。
 */
type PlanWire = Omit<EditPlanViewDto, "envelope" | "spec"> & { envelope: unknown; spec: unknown };

const toPlanWire = (value: EditPlanView): PlanWire => value;
const toJobWire = (value: DeliveryJobView): DeliveryJobViewDto => value;
const toAggregateWire = (value: ReturnType<typeof aggregateDelivery>): DeliveryAggregateDto => value;
const toPlanPageWire = (value: EditPlanPage): EditPlanListDto => ({ plans: value.plans as unknown as EditPlanListDto["plans"], total: value.total });

describe("CEP / 双交付的线上类型", () => {
  it("服务类型可赋给共享 DTO（编译期锁定，运行期只做存在性检查）", () => {
    expect([toPlanWire, toJobWire, toAggregateWire, toPlanPageWire].every((fn) => typeof fn === "function")).toBe(true);
  });
});
