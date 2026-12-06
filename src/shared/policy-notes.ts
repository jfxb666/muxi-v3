/**
 * 还没拍板的产品口径（SPEC §26.2），以及「代码现在按什么处理」。
 *
 * 为什么放进产品而不是只写在文档里：这三条只有在具体某个方案上才会显形
 * （有片尾的方案、模板素材没登记、视频模板是否铺满）。验收的人看到的应该是
 * 「这一版按旧版口径算了，你可以改」，不是文档里三段论证。
 *
 * 只描述现状与影响，不给建议——建议由人拍板后再改契约。
 */

export interface PolicyQuestion {
  id: "outro-budget" | "overlay-asset" | "video-template-loop";
  /** 一句话问题。 */
  title: string;
  /** 代码当前的处置（旧版口径优先，便于对齐）。 */
  current: string;
  /** 这条口径分歧会影响什么。 */
  impact: string;
}

export const OPEN_POLICY_QUESTIONS: PolicyQuestion[] = [
  {
    id: "outro-budget",
    title: "片尾算不算进批次时长预算",
    current: "已定案（2026-12-06）：预算只约束主轨；片尾独立追加计入 expectedDurationMs，含片尾超窗只给警告不拒绝",
    impact: "保证与旧版策划窗口口径一致，同时在平台有硬时长上限时提前提醒片尾额外时长",
  },
  {
    id: "overlay-asset",
    title: "片尾/模板素材没登记为项目素材时怎么办",
    current: "已定案（2026-12-06）：项目目录内的未登记图片库素材按 kind=library 实时算 SHA-256 写入 CEP；缺探测时长的未登记视频或项目外素材仍告警跳过",
    impact: "常见图片片尾/模板不再静默丢轨；未探测视频不会盲猜时长导致时间线漂移",
  },
  {
    id: "video-template-loop",
    title: "视频模板循环的口径要不要写进契约",
    current: "已定案（2026-12-06）：CEP 对图片与视频模板统一写入 loop: true，与适配器按模板时长重复铺满整条时间线（jianying-adapter.ts:169-181）完全对齐",
    impact: "契约字段与适配器真实行为一致，后续迭代不会再误把铺满改回只播一次",
  },
];

export function policyQuestion(id: PolicyQuestion["id"]): PolicyQuestion {
  const found = OPEN_POLICY_QUESTIONS.find((item) => item.id === id);
  if (!found) throw new Error(`未知口径问题：${id}`);
  return found;
}
