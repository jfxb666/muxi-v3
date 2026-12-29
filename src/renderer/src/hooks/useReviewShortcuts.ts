import { useEffect } from "react";

interface ReviewShortcuts<T extends { no: number }> {
  visible: T[];
  selected: number | null;
  select: (no: number) => void;
  preview: (clip: T) => void;
  toggleLock: (no: number) => void;
  repair?: (no: number) => void;
  previewOpen: boolean;
  closePreview?: () => void;
}

/** Both workflows navigate and mutate only cards that are currently visible. */
export function useReviewShortcuts<T extends { no: number }>(actions: ReviewShortcuts<T>) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (actions.previewOpen) {
        if (event.key === "Escape" && actions.closePreview) {
          event.preventDefault();
          actions.closePreview();
        }
        return;
      }
      const target = event.target as HTMLElement | null;
      const { visible, selected, select } = actions;
      if (!visible.length || event.ctrlKey || event.metaKey || event.altKey ||
          target?.isContentEditable || target?.matches?.("input, textarea, select") ||
          document.querySelector('[role="dialog"]')) return;

      const index = visible.findIndex((clip) => clip.no === selected);
      const key = event.key.toLowerCase();
      if (key === "arrowdown" || key === "arrowup") {
        event.preventDefault();
        const next = index + (key === "arrowdown" ? 1 : -1);
        select(visible[Math.max(0, Math.min(next, visible.length - 1))].no);
      } else if (key === " ") {
        if (target?.closest?.("button, a, summary, [role='button'], [role='link'], audio, video")) return;
        event.preventDefault();
        if (event.repeat) return;
        const clip = visible[index] ?? visible[0];
        select(clip.no);
        actions.preview(clip);
      } else if (!event.repeat && index >= 0 && (key === "l" || key === "r")) {
        event.preventDefault();
        const action = key === "l" ? actions.toggleLock : actions.repair;
        action?.(visible[index].no);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions]);
}
