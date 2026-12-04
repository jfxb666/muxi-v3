import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EnvEscalationStrip } from "../src/renderer/src/components/EnvEscalationStrip";

/**
 * 面板本身要 mock 一整套 IPC 才渲染得出来，这条提示的取值逻辑已单测
 * （`delivery-env-escalation.test.ts`），这里只验「渲染出来是什么样」。
 */
describe("环境项升级提示条", () => {
  it("标题说清「几次、哪一项」，正文是可执行的动作", () => {
    const html = renderToStaticMarkup(
      h(EnvEscalationStrip, {
        escalation: {
          checkId: "disk_space",
          label: "磁盘余量",
          failures: 3,
          headline: "「磁盘余量」已经让 3 次交付失败，这不是偶发",
          action: "这次要写 3.0 GB，磁盘只剩 1.0 GB：至少腾出 2.0 GB（可清理清单里有 4.0 GB）",
        },
      }),
    );
    expect(html).toContain('data-testid="env-escalation"');
    expect(html).toContain("3 次交付失败");
    expect(html).toContain("至少腾出 2.0 GB");
  });
});
