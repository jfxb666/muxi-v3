export type AgentAction = "scan_assets" | "prepare_local_evidence" | "start_short_drama_workflow" | "none";

/**
 * Deliberately conservative command parser.
 * The LLM is not an authorization source: only an explicit imperative in the
 * latest user message can start one of the fixed local tools.
 */
const QUESTION_CUES = /吗|么|是否|能否|能不能|可否|要不要|会不会|有没有|怎么|如何|为什么|多久|多长时间|什么|哪些|请问/;

export function classifyExplicitLocalAction(message: string): AgentAction {
  const text = message.toLowerCase().replace(/[\s，。！？、；：,.!?;:]/g, "");
  if (/(不要|别|不需要|无需|不用|不想|不扫描|不转写|不切分场景|不进行扫描|不进行场景切分|先不|暂不|暂时不|停止|取消)/.test(text)) return "none";
  if (/(我想知道|告诉我|解释一下|介绍一下|请问|怎么|如何|为什么|是否|有没有|能否|要不要).{0,24}(启动|创建|开始|执行|运行).{0,16}(短剧批量剪辑|批量剪辑工作流|短剧生产工作流)/.test(text) ||
      /(短剧批量剪辑|批量剪辑工作流|短剧生产工作流).{0,12}(需要什么|怎么做|如何操作|吗|么|要多久|是什么)/.test(text) ||
      /(怎么|如何|为什么|是否|有没有|能否|要不要).{0,12}(扫描|场景切分|切分场景|转写|关键帧)/.test(text) ||
      /^(请问|我想知道|告诉我|解释一下|介绍一下).{0,12}(扫描|场景切分|切分场景|转写|关键帧)/.test(text) ||
      /^(扫描|重新扫描|增量扫描|本地场景切分|场景切分|切分场景|本地转写|语音转写|转写对白).*(吗|么|怎么|如何|结果|状态|怎么样|准确吗|准不准确|完成了吗|是什么|能不能|可以吗|要多久|多长时间|怎么做|怎么操作|如何操作)$/.test(text)) {
    return "none";
  }
  if (QUESTION_CUES.test(text)) return "none";

  const workflowIntent = /(启动|创建|开始|执行|运行).{0,16}(短剧批量剪辑|批量剪辑工作流|短剧生产工作流)/.test(text);
  const scanIntent = /(扫描并整理|重新扫描|增量扫描|更新素材库|刷新素材库|扫描(项目|素材|目录|文件夹|视频|一下|一遍))/.test(text);
  const localEvidenceIntent = /(本地场景切分|场景切分|切分场景|本地转写|语音转写|转写对白|提取关键帧|生成场景证据|准备本地分析|本地分析素材)/.test(text);

  if (workflowIntent) return "start_short_drama_workflow";
  if (scanIntent) return "scan_assets";
  if (localEvidenceIntent) return "prepare_local_evidence";
  return "none";
}
