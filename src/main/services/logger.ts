import electronLog from "electron-log";
import type { LogMessage } from "electron-log";

export const log = electronLog;

// C-04：敏感信息模式清单。只处理明确的敏感格式/字段名，避免把正常业务文本过度抹除。
const SENSITIVE_STRING_PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9\-_]{10,}/g, "sk-***REDACTED***"],
  [/github_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***REDACTED***"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "gh*_***REDACTED***"],
  [/Bearer\s+[A-Za-z0-9\-_.~+/=]{10,}/gi, "Bearer ***REDACTED***"],
  [/api[_-]?key["'\s:=]+[^\s"',}]+/gi, 'api_key="***REDACTED***"'],
  [/access[_-]?token["'\s:=]+[^\s"',}]+/gi, 'access_token="***REDACTED***"'],
  [/refresh[_-]?token["'\s:=]+[^\s"',}]+/gi, 'refresh_token="***REDACTED***"'],
  // Authorization 头不整段吞掉：值为 Bearer 时交给上面的 Bearer 规则保留语义；
  // 仅对非 Bearer 值（如裸 JWT）做字段级脱敏。
  [/authorization["'\s:=]+\s*(?!Bearer\b)[^\s"',}]+/gi, 'authorization="***REDACTED***"'],
  [/client[_-]?secret["'\s:=]+[^\s"',}]+/gi, 'client_secret="***REDACTED***"'],
  [/password["'\s:=]+[^\s"',}]+/gi, 'password="***REDACTED***"'],
];

export function sanitizeLogMessage(message: string): string {
  let result = message;
  for (const [pattern, replacement] of SENSITIVE_STRING_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

// C-04：对象/数组脱敏的 replacer——只在字符串值上做模式脱敏；键名命中敏感字段
// 名时整个值替换为占位符。保持 JSON 结构完整（不会产生非法 JSON），BigInt 等
// 不可直接序列化的值降级为字符串。
const SENSITIVE_KEY_RE =
  /(api[-_]?key|access[-_]?token|refresh[-_]?token|authorization|client[-_]?secret|password|secret|bearer)/i;

function logValueReplacer(key: string, value: unknown): unknown {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value !== "string") return value;
  if (key && SENSITIVE_KEY_RE.test(key)) return "***REDACTED***";
  return sanitizeLogMessage(value);
}

// C-04：非字符串日志参数的统一脱敏。Error 保持实例形态（message/stack 内容脱敏、
// name 保留），保证 transports 仍按 Error 形态输出且栈信息可诊断；对象/数组经
// JSON 序列化（含脱敏 replacer）后还原，无法序列化的降级为脱敏字符串。
export function sanitizeLogValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeLogMessage(value);
  if (value instanceof Error) {
    const redacted = new Error(sanitizeLogMessage(value.message));
    redacted.name = value.name;
    if (value.stack) redacted.stack = sanitizeLogMessage(value.stack);
    return redacted;
  }
  if (value && typeof value === "object") {
    try {
      return JSON.parse(JSON.stringify(value, logValueReplacer));
    } catch {
      return sanitizeLogMessage(String(value));
    }
  }
  return value;
}

// C-04：任意形态日志参数的批量脱敏（多参数、混合类型）。
export function sanitizeLogArgs(args: unknown[]): unknown[] {
  return args.map((argument) => sanitizeLogValue(argument));
}

// C-04：全局日志出口钩子（electron-log v5 hooks API，在 transports 写出前执行）。
// 应用代码所有经 logger 的输出（任意等级、任意参数形态）都会经过这里；
// 第三方依赖内部的日志出口无法由此拦截，属于未覆盖出口，在交付回报中单独列明。
// 幂等安装：以自定义标记识别，重复导入本模块不会重复注册。
if (!electronLog.hooks.some((hook) => (hook as { muiRedact?: boolean }).muiRedact)) {
  const redactHook = (message: LogMessage): LogMessage => {
    message.data = sanitizeLogArgs(message.data);
    return message;
  };
  (redactHook as { muiRedact?: boolean }).muiRedact = true;
  electronLog.hooks.push(redactHook);
}
