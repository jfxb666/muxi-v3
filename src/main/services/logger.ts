import electronLog from "electron-log";

export const log = electronLog;

export function sanitizeLogMessage(message: string): string {
  return message
    .replace(/sk-[A-Za-z0-9\-_]{10,}/g, "sk-***REDACTED***")
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***REDACTED***")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "gh*_***REDACTED***")
    .replace(/Bearer\s+[A-Za-z0-9\-_.~+/=]{10,}/gi, "Bearer ***REDACTED***")
    .replace(/api[_-]?key["'\s:=]+[^\s"',}]+/gi, 'api_key="***REDACTED***"');
}

