import { ids } from "../bridge/ids.ts";
import { Knob } from "./controls/Knob.tsx";
import { Select } from "./controls/Select.tsx";
import { Section } from "./Section.tsx";

export function DetectorSection() {
  return (
    <Section title="Detector">
      <div className="row">
        <Knob id={ids.detOpen} name="Open" />
        <Knob id={ids.detClose} name="Close" />
        <Knob id={ids.detAttack} name="Attack" />
        <Knob id={ids.detRelease} name="Release" />
        <Knob id={ids.detHold} name="Hold" />
        <Knob id={ids.detRetrig} name="Retrigger" />
        <Knob id={ids.detRearm} name="Re-arm" />
        <Knob id={ids.detBleed} name="Bleed guard" />
      </div>
      <div className="row sub">
        <span className="row-label">Velocity</span>
        <Knob id={ids.detVelWin} name="Window" size={32} />
        <Select id={ids.velCurve} label="Curve" />
        <Knob id={ids.velMin} name="Min" size={32} />
        <Knob id={ids.velMax} name="Max" size={32} />
        <span className="spacer" />
        <Knob id={ids.detLookahead} name="Look-ahead" size={32} />
      </div>
    </Section>
  );
}
