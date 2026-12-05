/**
 * 渲染失败这段文本该做什么（§26.56）。
 *
 * 渲染任务的 `error_message` 是自由文本（FFmpeg stderr 截尾、领域错误原文），
 * 与交付侧的 `DeliveryErrorCode` 不是一回事：那边码表稳定，这边只能按**我们自己发出的**
 * 消息特征推断，推断不出来就什么都不说——猜错比不说更费时间。
 */
export interface RenderAdvice {
  kind: "segment" | "concat" | "subtitle" | "disk" | "source" | "variant" | "timeout";
  action: string;
}

const RULES: Array<{ kind: RenderAdvice["kind"]; test: RegExp; action: string }> = [
  {
    kind: "segment",
    test: /第 \d+ 段渲染失败/,
    action: "那一段的素材或入出点有问题：回组合编排改这一段，再重跑（其余段不必动）。",
  },
  {
    kind: "concat",
    test: /拼接退出码/,
    action: "分段文件可能缺失或损坏：重新跑整条任务，不要只重试拼接。",
  },
  {
    kind: "subtitle",
    test: /字幕烧录退出码/,
    action: "字幕文件或字体不可用：先把字幕改成「不烧录」，确认成片能出来，再单独查字幕。",
  },
  {
    kind: "disk",
    test: /No space left|ENOSPC|磁盘空间不足/,
    action: "磁盘满了：清理空间后重跑；已经渲完的分段会复用，不会白跑。",
  },
  {
    kind: "source",
    test: /No such file|素材不存在|源文件.*不存在/,
    action: "素材文件不在了：确认没有被移动或删除，必要时重新导入。",
  },
  {
    kind: "variant",
    test: /没有可渲染片段|方案没有片段/,
    action: "方案里没有片段：回批次/组合编排加片段后再渲染。",
  },
  {
    kind: "timeout",
    test: /超时|timed out/,
    action: "执行超时：素材过长或机器繁忙，可先降低并发再重跑。",
  },
];

export function renderErrorAdvice(message: string): RenderAdvice | null {
  if (!message) return null;
  for (const rule of RULES) {
    if (rule.test.test(message)) return { kind: rule.kind, action: rule.action };
  }
  return null;
}

/** 标签 + 建议一行；推断不出来返回 null（界面上就只显示原文）。 */
export function renderErrorLine(message: string): string | null {
  const advice = renderErrorAdvice(message);
  if (!advice) return null;
  return `${advice.action}（按错误文本推断）`;
}
