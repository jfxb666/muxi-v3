/**
 * 交付状态与错误码的用户可读文案。
 *
 * 表类型是 `Record<DeliveryErrorCode, …>`：新增错误码而没写文案，tsc 会报错。
 *
 * 后端只保证机器语义（code 稳定、retryable 可判定），中文解释单独成表，
 * 这样改文案不需要动状态机；也让"重试"按钮的可用性有统一的唯一判据。
 *
 * 放在 shared 而不是渲染层（§26.68）：诊断包的可读摘要由主进程生成，
 * 它也需要同一份文案，各写一份必然分叉。
 */

import type { DeliveryErrorCode } from "./schemas/delivery-ipc";

export interface DeliveryErrorCopy {
  /** 一句话说明发生了什么 */
  title: string;
  /** 用户下一步能做什么（包含"为什么不能重试"） */
  hint: string;
  /** 是否值得再点一次重试 */
  retryable: boolean;
}

export const DELIVERY_ERROR_COPY: Record<DeliveryErrorCode, DeliveryErrorCopy> = {
  spec_invalid: {
    title: "编辑方案不合法",
    hint: "重新生成 CEP，或回到编排里修正片段（绝对路径、越界时间码都会被拒）。",
    retryable: false,
  },
  unsupported_schema: {
    title: "方案版本过新",
    hint: "当前客户端读不了这份 CEP，升级后再试。",
    retryable: false,
  },
  source_missing: {
    title: "素材不见了",
    hint: "重新导入或重新探测素材后再开始交付。",
    retryable: false,
  },
  source_hash_mismatch: {
    title: "素材指纹不一致",
    hint: "素材被替换或改写过，重新探测生成新的指纹。",
    retryable: false,
  },
  budget_exceeded: {
    title: "超出预算上限",
    hint: "素材体积或成片体积超过上限，减少片段或换更短的素材。",
    retryable: false,
  },
  ffmpeg_exit: {
    title: "渲染中断",
    hint: "FFmpeg 非零退出，通常是磁盘或素材读取问题；可以直接重试。",
    retryable: true,
  },
  io_transient: {
    title: "磁盘读写抖动",
    hint: "临时性 IO 失败，重试即可。",
    retryable: true,
  },
  disk_full: {
    title: "磁盘空间不足",
    hint: "清理磁盘后再重试（不会自动清理你的素材）。",
    retryable: false,
  },
  capcut_spawn_failed: {
    title: "剪映命令行启动失败",
    hint: "确认剪映已安装、capcut-cli 版本可用；可以重试。",
    retryable: true,
  },
  capcut_structure_failed: {
    title: "草稿结构与我们算的不一致",
    hint: "生成的草稿轨/时间线与计划不符，重试不会改变结果；先看失败详情里的差集，再报缺陷。",
    retryable: false,
  },
  capcut_lint_failed: {
    title: "草稿自查未通过",
    hint: "草稿结构不符合剪映要求，重试会重新生成；持续失败请导出诊断包。",
    retryable: true,
  },
  recovered_interrupted: {
    title: "上次被中断",
    hint: "应用重启后自动续跑过，若仍失败请重试。",
    retryable: true,
  },
  qa_failed: {
    title: "交付后校验未通过",
    hint: "成片或草稿与方案不一致，重试会重新生成（计入重试次数）。",
    retryable: true,
  },
  qa_timeout: {
    title: "校验超时",
    hint: "校验阶段没在预期时间内完成，可以重试。",
    retryable: true,
  },
  locked_plan_immutable: {
    title: "方案已锁定",
    hint: "已锁定的方案不能再被取代，请新建版本。",
    retryable: false,
  },
  not_retryable: {
    title: "该错误不可重试",
    hint: "需要先修正输入，再重新开始交付。",
    retryable: false,
  },
  attempts_exhausted: {
    title: "重试次数用尽",
    hint: "用「重新生成」重建一次任务（会重置重试计数）。",
    retryable: false,
  },
  plan_not_found: {
    title: "方案不存在",
    hint: "刷新列表后重新选择。",
    retryable: false,
  },
  delivery_not_found: {
    title: "交付任务不存在",
    hint: "刷新列表后重新选择。",
    retryable: false,
  },
  invalid_state: {
    title: "当前状态不允许该操作",
    hint: "刷新后按当前状态选择操作。",
    retryable: false,
  },
  invalid_input: {
    title: "参数不合法",
    hint: "这是界面与后端契约不一致，请刷新页面；持续出现请反馈。",
    retryable: false,
  },
  project_missing: {
    title: "项目不存在",
    hint: "重新打开项目。",
    retryable: false,
  },
  draft_name_invalid: {
    title: "草稿名不合法",
    hint: "剪映要求 6–80 位字母数字或下划线连字符，改一下命名模板。",
    retryable: false,
  },
  capcut_unsupported_library: {
    title: "剪映草稿库不可用于写入",
    hint: "库里没有可读的剪映 5.9.x 工程、或存在加密/不可读工程时，原生导出会被守卫整体拦下。移走 11.x 加密工程或换一个草稿库后重试。",
    retryable: false,
  },
  stale_reclaim_list: {
    title: "清理清单已失效",
    hint: "确认之后清单又变了（有新产物落盘或已有任务引用），为免删错，这次一项都没删。请重新扫描可清理项再确认。",
    retryable: false,
  },
  preflight_failed: {
    title: "交付前预检没通过",
    hint: "按预检列表修掉标红项（素材、输出目录、草稿库、磁盘余量）再开始；重试不会绕过预检。",
    retryable: false,
  },
  preflight_needs_ack: {
    title: "预检有提醒，需要你确认",
    hint: "预检只给了提醒（例如磁盘余量偏紧）。确认无误后可继续，但不会自动放行。",
    retryable: false,
  },
  job_version_drift: {
    title: "这条任务跑的是旧版本内容",
    hint: "重试只会把过时内容再验一遍；用「用当前版本重做」生成当前内容的成片。",
    retryable: false,
  },
  preflight_stale: {
    title: "预检结论已过期",
    hint: "这份预检对应的是别的版本或没覆盖要交付的目标；重跑一次预检再开始（重试不会绕过）。",
    retryable: false,
  },
  internal_error: {
    title: "内部错误",
    hint: "未预期的异常，已记入日志；可以重试，持续出现请反馈。",
    retryable: false,
  },
};

const EMPTY_COPY: DeliveryErrorCopy = {
  title: "交付失败",
  hint: "未识别的错误码，已记入日志。",
  retryable: false,
};

const STAGE_COPY: Record<string, string> = {
  queued: "排队中",
  rendering: "渲染中",
  probing: "核对成片",
  assembling: "装配草稿",
  linting: "草稿自查",
  verifying: "一致性校验",
};

export function deliveryErrorCopy(code: string | null | undefined): DeliveryErrorCopy {
  if (!code) return EMPTY_COPY;
  // 后端码是联合类型，但历史任务里可能存着已下线的码：未知码走兜底而不是崩。
  return (DELIVERY_ERROR_COPY as Record<string, DeliveryErrorCopy>)[code] ?? EMPTY_COPY;
}

export function deliveryStageCopy(stage: string | null | undefined): string {
  if (!stage) return "";
  return STAGE_COPY[stage] ?? stage;
}

/** 是否显示「重试」：后端 retryable 为唯一判据，前端不另造规则。 */
export function canRetry(retryable: boolean | undefined, attempt: number | null | undefined, maxAttempts: number | null | undefined): boolean {
  if (retryable !== true) return false;
  if (typeof attempt === "number" && typeof maxAttempts === "number" && maxAttempts > 0) {
    return attempt < maxAttempts;
  }
  return true;
}
