import { OPEN_POLICY_QUESTIONS } from "../../../shared/policy-notes";

/**
 * 「待拍板口径」折叠条：把 SPEC §26.2 的分歧放到用户看得见的地方。
 * 默认收起——它是参考信息，不该和交付按钮抢注意力。
 */
export function PolicyNotesPanel() {
  return (
    <details className="mt-3 rounded-lg border border-[var(--line)] px-3 py-2" data-testid="policy-notes">
      <summary className="cursor-pointer text-xs text-[var(--muted)]">
        MVP 交付口径 {OPEN_POLICY_QUESTIONS.length} 条（已定案并按当前口径执行，点开看详情）
      </summary>
      <ul className="mt-2 space-y-2">
        {OPEN_POLICY_QUESTIONS.map((item) => (
          <li key={item.id} className="text-xs">
            <div className="font-medium">{item.title}</div>
            <div className="text-[var(--muted)]">当前：{item.current}</div>
            <div className="text-[var(--muted)]">影响：{item.impact}</div>
          </li>
        ))}
      </ul>
    </details>
  );
}
