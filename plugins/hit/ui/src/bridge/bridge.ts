// Typed, React-shaped wrappers over @juce-framework/webview. In a plain
// browser (no plugin) every hook falls back to local mock state so the page
// still renders and can be laid out.
import { useCallback, useEffect, useMemo, useState } from "react";
import { getComboBoxState, getNativeFunction, getSliderState, getToggleState } from "@juce-framework/webview";
import type { ParamId } from "./ids.ts";
import { emptyState, type HostInfo, type PresetsEvent, type StateEvent } from "./events.ts";
import { mockCombos, mockSliders, mockToggles } from "./mock.ts";

// The package defines a placeholder __JUCE__ in a plain browser; only the real
// injection carries the platform entry in its initialisation data.
export const hasBackend: boolean =
  typeof window !== "undefined" && Array.isArray(window.__JUCE__?.initialisationData?.__juce__platform);

export function hostInfo(): HostInfo {
  const data = window.__JUCE__?.initialisationData as unknown as Record<string, unknown[]> | undefined;
  const raw = data?.hit?.[0] as Partial<HostInfo> | undefined;
  return { version: raw?.version ?? "dev", midiOut: raw?.midiOut ?? true, format: raw?.format ?? "Browser" };
}

// ---------------------------------------------------------------- sliders

export interface SliderHandle {
  value: number; // scaled
  norm: number; // 0..1
  start: number;
  end: number;
  label: string;
  setNorm: (n: number) => void;
  begin: () => void;
  end_: () => void;
  reset: () => void;
}

function normToScaled(n: number, start: number, end: number, skew: number): number {
  return Math.pow(Math.min(1, Math.max(0, n)), 1 / skew) * (end - start) + start;
}
function scaledToNorm(v: number, start: number, end: number, skew: number): number {
  const p = (v - start) / (end - start);
  return Math.pow(Math.min(1, Math.max(0, p)), skew);
}

const mockNorms = new Map<string, number>();

export function useSlider(id: ParamId): SliderHandle {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!hasBackend) return;
    const s = getSliderState(id);
    const a = s.valueChangedEvent.addListener(bump);
    const b = s.propertiesChangedEvent.addListener(bump);
    return () => {
      s.valueChangedEvent.removeListener(a);
      s.propertiesChangedEvent.removeListener(b);
    };
  }, [id, bump]);

  return useMemo(() => {
    void tick;
    if (hasBackend) {
      const s = getSliderState(id);
      const { start, end, skew, label } = s.properties;
      const norm = s.getNormalisedValue();
      return {
        value: normToScaled(norm, start, end, skew),
        norm,
        start,
        end,
        label,
        setNorm: (n) => s.setNormalisedValue(Math.min(1, Math.max(0, n))),
        begin: () => s.sliderDragStarted(),
        end_: () => s.sliderDragEnded(),
        reset: () => {
          /* the host has no "default" call; the C++ attachment resets on double-click via norm of default */
        },
      };
    }
    const m = mockSliders[id] ?? { start: 0, end: 1, skew: 1, value: 0, label: "" };
    const norm = mockNorms.get(id) ?? scaledToNorm(m.value, m.start, m.end, m.skew);
    return {
      value: normToScaled(norm, m.start, m.end, m.skew),
      norm,
      start: m.start,
      end: m.end,
      label: m.label,
      setNorm: (n) => {
        mockNorms.set(id, Math.min(1, Math.max(0, n)));
        bump();
      },
      begin: () => {},
      end_: () => {},
      reset: () => {
        mockNorms.delete(id);
        bump();
      },
    };
  }, [id, tick, bump]);
}

// ---------------------------------------------------------------- toggles

const mockToggleValues = new Map<string, boolean>();

export function useToggle(id: ParamId): [boolean, (v: boolean) => void] {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!hasBackend) return;
    const s = getToggleState(id);
    const a = s.valueChangedEvent.addListener(bump);
    return () => s.valueChangedEvent.removeListener(a);
  }, [id, bump]);
  return useMemo(() => {
    void tick;
    if (hasBackend) {
      const s = getToggleState(id);
      return [s.getValue(), (v) => s.setValue(v)];
    }
    const v = mockToggleValues.get(id) ?? mockToggles[id] ?? false;
    return [
      v,
      (next) => {
        mockToggleValues.set(id, next);
        bump();
      },
    ];
  }, [id, tick, bump]);
}

// ---------------------------------------------------------------- combos

const mockComboValues = new Map<string, number>();

export function useCombo(id: ParamId): { index: number; choices: string[]; set: (i: number) => void } {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!hasBackend) return;
    const s = getComboBoxState(id);
    const a = s.valueChangedEvent.addListener(bump);
    const b = s.propertiesChangedEvent.addListener(bump);
    return () => {
      s.valueChangedEvent.removeListener(a);
      s.propertiesChangedEvent.removeListener(b);
    };
  }, [id, bump]);
  return useMemo(() => {
    void tick;
    if (hasBackend) {
      const s = getComboBoxState(id);
      return { index: s.getChoiceIndex(), choices: s.properties.choices ?? [], set: (i) => s.setChoiceIndex(i) };
    }
    const m = mockCombos[id] ?? { choices: [], value: 0 };
    return {
      index: mockComboValues.get(id) ?? m.value,
      choices: m.choices,
      set: (i) => {
        mockComboValues.set(id, i);
        bump();
      },
    };
  }, [id, tick, bump]);
}

// ---------------------------------------------------------------- events and native calls

export function useBackendEvent<T>(eventId: string, handler: (payload: T) => void): void {
  useEffect(() => {
    if (!hasBackend) return;
    const backend = window.__JUCE__!.backend;
    const id = backend.addEventListener(eventId, (p) => handler(p as T));
    return () => backend.removeEventListener(id);
  }, [eventId, handler]);
}

export function native<T = unknown>(name: string): (...args: unknown[]) => Promise<T> {
  if (!hasBackend) return async () => undefined as T;
  const fn = getNativeFunction(name);
  return (...args) => fn(...args) as Promise<T>;
}

export const api = {
  getState: native<StateEvent>("getState"),
  getPresets: native<PresetsEvent>("getPresets"),
  chooseSample: native<string>("chooseSample"),
  clearSample: native<void>("clearSample"),
  setOffsets: native<string>("setOffsets"),
  loadPreset: native<boolean>("loadPreset"),
  savePreset: native<boolean>("savePreset"),
  deletePreset: native<boolean>("deletePreset"),
  startLearn: native<void>("startLearn"),
};

// Mock presets for the browser.
export const mockPresets: PresetsEvent = {
  items: [
    { id: "factory:kick", name: "Kick", description: "Kick drum, close mic.", factory: true },
    { id: "factory:snare", name: "Snare", description: "Snare top mic.", factory: true },
    { id: "factory:racktom", name: "Rack tom", description: "", factory: true },
    { id: "factory:floortom", name: "Floor tom", description: "", factory: true },
    { id: "factory:hihat", name: "Hi-hat", description: "", factory: true },
    { id: "factory:ride", name: "Ride", description: "", factory: true },
    { id: "factory:crash", name: "Crash", description: "", factory: true },
    { id: "factory:kit", name: "Kit / generic", description: "", factory: true },
    { id: "user:My Snare", name: "My Snare", description: "", factory: false },
  ],
};
export const mockState: StateEvent = { ...emptyState, preset: { id: "factory:kick", name: "Kick", factory: true } };
