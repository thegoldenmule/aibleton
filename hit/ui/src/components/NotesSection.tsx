import { ids } from "../bridge/ids.ts";
import { formatValue, noteName } from "../bridge/format.ts";
import { Knob } from "./controls/Knob.tsx";
import { OffsetChips } from "./controls/OffsetChips.tsx";
import { Select } from "./controls/Select.tsx";
import { Section } from "./Section.tsx";

interface Props {
  offsets: string;
  step: number;
  onOffsets: (text: string) => void;
}

export function NotesSection({ offsets, step, onOffsets }: Props) {
  return (
    <Section title="Notes">
      <div className="row">
        <Knob id={ids.stepRoot} name="Root" format={(v) => noteName(v)} />
        <OffsetChips offsets={offsets} current={step} onCommit={onOffsets} />
        <Select id={ids.stepMode} label="Walk" />
        <Knob id={ids.stepIdleReset} name="Idle reset" format={(v) => (v <= 0 ? "off" : formatValue(v, "ms"))} />
      </div>
    </Section>
  );
}
