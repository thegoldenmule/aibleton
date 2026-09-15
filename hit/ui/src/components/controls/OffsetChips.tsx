import { useState } from "react";

interface Props {
  offsets: string; // "0 0 7 12"
  current: number; // step index
  onCommit: (text: string) => void;
}

// The note list as text; chips below show each step and highlight the current one.
export function OffsetChips({ offsets, current, onCommit }: Props) {
  const [text, setText] = useState(offsets);
  const [seen, setSeen] = useState(offsets);
  if (seen !== offsets) {
    // The list changed under us (a preset, undo, another editor): show it.
    setSeen(offsets);
    setText(offsets);
  }
  const steps = offsets.split(/\s+/).filter((s) => s.length > 0);
  const commit = (e: React.SyntheticEvent<HTMLInputElement>) => {
    onCommit(e.currentTarget.value);
    e.currentTarget.blur();
  };
  return (
    <div className="offsets">
      <input
        className="offsets-input"
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(e);
          if (e.key === "Escape") {
            setText(offsets);
            e.currentTarget.blur();
          }
          e.stopPropagation();
        }}
        title="semitone offsets from the root, one per hit"
      />
      <div className="chips">
        {steps.map((s, i) => (
          <span key={`${i}-${s}`} className={`chip ${i === current ? "on" : ""}`}>
            {s}
          </span>
        ))}
        {steps.length === 0 && <span className="chip muted">root only</span>}
      </div>
    </div>
  );
}
