import { useState } from "react";
import type { SongHistory } from "@aibleton/protocol";

/**
 * The undo stack as a list, folded away by default: what the ↶ button would
 * take back next at the top, the steps behind it below, and what ↷ would put
 * back dimmed underneath. Read-only — the buttons and ⌘Z are the gesture; this
 * is the reminder of what they would do.
 */
export function SongHistoryList({ history }: { history: SongHistory | null }) {
  const [open, setOpen] = useState(false);
  const undo = history?.undo ?? [];
  const redo = history?.redo ?? [];
  if (undo.length === 0 && redo.length === 0) return null;
  const count = `${undo.length} step${undo.length === 1 ? "" : "s"}${redo.length ? `, ${redo.length} undone` : ""}`;

  return (
    <div className="font-mono text-[10px] text-muted">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 hover:text-foreground/80" aria-expanded={open}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>history · {count}</span>
      </button>
      {open ? (
        <ol className="mt-1 flex flex-col gap-0.5 pl-3">
          {[...undo].reverse().map((step, i) => (
            <li key={`u-${undo.length - 1 - i}`} className={i === 0 ? "text-foreground/80" : ""} title={new Date(step.at).toLocaleTimeString()}>
              {i === 0 ? "↶ " : "  "}
              {step.label}
            </li>
          ))}
          {[...redo].reverse().map((step, i) => (
            <li key={`r-${redo.length - 1 - i}`} className="text-muted/50" title={new Date(step.at).toLocaleTimeString()}>
              {i === 0 ? "↷ " : "  "}
              {step.label}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
