import { ids } from "../bridge/ids.ts";
import { useCombo } from "../bridge/bridge.ts";
import type { StateEvent } from "../bridge/events.ts";
import { Knob } from "./controls/Knob.tsx";
import { Segmented, Select } from "./controls/Select.tsx";
import { Section } from "./Section.tsx";

interface Props {
  state: StateEvent;
  midiOut: boolean;
  onChooseSample: () => void;
  onClearSample: () => void;
}

export function SoundSection({ state, midiOut, onChooseSample, onClearSample }: Props) {
  const mode = useCombo(ids.engMode);
  const which = mode.index; // 0 sample, 1 synth, 2 midi only
  return (
    <Section title="Sound" right={<Segmented id={ids.engMode} />}>
      <div className="row">
        {which === 0 && (
          <div className="sample">
            <button type="button" className="btn" onClick={onChooseSample}>
              Choose…
            </button>
            <span className={`sample-name ${state.sampleError ? "error" : ""}`} title={state.samplePath}>
              {state.sampleError || state.sampleName || "no sample: choose a one-shot, played as C2"}
            </span>
            {state.sampleName && (
              <button type="button" className="btn danger" onClick={onClearSample} title="clear the sample">
                ×
              </button>
            )}
          </div>
        )}
        {which === 1 && (
          <>
            <Select id={ids.engWave} label="Wave" />
            <Knob id={ids.engLpf} name="Filter" />
            <Knob id={ids.engDrop} name="Drop" />
            <Knob id={ids.engA} name="A" size={32} />
            <Knob id={ids.engD} name="D" size={32} />
            <Knob id={ids.engS} name="S" size={32} />
            <Knob id={ids.engR} name="R" size={32} />
          </>
        )}
        {which === 2 && (
          <span className="hint">
            {midiOut
              ? "Nothing plays here. Route MIDI From → this track → Hit on an instrument track."
              : "MIDI out is not available in the AU build inside Live. Use the VST3, or pick Sample or Synth."}
          </span>
        )}
        <span className="spacer" />
        {which !== 2 && <Knob id={ids.engPitch} name="Pitch" />}
        {which !== 2 && <Knob id={ids.engLevel} name="Level" />}
        <Knob id={ids.engMix} name="Dry" />
      </div>
    </Section>
  );
}
