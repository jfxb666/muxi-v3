import electronLog from "electron-log";

export const log = electronLog;

export function sanitizeLogMessage(message: string): string {
  return message
    .replace(/sk-[A-Za-z0-9\-_]{10,}/g, "sk-***REDACTED***")
    .replace(/Bearer\s+[A-Za-z0-9\-_.~+/=]{10,}/gi, "Bearer ***REDACTED***")
    .replace(/api[_-]?key["'\s:=]+[^\s"',}]+/gi, 'api_key="***REDACTED***"');
}

