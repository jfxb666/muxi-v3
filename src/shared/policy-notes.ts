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
    current: "预算只看主轨（旧版口径）；含片尾的总时长超出窗口时给警告，不拒绝",
    impact: "有片尾的方案在窗口上界附近，可能出现「预算通过、含片尾总长超窗」",
  },
  {
    id: "overlay-asset",
    title: "片尾/模板素材没登记为项目素材时怎么办",
    current: "按路径查项目素材表，查不到就跳过该轨并告警（安静降级）",
    impact: "库里导入的片尾或模板如果没有对应素材行，成片会少一条轨",
  },
  {
    id: "video-template-loop",
    title: "视频模板要不要循环铺满",
    current: "按「不循环」写入（只有图片模板标循环）",
    impact: "若剪映里实际是铺满，视频模板会只出现一次而不是覆盖整条时间线",
  },
];

export function policyQuestion(id: PolicyQuestion["id"]): PolicyQuestion {
  const found = OPEN_POLICY_QUESTIONS.find((item) => item.id === id);
  if (!found) throw new Error(`未知口径问题：${id}`);
  return found;
}
