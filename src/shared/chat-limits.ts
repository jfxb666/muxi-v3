/**
 * 聊天历史的两个上限，主进程与界面共用同一份。
 *
 * 放在独立文件里（不引 zod）：界面侧也要读它，把整个 schema 模块拖进渲染层包体不值当。
 */
export const CHAT_HISTORY_CONTENT_MAX = 1600;
export const CHAT_HISTORY_LIMIT = 8;
