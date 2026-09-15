import { useState } from "react";
import type { PresetInfo, StateEvent } from "../bridge/events.ts";
import { ToggleButton } from "./controls/Toggle.tsx";

interface Props {
  presets: PresetInfo[];
  state: StateEvent;
  withSound: boolean;
  onWithSound: (v: boolean) => void;
  onLoad: (id: string) => void;
  onSave: (name: string) => void;
  onDelete: (id: string) => void;
}

export function Header({ presets, state, withSound, onWithSound, onLoad, onSave, onDelete }: Props) {
  const [naming, setNaming] = useState<null | string>(null);
  const current = state.preset;
  const factory = presets.filter((p) => p.factory);
  const user = presets.filter((p) => !p.factory);
  const description = presets.find((p) => p.id === current.id)?.description ?? "";

  const commit = (name: string) => {
    const clean = name.trim();
    if (clean) onSave(clean);
    setNaming(null);
  };

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-name">Hit</span>
        <span className="brand-by">Golden Mule</span>
      </div>
      <div className="preset" title={description}>
        <select
          className="select preset-select"
          value={current.id}
          onChange={(e) => e.target.value && onLoad(e.target.value)}
        >
          {!current.id && <option value="">— choose a drum —</option>}
          <optgroup label="Drums">
            {factory.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
          {user.length > 0 && (
            <optgroup label="Yours">
              {user.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <span className={`modified ${state.modified ? "on" : ""}`} title={state.modified ? "changed since load" : "as loaded"} />
        <ToggleButton on={withSound} onChange={onWithSound} label="also load sound" title="a drum preset also sets its suggested sound" />
      </div>
      <div className="preset-actions">
        {naming === null ? (
          <>
            {!current.factory && current.id && (
              <button type="button" className="btn" onClick={() => onSave(current.name)} title="overwrite this preset">
                Save
              </button>
            )}
            <button type="button" className="btn" onClick={() => setNaming(current.factory ? "" : current.name)}>
              Save as…
            </button>
            {!current.factory && current.id && (
              <button type="button" className="btn danger" onClick={() => onDelete(current.id)} title="delete this preset">
                ×
              </button>
            )}
          </>
        ) : (
          <input
            className="name-input"
            autoFocus
            placeholder="preset name"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit(e.currentTarget.value);
              if (e.key === "Escape") setNaming(null);
              e.stopPropagation();
            }}
            onBlur={(e) => commit(e.currentTarget.value)}
          />
        )}
      </div>
    </header>
  );
}
