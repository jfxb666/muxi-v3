import { DELIVERY_ERROR_CODES, type DeliveryErrorCode } from "../../../shared/schemas/delivery-ipc";

/**
 * 错误码 → 用户此刻能做的一到三步。
 *
 * 与 delivery-copy.ts 的分工：那边给一句「发生了什么」（卡片上的 hint），
 * 这里给「接下来怎么做」（展开后的清单）。两者都由同一个错误码驱动，
 * 但一句话塞不下动作，动作也不该占满卡片。
 *
 * 写这些步骤的标准：每条都要能在界面上点得到，或者能在文件管理器里做得到。
 * 「检查日志」「联系支持」这类兜底句一律不写——用户没法执行。
 */

export interface TroubleshootingEntry {
  title: string;
  steps: string[];
}

const TABLE: Record<DeliveryErrorCode, TroubleshootingEntry> = {
  spec_invalid: {
    title: "编辑计划本身不合法",
    steps: [
      "回到计划表，点这一版的「查看校验」——被拒的检查项会逐条列出原因。",
      "若是片段区间或连续性有问题，用「合规」编辑器把片段拖回合法区间后保存为新版本。",
      "不想逐条改，就在方案行点「重生成」，从当前方案重新派生一版。",
    ],
  },
  unsupported_schema: {
    title: "这条计划是更新版本的软件写的",
    steps: [
      "升级到写这份计划时使用的版本，再打开它。",
      "若已是最新版本，说明该计划来自内部测试分支，请从方案重新生成一版。",
    ],
  },
  source_missing: {
    title: "素材找不到或不可读",
    steps: [
      "确认素材文件没有被移动、改名或删掉——错误里点名的文件就是缺失的那个。",
      "若素材已换位置，重新导入并在编排里替换该片段。",
      "素材已删除时，回编排删掉引用它的片段再重新生成。",
    ],
  },
  source_hash_mismatch: {
    title: "素材被替换过，指纹对不上",
    steps: [
      "素材如果是被有意替换的，回编排重新建立引用（旧计划按设计不再接受它）。",
      "素材不该变过，说明文件被改写了，先确认磁盘与备份哪一份是对的。",
    ],
  },
  budget_exceeded: {
    title: "交付体积超过预算",
    steps: [
      "缩短成片：删掉或替换过长的片段，或降低目标时长。",
      "在交付配置里降低 MP4 码率/分辨率（改的是新版本，旧版不受影响）。",
    ],
  },
  ffmpeg_exit: {
    title: "视频编码失败",
    steps: [
      "先看失败项里点名的段号与素材——通常是那一段文件损坏或参数异常。",
      "换掉那段素材后点「重试」；这类失败可重试，次数会累计。",
      "仍反复失败时用「诊断包」导出，里面有失败段号与 FFmpeg 的原始报错。",
    ],
  },
  io_transient: {
    title: "临时读写失败",
    steps: [
      "确认目标磁盘没有满、外接盘没被拔掉，然后点「重试」。",
      "杀毒软件正在扫描输出目录时也会触发，稍等一分钟再重试。",
    ],
  },
  disk_full: {
    title: "磁盘空间不足",
    steps: [
      "清理输出盘空间后点「重试」——空间不足不是代码问题，重试前必须先腾地方。",
      "或把项目根目录换到空间更大的磁盘（会重新探测素材，需重新校验）。",
    ],
  },
  capcut_spawn_failed: {
    title: "剪映命令行没能启动",
    steps: [
      "确认剪映客户端已安装且未在更新中。",
      "确认 capcut-cli 与本机剪映版本匹配（预检的「剪映 CLI」一项会报版本）。",
      "重试；连续失败时导出诊断包，里面有 spawn 的退出码。",
    ],
  },
  capcut_structure_failed: {
    title: "草稿结构与我们算的不一致",
    steps: [
      "在任务卡上展开失败清单：最后一行会说清是少了哪条轨、多出哪条轨。",
      "对照方案看片尾/模板绑定：少了 outro/template 轨通常是绑定丢了或素材没进 assets。",
      "确认绑定无误仍失败，导出诊断包——这是生成器的缺陷，不是重试能好的。",
    ],
  },
  capcut_lint_failed: {
    title: "生成的草稿没通过剪映结构校验",
    steps: [
      "看失败项里的 lint 输出，通常是轨道或时间码结构问题。",
      "修好片段或整理完草稿库后点「重试」——这类失败可重试，次数会累计。",
      "区间合法却仍失败时属 MUXI 的映射缺陷：导出诊断包反馈，不要自己改草稿。",
    ],
  },
  capcut_unsupported_library: {
    title: "草稿库里有剪映读不了的工程",
    steps: [
      "把剪映草稿库里 11.x 加密的工程移走（或换一个草稿库目录），否则适配器会整体拒绝写入。",
      "库里需要有可读的 5.9.x 工程作为模板——没有任何一个时同样无法导出。",
      "整理完回到面板点「预检」，草稿库一项转绿再开始交付。",
    ],
  },
  stale_reclaim_list: {
    title: "确认之后清单又变了",
    steps: [
      "重新点一次可清理项扫描，核对新旧两份清单的差异。",
      "只勾选你确认过的那几项再执行——指纹不匹配时服务端一项都不会删。",
      "如果反复失效，先等正在跑的交付任务结束，再扫描。",
    ],
  },
  recovered_interrupted: {
    title: "上次运行被中断",
    steps: [
      "机器重启或应用崩溃导致的，点「重试」即可从干净状态重来。",
      "频繁出现说明进程被反复杀掉，检查内存与杀毒软件的拦截记录。",
    ],
  },
  qa_failed: {
    title: "产物没通过一致性检查",
    steps: [
      "展开失败项看是哪一条：时长对不上就查素材时长，画面来源不符就查对应段素材。",
      "修好素材或片段后点「重试」（可重试，占用一次尝试次数）。",
    ],
  },
  qa_timeout: {
    title: "一致性检查超时",
    steps: [
      "磁盘繁忙或素材在网络盘上时常见，点「重试」即可。",
      "反复超时请把项目移回本地磁盘。",
    ],
  },
  locked_plan_immutable: {
    title: "这条版本已锁定",
    steps: [
      "锁定只锁内容：要改就点「合规」编辑器保存为新版本，旧版内容一个字节都不会变。",
      "只想重跑交付而不改内容，直接对锁定的版本点「开始交付」即可。",
    ],
  },
  not_retryable: {
    title: "这个错误重试也不会变好",
    steps: [
      "按卡片上的提示修掉根因（素材、预算、草稿库），再点「开始交付」。",
      "没有任何提示可依时导出诊断包反馈。",
    ],
  },
  attempts_exhausted: {
    title: "重试次数用完了",
    steps: [
      "根因未变时重试无意义：先修好失败项里指出的问题。",
      "修好后点「重新生成」，它会以同一条计划重建任务并重置尝试次数。",
    ],
  },
  plan_not_found: {
    title: "计划不存在",
    steps: [
      "刷新计划表；计划可能已被别的窗口删除。",
      "从方案重新生成一版。",
    ],
  },
  delivery_not_found: {
    title: "任务不存在",
    steps: [
      "刷新面板，任务可能已被清理。",
      "重新点「开始交付」。",
    ],
  },
  invalid_state: {
    title: "当前状态不允许这个操作",
    steps: [
      "已被取代的版本不能再交付或修改，请切到链尾版本。",
      "任务正在执行时不能重复开始，等它结束或先取消。",
    ],
  },
  project_missing: {
    title: "项目不存在",
    steps: [
      "确认项目没有被删除；从项目管理里重新打开。",
    ],
  },
  invalid_input: {
    title: "提交的参数不合法",
    steps: [
      "刷新后重试一次；持续出现说明界面与主进程版本不一致，重启应用。",
    ],
  },
  preflight_failed: {
    title: "预检没通过，交付没有开始",
    steps: [
      "展开预检结果，红色的那几项就是必须先解决的。",
      "素材缺失先去补素材；磁盘不足先腾空间；草稿库不可用先整理草稿库。",
    ],
  },
  preflight_needs_ack: {
    title: "预检有提醒，需要你确认",
    steps: [
      "黄色项不影响开始，但可能让某一侧交付更慢或更可能失败。",
      "确认可以接受就再点一次「仍要开始」。",
    ],
  },
  draft_name_invalid: {
    title: "草稿名不符合剪映的命名规则",
    steps: [
      "草稿名只能以字母或数字开头，之后是字母、数字、下划线与短横线，长度 6–80。",
      "在计划的交付配置里改 draftNameTemplate（占位符只有 ${variantId} 与 ${planVersion}），保存为新版本后重试。",
    ],
  },
  job_version_drift: {
    title: "任务版本与计划当前内容不一致",
    steps: [
      "看「版本链」：这条任务对应的是哪一版、计划现在是哪一版",
      "如果只是想再跑一次：用「用当前版本重做」，它会按当前内容重建任务",
      "如果旧内容仍要留证据：先导出诊断包，再重做（重做会清空这条任务的检查结果）",
    ],
  },
  preflight_stale: {
    title: "预检结论已经对不上当前状态",
    steps: [
      "点「预检」重跑一次：它会按当前版本、当前磁盘与草稿库重新给结论。",
      "如果刚改过片段或换了基线版本，旧结论自然失效——这正是它拦住交付的原因。",
    ],
  },
  internal_error: {
    title: "MUXI 内部错误",
    steps: [
      "导出诊断包——里面有任务、计划、检查与事件时间线，是定位这类问题的唯一线索。",
      "重试一次；若稳定复现，把诊断包附在问题里。",
    ],
  },
};

export function troubleshootingFor(code: string | null | undefined): TroubleshootingEntry | null {
  if (!code) return null;
  return (TABLE as Record<string, TroubleshootingEntry>)[code] ?? null;
}

export function troubleshootingCoverage(): {
  missing: DeliveryErrorCode[];
  withoutSteps: DeliveryErrorCode[];
} {
  const missing: DeliveryErrorCode[] = [];
  const withoutSteps: DeliveryErrorCode[] = [];
  for (const code of DELIVERY_ERROR_CODES) {
    const entry = TABLE[code];
    if (!entry) {
      missing.push(code);
      continue;
    }
    if (entry.steps.length === 0) withoutSteps.push(code);
  }
  return { missing, withoutSteps };
}
