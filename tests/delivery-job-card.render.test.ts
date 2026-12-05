import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryJobCard } from "../src/renderer/src/components/DeliveryJobCard";

const NOW = Date.parse("2026-12-04T10:00:00.000Z") + 30_000;

function baseJob(overrides: Partial<DeliveryJobViewDto> = {}): DeliveryJobViewDto {
  return {
    id: "job_1",
    projectId: "p1",
    editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    target: "mp4",
    status: "queued",
    mode: "ensure",
    attempt: 0,
    maxAttempts: 3,
    deliveryKey: "k".repeat(64),
    specSha256: "a".repeat(64),
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-04T09:59:40.000Z",
    updatedAt: "2026-12-04T09:59:40.000Z",
    progress: null,
    timings: null,
    ...overrides,
  } as DeliveryJobViewDto;
}

function render(
  job: DeliveryJobViewDto | null,
  target: "mp4" | "jianying" = "mp4",
  selectedPlanSha: string | null = null,
): string {
  return renderToStaticMarkup(
    h(DeliveryJobCard, {
      target,
      job,
      selectedPlanSha,
      nowMs: NOW,
      busy: "",
      onRetry: () => {},
      onCancel: () => {},
      onRecreate: () => {},
      onDiagnose: () => {},
    onTimeline: () => {},
    }),
  );
}

describe("任务卡：没有任务时只说明来源", () => {
  it("空态告诉用户任务会由「开始交付」创建，不显示任何操作按钮", () => {
    const html = render(null);
    expect(html).toContain("尚未创建该目标的任务");
    expect(html).toContain("开始交付");
    expect(html).not.toContain("重试</button>");
    expect(html).not.toContain("取消</button>");
  });
});

describe("任务卡：进行中", () => {
  it("排队中可以撤回（取消），但不给重试", () => {
    const html = render(baseJob({ status: "queued" }));
    expect(html).toContain("排队中");
    // 排队任务尚未开始，撤回它是有意义的动作；重试则只对失败有意义。
    expect(html).toContain("取消</button>");
    expect(html).not.toContain("重试</button>");
  });

  it("执行中显示阶段与百分比，并给出取消入口", () => {
    const html = render(
      baseJob({
        status: "running",
        attempt: 1,
        startedAt: "2026-12-04T09:59:50.000Z",
        progress: { stage: "rendering", percent: 42, at: "2026-12-04T09:59:55.000Z" },
      }),
    );
    expect(html).toContain("执行中");
    expect(html).toContain("42%");
    expect(html).toContain("第 1/3 次");
    expect(html).toContain("取消</button>");
    expect(html).not.toContain("重试</button>");
  });
});

describe("任务卡：失败", () => {
  const retryable = baseJob({
    status: "failed",
    attempt: 1,
    error: { code: "ffmpeg_exit", message: "第 2 段渲染失败", retryable: true },
    checks: [
      { id: "mp4_file_exists", level: "A", status: "fail", message: "成片不存在", evidence: null },
      { id: "mp4_duration", level: "A", status: "fail", message: "时长不符", evidence: { toleranceMs: 162 } },
      { id: "mp4_frame_source_match", level: "A", status: "fail", message: "画面不符", evidence: null },
    ],
  } as Partial<DeliveryJobViewDto>);

  it("可重试的失败同时给出重试、诊断包与排查清单", () => {
    const html = render(retryable);
    expect(html).toContain("失败");
    expect(html).toContain("第 1/3 次");
    expect(html).toContain("重试</button>");
    expect(html).toContain("诊断包</button>");
    expect(html).toContain("排查清单");
  });

  it("多条失败项默认只摊两条，其余收进「全部 N 项与证据」", () => {
    const html = render(retryable);
    expect(html).toContain("mp4_file_exists");
    expect(html).toContain("mp4_duration");
    expect(html).not.toContain("mp4_frame_source_match");
    expect(html).toContain("全部 3 项与证据");
  });

  it("次数用尽时不给重试，但仍能导出诊断包", () => {
    const html = render(
      baseJob({
        status: "failed",
        attempt: 3,
        error: { code: "ffmpeg_exit", message: "又挂了", retryable: true },
        checks: [],
      }),
    );
    expect(html).not.toContain("重试</button>");
    expect(html).toContain("诊断包</button>");
  });

  it("不可重试的错误只给诊断包，并用该错误码的标题而不是通用文案", () => {
    const html = render(
      baseJob({
        status: "failed",
        attempt: 1,
        error: { code: "disk_full", message: "磁盘满了", retryable: false },
        checks: [],
      }),
    );
    expect(html).not.toContain("重试</button>");
    expect(html).toContain("诊断包</button>");
    expect(html).toContain("磁盘");
  });
});

describe("任务卡：终态产物", () => {
  it("成功时给「打开成片」与「重新生成」，不再给诊断包", () => {
    const html = render(
      baseJob({
        status: "succeeded",
        attempt: 1,
        facts: { outputPath: "C:/tmp/out.mp4", sizeBytes: 1024 },
        finishedAt: "2026-12-04T09:59:55.000Z",
        timings: { portMs: 620, qaMs: 12 },
      }),
    );
    expect(html).toContain("已完成");
    expect(html).toContain("打开成片</button>");
    expect(html).toContain("重新生成</button>");
    expect(html).not.toContain("诊断包</button>");
  });

  it("剪映目标成功时按钮指向草稿目录", () => {
    const html = render(
      baseJob({ status: "succeeded", target: "jianying", facts: { draftPath: "C:/draft/x", draftName: "x" } } as Partial<DeliveryJobViewDto>),
      "jianying",
    );
    expect(html).toContain("剪映草稿");
    expect(html).toContain("打开草稿</button>");
    expect(html).not.toContain("打开成片</button>");
  });

  it("取消后可以重新生成，也能导出诊断包", () => {
    const html = render(baseJob({ status: "cancelled", attempt: 1 }));
    expect(html).toContain("已取消");
    expect(html).toContain("重新生成</button>");
    expect(html).toContain("诊断包</button>");
  });
});

/**
 * 「这次交付用的是哪一版 CEP」以前只在 DTO 里，界面从不展示。三条断言分别对应：
 * 证据行出现、不一致被标注、读不到时不乱报警告。
 */
describe("交付来源证据行", () => {
  it("卡片上显示版本与指纹", () => {
    const html = render(baseJob({ status: "succeeded", planVersion: 3, planIsHead: true, specSha256: "a".repeat(64) }));
    expect(html).toContain("v3（链头）");
    expect(html).toContain("指纹 aaaaaaaaaaaa");
  });

  it("与选中版本指纹不一致时标注出来", () => {
    const html = render(
      baseJob({ status: "failed", planVersion: 2, planIsHead: false, specSha256: "a".repeat(64) }),
      "mp4",
      "b".repeat(64),
    );
    expect(html).toContain("与当前选中版本不一致");
  });

  it("一致或没给选中指纹时不报警告", () => {
    const same = render(baseJob({ status: "succeeded", planVersion: 2, planIsHead: true }), "mp4", "a".repeat(64));
    expect(same).not.toContain("与当前选中版本不一致");
    const unknown = render(baseJob({ status: "succeeded" }));
    expect(unknown).not.toContain("与当前选中版本不一致");
  });
});

describe("失败时的草稿现场（§26.66）", () => {
  it("端口失败、没有任何检查项时也要显示草稿行", () => {
    const job = baseJob({
      status: "failed",
      target: "jianying",
      error: { code: "capcut_structure_failed", message: "多时间线结构自查未通过：timeline_count", retryable: false },
      facts: { errorDetails: { draftPath: "/d/MUXI-7", stage: "structure", tracks: [{ id: "main", entries: 2 }], expected: [{ id: "main" }, { id: "outro" }] } },
    } as Partial<DeliveryJobViewDto>);
    const html = render(job, "jianying");
    expect(html).toContain('data-testid="failed-draft"');
    expect(html).toContain("少了 outro 轨");
  });

  it("没有草稿现场时这一行不出现", () => {
    const html = render(baseJob({ status: "failed", target: "mp4", error: { code: "ffmpeg_exit", message: "第 3 段渲染失败", retryable: true } } as Partial<DeliveryJobViewDto>), "mp4");
    expect(html).not.toContain('data-testid="failed-draft"');
  });

  it("失败草稿还在磁盘上时给「打开失败草稿」按钮（§26.69）", () => {
    const job = baseJob({
      status: "failed",
      target: "jianying",
      error: { code: "capcut_structure_failed", message: "多时间线结构自查未通过", retryable: false },
      facts: { errorDetails: { draftPath: "/d/MUXI-7", stage: "structure", tracks: [{ id: "main", entries: 2 }] } },
    } as Partial<DeliveryJobViewDto>);
    const html = render(job, "jianying");
    expect(html).toContain('data-testid="failed-draft-open"');
    expect(html).toContain("打开失败草稿");
  });

  it("没有草稿路径时不给这个按钮", () => {
    const html = render(baseJob({ status: "failed", error: { code: "ffmpeg_exit", message: "第 2 段渲染失败", retryable: true } } as Partial<DeliveryJobViewDto>));
    expect(html).not.toContain('data-testid="failed-draft-open"');
  });
});
