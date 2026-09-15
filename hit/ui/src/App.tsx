import { useCallback, useEffect, useState } from "react";
import { api, hasBackend, hostInfo, mockPresets, mockState, useBackendEvent } from "./bridge/bridge.ts";
import { emptyState, type HitEvent, type MeterEvent, type PresetInfo, type PresetsEvent, type StateEvent } from "./bridge/events.ts";
import { DetectorSection } from "./components/DetectorSection.tsx";
import { Footer } from "./components/Footer.tsx";
import { Header } from "./components/Header.tsx";
import { InputSection } from "./components/InputSection.tsx";
import { NotesSection } from "./components/NotesSection.tsx";
import { SoundSection } from "./components/SoundSection.tsx";

const info = hostInfo();

export function App() {
  const [state, setState] = useState<StateEvent>(hasBackend ? emptyState : mockState);
  const [presets, setPresets] = useState<PresetInfo[]>(hasBackend ? [] : mockPresets.items);
  const [meter, setMeter] = useState<MeterEvent>({ peak: -120, env: -120, gate: false, step: 0 });
  const [pulse, setPulse] = useState(0);
  const [withSound, setWithSound] = useState(false);

  useEffect(() => {
    if (!hasBackend) return;
    void api.getState().then((s) => s && setState(s));
    void api.getPresets().then((p) => p && setPresets(p.items));
  }, []);

  useBackendEvent<StateEvent>("state", useCallback((s) => setState(s), []));
  useBackendEvent<PresetsEvent>("presets", useCallback((p) => setPresets(p.items), []));
  useBackendEvent<MeterEvent>("meter", useCallback((m) => setMeter(m), []));
  useBackendEvent<HitEvent>("hit", useCallback(() => setPulse((n) => n + 1), []));

  const load = useCallback(
    (id: string) => {
      const target = presets.find((p) => p.id === id);
      void api.loadPreset(id, false, target?.factory ? withSound : false);
      if (!hasBackend && target) setState((s) => ({ ...s, preset: { id, name: target.name, factory: target.factory }, modified: false }));
    },
    [presets, withSound],
  );
  const save = useCallback((name: string) => void api.savePreset(name), []);
  const remove = useCallback((id: string) => void api.deletePreset(id), []);
  const offsets = useCallback((text: string) => {
    void api.setOffsets(text);
    if (!hasBackend) setState((s) => ({ ...s, offsets: text.trim().split(/[\s,]+/).filter(Boolean).join(" ") }));
  }, []);

  return (
    <div className="app">
      <Header presets={presets} state={state} withSound={withSound} onWithSound={setWithSound} onLoad={load} onSave={save} onDelete={remove} />
      <main className="grid">
        <InputSection peakDb={meter.peak} envDb={meter.env} gateOpen={meter.gate} pulse={pulse} learning={state.learning} onLearn={() => void api.startLearn()} />
        <DetectorSection />
        <SoundSection state={state} midiOut={info.midiOut} onChooseSample={() => void api.chooseSample()} onClearSample={() => void api.clearSample()} />
        <NotesSection offsets={state.offsets} step={meter.step} onOffsets={offsets} />
      </main>
      <Footer midiOut={info.midiOut} version={info.version} format={info.format} />
    </div>
  );
}
