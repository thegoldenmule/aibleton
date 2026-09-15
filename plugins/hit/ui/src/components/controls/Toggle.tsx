import type { ParamId } from "../../bridge/ids.ts";
import { useToggle } from "../../bridge/bridge.ts";

export function Toggle({ id, label }: { id: ParamId; label: string }) {
  const [on, set] = useToggle(id);
  return <ToggleButton on={on} onChange={set} label={label} />;
}

export function ToggleButton({ on, onChange, label, title }: { on: boolean; onChange: (v: boolean) => void; label: string; title?: string }) {
  return (
    <button type="button" className={`toggle ${on ? "on" : ""}`} onClick={() => onChange(!on)} title={title} aria-pressed={on}>
      <span className="toggle-dot" />
      {label}
    </button>
  );
}
