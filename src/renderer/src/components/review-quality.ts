import type { CutRowDto } from "../../../shared/duanju-ipc";

export function formatBoundaryScore(rows: Pick<CutRowDto, "openScore" | "endScore">[]): string {
  const scores = rows.flatMap(({ openScore, endScore }) => [openScore, endScore])
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  return scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : "—";
}
