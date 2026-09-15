import type { ParamId } from "../../bridge/ids.ts";
import { useCombo } from "../../bridge/bridge.ts";

export function Select({ id, label }: { id: ParamId; label?: string }) {
  const c = useCombo(id);
  return (
    <label className="field">
      {label && <span className="field-label">{label}</span>}
      <select className="select" value={c.index} onChange={(e) => c.set(Number(e.target.value))}>
        {c.choices.map((name, i) => (
          <option key={name} value={i}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

// A segmented control for a choice parameter with few options.
export function Segmented({ id }: { id: ParamId }) {
  const c = useCombo(id);
  return (
    <div className="segmented" role="radiogroup">
      {c.choices.map((name, i) => (
        <button key={name} type="button" role="radio" aria-checked={c.index === i} className={c.index === i ? "on" : ""} onClick={() => c.set(i)}>
          {name}
        </button>
      ))}
    </div>
  );
}
