import { ids } from "../bridge/ids.ts";
import { Knob } from "./controls/Knob.tsx";
import { Select } from "./controls/Select.tsx";
import { Toggle } from "./controls/Toggle.tsx";

export function Footer({ midiOut, version, format }: { midiOut: boolean; version: string; format: string }) {
  return (
    <footer className="bottombar">
      <Toggle id={ids.midiOn} label="MIDI out" />
      <Knob id={ids.midiCh} name="Channel" size={28} format={(v) => String(Math.round(v))} />
      <Select id={ids.midiNoteOff} label="Note off" />
      <Knob id={ids.midiLen} name="Length" size={28} />
      <Knob id={ids.midiFixedNote} name="Fixed note" size={28} format={(v) => (v < 0 ? "steps" : String(Math.round(v)))} />
      {!midiOut && <span className="hint">MIDI out: VST3 only in Live</span>}
      <span className="spacer" />
      <span className="version">
        {format} · v{version}
      </span>
    </footer>
  );
}
