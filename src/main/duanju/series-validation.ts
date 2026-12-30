import type { CutRowDto, PlanValidationSummaryDto } from "../../shared/duanju-ipc";
import { mergeExportGateViolations } from "../../shared/series-validation";
import { validateCutPlan, type PlannerConfig } from "./planner-shared";

/**
 * 统一的原片整批校验入口：在 validateCutPlan 之外补上导出闸门才检查的锚点冲突，
 * 让审片卡、顶部横幅与交付预检看到同一份结论（例如同一开头锚点文案不一致）。
 */
export function computeSeriesValidation(
  rows: readonly CutRowDto[],
  config: PlannerConfig,
  totalFootageSec: number,
): PlanValidationSummaryDto {
  const rowList = rows as CutRowDto[];
  const validation = validateCutPlan(rowList, config, totalFootageSec);
  return mergeExportGateViolations(validation, rowList);
}
