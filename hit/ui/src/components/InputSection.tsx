import { ids } from "../bridge/ids.ts";
import { useSlider } from "../bridge/bridge.ts";
import { Knob } from "./controls/Knob.tsx";
import { Led } from "./controls/Led.tsx";
import { Meter } from "./controls/Meter.tsx";
import { Section } from "./Section.tsx";

interface Props {
  peakDb: number;
  envDb: number;
  gateOpen: boolean;
  pulse: number;
  learning: boolean;
  onLearn: () => void;
}

export function InputSection({ peakDb, envDb, gateOpen, pulse, learning, onLearn }: Props) {
  const open = useSlider(ids.detOpen);
  return (
    <Section title="Input" right={<Led pulse={pulse} open={gateOpen} />}>
      <div className="row">
        <Knob id={ids.detLowHz} name="Band low" />
        <Knob id={ids.detHighHz} name="Band high" />
        <div className="grow">
          <Meter peakDb={peakDb} envDb={envDb} openDb={open.value} />
          <button type="button" className={`btn learn ${learning ? "on" : ""}`} onClick={onLearn} disabled={learning} title="play the drum for 8 s; sets Open and Close">
            {learning ? "listening…" : "Learn"}
          </button>
        </div>
      </div>
    </Section>
  );
}
