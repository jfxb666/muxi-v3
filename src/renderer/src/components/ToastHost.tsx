import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";

export type ToastTone = "info" | "success" | "warn";

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

export function ToastHost({ toasts }: { toasts: ToastItem[] }) {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[75] flex flex-col items-center gap-2 pointer-events-none px-4"
    >
      {toasts.map((t) => {
        const style =
          t.tone === "success"
            ? {
                background: "var(--ios-card-solid)",
                border: "1px solid var(--ios-green-border)",
                color: "var(--ios-green-text)",
                boxShadow: "0 10px 30px rgba(0, 0, 0, 0.16)",
              }
            : t.tone === "warn"
            ? {
                background: "var(--ios-card-solid)",
                border: "1px solid var(--ios-orange-border)",
                color: "var(--ios-orange-text)",
                boxShadow: "0 10px 30px rgba(0, 0, 0, 0.16)",
              }
            : {
                background: "var(--ios-card-solid)",
                border: "1px solid var(--ios-blue-border)",
                color: "var(--ios-blue-text)",
                boxShadow: "0 10px 30px rgba(0, 0, 0, 0.16)",
              };
        return (
          <div
            key={t.id}
            className="ios-page-enter px-4 py-2 rounded-full text-[12.5px] font-semibold flex items-center gap-2 backdrop-blur-xl"
            style={style}
          >
            {t.tone === "success" ? (
              <CheckCircle2 size={14} className="shrink-0" />
            ) : t.tone === "warn" ? (
              <AlertTriangle size={14} className="shrink-0" />
            ) : (
              <Sparkles size={14} className="shrink-0" />
            )}
            <span>{t.message}</span>
          </div>
        );
      })}
    </div>
  );
}
